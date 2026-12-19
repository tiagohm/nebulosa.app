import type { CaptureFrameSummary } from 'api'
import { cn } from 'cn'
import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { formatClockTime, formatExposureTime, formatFixed, formatPercent, formatSentence, formatZonedDateTime, MISSING } from '../format'
import { useActiveTimeZone } from '../location/useLocation'
import { Icon } from '../ui/Icon'
import { moveIndex } from '../ui/navigation'
import { type CameraFrameSelection, selectCameraFrame } from './cameratabs'
import { captureFrameThumbnailUrl, captureFramesState, type FrameDeviation, frameDeviation, frameSourceKey, frameUnavailableReason, HFD_DEVIATION, loadOlderFrames, loadRecentFrames } from './captureframes'
import { type ImageDocument, imagesState } from './images'

// Capture frames carousel of a camera tab, in its bottom area under the viewer, which heads it: the Latest card first,
// the dynamic reference to the latest frame of the camera, then a card for each saved frame, newest first, without the
// one Latest already shows. Selecting a card selects what the tab shows; it only opens and renders the frame, and never
// runs an analysis. A card shows the thumbnail Frame Metrics made of a measured saved frame, else an icon, in an area a
// phone leaves out, and the half-flux diameter and stars Frame Metrics measured, marking soft a frame whose half-flux
// diameter is well above the median of the measured frames of its session the strip lists. No pixels of the frames
// themselves are loaded for the cards. Arrow keys, Home, and End move between cards, and Enter or Space selects one.
// The saved frames of the camera are fetched when its tab is shown, and its older saved frames a page at a time by the
// Older Frames card at the end of the strip.

// Props of the frames carousel of a camera tab.
interface CaptureFramesCarouselProps {
	// Camera tab.
	readonly document: ImageDocument
}

// Card of the carousel: the Latest card or a saved frame.
type Card = { readonly kind: 'latest'; readonly frame?: CaptureFrameSummary } | { readonly kind: 'saved'; readonly frame: CaptureFrameSummary }

// Returns the tooltip of a frame: its id, time in a zone, exposure, size, what Frame Metrics measured with how its
// half-flux diameter compares with the median of its session, file, and availability.
function frameTooltip(frame: CaptureFrameSummary, timeZone: string, deviation?: FrameDeviation): string {
	const lines = [`Frame #${frame.generation}`, formatZonedDateTime(frame.time, timeZone)]
	if (frame.acquisition?.exposure !== undefined) lines.push(`Exposure ${formatExposureTime(frame.acquisition.exposure)}`)
	if (frame.width !== undefined && frame.height !== undefined) lines.push(`${frame.width} × ${frame.height} px`)
	if (frame.metrics) lines.push(`${frame.metrics.hfd === undefined ? '' : `HFD ${formatFixed(frame.metrics.hfd, 2)} px, `}${frame.metrics.stars} stars`)
	if (deviation) lines.push(`HFD ${formatPercent(Math.abs(deviation.ratio))} ${deviation.ratio < 0 ? 'below' : 'above'} the median of this session (${formatFixed(deviation.median, 2)} px, ${deviation.count} frames)`)
	if (frame.fileName) lines.push(frame.fileName)
	const reason = frame.file === 'saved' ? 'Saved' : frameUnavailableReason(frame)
	if (reason) lines.push(reason)
	return lines.join('\n')
}

// Carousel of the frames of a camera tab.
export function CaptureFramesCarousel({ document }: CaptureFramesCarouselProps) {
	const frames = useSnapshot(captureFramesState)
	const timeZone = useActiveTimeZone()
	const stripRef = useRef<HTMLDivElement>(null)
	const camera = document.camera
	const source = document.source.kind === 'camera' ? document.source : undefined
	const connectionId = source?.connectionId
	const deviceId = source?.deviceId
	const key = connectionId !== undefined && deviceId !== undefined ? frameSourceKey(connectionId, deviceId) : ''

	useEffect(() => {
		if (connectionId === undefined || deviceId === undefined) return
		const fetched = frameSourceKey(connectionId, deviceId)
		if (!captureFramesState.frames[fetched] && !captureFramesState.loading[fetched]) void loadRecentFrames(captureFramesState, connectionId, deviceId)
	}, [connectionId, deviceId])

	if (!camera || !source) return null

	const summary = frames.sources[key]
	const latestId = summary?.latestAvailableFrameId
	const saved = frames.frames[key] ?? []
	const latestFrame = latestId ? (frames.latest[key]?.frameId === latestId ? frames.latest[key] : saved.find((f) => f.frameId === latestId)) : undefined
	const cards: Card[] = [{ kind: 'latest', frame: latestFrame }, ...saved.filter((f) => f.frameId !== latestId).map((frame): Card => ({ kind: 'saved', frame }))]
	const listed = cards.flatMap((card) => (card.frame ? [card.frame] : []))
	// Card the keyboard enters the strip on: the selected one, or Latest when the selection has no card.
	const focusIndex = Math.max(
		0,
		cards.findIndex((card) => isSelected(card, camera.selection)),
	)
	const shownSequence = camera.shown?.frame.sequence ?? 0
	const newer = camera.selection.kind !== 'latest' && !!latestFrame && latestFrame.sequence > shownSequence

	// Selects a card and keeps it visible.
	function choose(index: number) {
		const card = cards[index]
		if (!card || !source) return
		const selection: CameraFrameSelection = card.kind === 'latest' ? { kind: 'latest' } : { kind: 'saved', frameId: card.frame.frameId }
		void selectCameraFrame(imagesState, document.key, selection, captureFramesState)
		const element = stripRef.current?.querySelectorAll<HTMLElement>('[data-card]')[index]
		element?.focus()
		element?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
	}

	// Moves the focus between cards with the navigation keys, without selecting.
	function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
		const focused = Array.from(stripRef.current?.querySelectorAll<HTMLElement>('[data-card]') ?? []).indexOf(e.target as HTMLElement)
		const next = moveIndex(focused, cards.length, e.key === 'ArrowUp' || e.key === 'ArrowDown' ? '' : e.key)
		if (next === undefined) return
		e.preventDefault()
		const element = stripRef.current?.querySelectorAll<HTMLElement>('[data-card]')[next]
		element?.focus()
		element?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
	}

	return (
		<div ref={stripRef} onKeyDown={handleKeyDown} className="flex gap-2 overflow-x-auto px-3 pt-1 pb-2">
			{cards.map((card, index) => (
				<FrameCard
					key={card.kind === 'latest' ? 'latest' : card.frame.frameId}
					card={card}
					selected={isSelected(card, camera.selection)}
					focusable={index === focusIndex}
					loading={!!card.frame && camera.requested === card.frame.frameId}
					error={isSelected(card, camera.selection) ? camera.error : undefined}
					restored={card.kind === 'latest' && summary?.latestRestored === true}
					newer={card.kind === 'latest' && newer}
					deviation={card.frame && frameDeviation(listed, card.frame)}
					timeZone={timeZone}
					onSelect={() => choose(index)}
				/>
			))}
			{(frames.next[key] !== undefined || frames.errors[key] !== undefined) && <OlderFramesCard loading={frames.loading[key] === true} failure={frames.errors[key]} onLoad={() => void (frames.frames[key] ? loadOlderFrames : loadRecentFrames)(captureFramesState, source.connectionId, source.deviceId)} />}
		</div>
	)
}

// Returns whether a card is the one a selection names.
function isSelected(card: Card, selection: CameraFrameSelection): boolean {
	return card.kind === 'latest' ? selection.kind === 'latest' : (selection.kind === 'saved' || selection.kind === 'inspect') && selection.frameId === card.frame.frameId
}

// Props of a card of the carousel.
interface FrameCardProps {
	// Card shown.
	readonly card: Card
	// Whether the tab's selection names it.
	readonly selected: boolean
	// Whether it is the card the keyboard enters the strip on.
	readonly focusable: boolean
	// Whether its frame is being opened.
	readonly loading: boolean
	// Why showing it failed, while it is selected.
	readonly error?: string
	// Whether the Latest card shows a saved frame of an earlier server run.
	readonly restored: boolean
	// Whether the Latest card has a newer frame than the one shown, while another card is selected.
	readonly newer: boolean
	// How the half-flux diameter of its frame compares with the median of its session; absent when not comparable.
	readonly deviation?: FrameDeviation
	// IANA time zone the time of the frame is written in.
	readonly timeZone: string
	// Selects it.
	readonly onSelect: () => void
}

// Card of a frame: its thumbnail, or an icon when it has none or it cannot be loaded, the time of its acquisition, its
// exposure, the half-flux diameter and stars Frame Metrics measured, with the word soft when the half-flux diameter is
// more than HFD_DEVIATION above the median of its session, its label or a textual state only when it is loading,
// failed, or missing, a New mark on the Latest card when it has a newer frame than the one shown, and a floppy disk icon
// on the right once its file is written, the Latest one included; the selected card is outlined. A saved frame that
// cannot be opened shows why and cannot be selected.
function FrameCard({ card, selected, focusable, loading, error, restored, newer, deviation, timeZone, onSelect }: FrameCardProps) {
	const { frame } = card
	// Frame whose thumbnail failed to load, so the card shows its icon instead.
	const [broken, setBroken] = useState<string>()
	const thumbnail = frame?.thumbnail && broken !== frame.frameId ? frame : undefined
	const soft = deviation !== undefined && deviation.ratio > HFD_DEVIATION
	const unavailable = frame ? frameUnavailableReason(frame) : undefined
	const state = unavailable ?? (error ? 'Failed' : loading ? 'Loading…' : frame ? undefined : 'No frame yet') ?? (card.kind === 'latest' ? (restored ? 'Latest saved' : 'Latest') : frame?.generation ? `#${frame.generation}` : undefined)

	return (
		<button
			type="button"
			data-card
			tabIndex={focusable ? 0 : -1}
			disabled={card.kind === 'saved' && !!unavailable}
			title={[frame ? frameTooltip(frame, timeZone, deviation) : 'No captured image available', error && formatSentence(error)].filter(Boolean).join('\n')}
			onClick={onSelect}
			className={cn(
				'flex h-36 w-36 flex-none cursor-pointer flex-col gap-1 rounded-sm border bg-base-000 p-1.5 text-left font-mono text-xs text-ink-200 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60 max-sm:h-auto max-sm:w-32',
				selected ? 'border-accent ring-1 ring-accent' : 'border-line-100 hover:border-line-200',
			)}
		>
			<span className="flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-xs bg-base-200 text-ink-300 max-sm:hidden">
				{thumbnail ? (
					<img src={captureFrameThumbnailUrl(thumbnail.frameId)} alt={`Frame #${thumbnail.generation}`} loading="lazy" decoding="async" draggable={false} onError={() => setBroken(thumbnail.frameId)} className="night-image size-full object-contain" />
				) : (
					<Icon name={card.kind === 'latest' ? 'camera' : 'images'} className="size-8" />
				)}
			</span>
			<span className="flex items-baseline justify-between gap-1 text-ink-300">
				<span>{frame ? formatClockTime(frame.time, timeZone, { seconds: true }) : MISSING}</span>
				{frame?.acquisition?.exposure !== undefined && <span>{formatExposureTime(frame.acquisition.exposure)}</span>}
			</span>
			{frame?.metrics && (
				<span className="flex items-baseline gap-1 text-ink-200 tabular-nums">
					{frame.metrics.hfd !== undefined && <span>HFD {formatFixed(frame.metrics.hfd, 2)}</span>}
					{soft && <span className="text-warning">soft</span>}
					<span className="ml-auto">{frame.metrics.stars} ★</span>
				</span>
			)}
			<span className="flex h-4 items-center gap-1">
				<span className={cn('min-w-0 flex-1 truncate', error || unavailable ? 'text-danger' : 'text-ink-100')}>{state}</span>
				{newer && <span className="flex-none rounded-sm border border-line-200 px-1 leading-3.5 text-ink-100">New</span>}
				{frame?.file === 'saved' && <Icon name="save" className="size-3.5 flex-none text-ink-300" />}
			</span>
		</button>
	)
}

// Props of the card that fetches older saved frames, or the frames again after a failed read.
interface OlderFramesCardProps {
	// Whether frames of the camera are being fetched.
	readonly loading: boolean
	// Why the latest read of the frames failed; absent once one succeeds.
	readonly failure?: string
	// Fetches the next page of older saved frames.
	readonly onLoad: () => void
}

// Card at the end of the strip that fetches the next page of older saved frames, while the camera has some, or reads
// the frames again after a failed read, with why in its tooltip.
function OlderFramesCard({ loading, failure, onLoad }: OlderFramesCardProps) {
	return (
		<button
			type="button"
			disabled={loading}
			title={failure ? `${formatSentence(failure)} Press to try again.` : 'Show older saved frames'}
			onClick={onLoad}
			className="flex h-36 w-28 flex-none cursor-pointer flex-col items-center justify-center gap-2 rounded-sm border border-dashed border-line-100 bg-base-000 p-1.5 font-mono text-xs text-ink-300 hover:border-line-200 hover:text-ink-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:cursor-wait disabled:opacity-60 max-sm:h-auto max-sm:flex-row"
		>
			<Icon name="images" className="size-5" />
			<span className={failure && !loading ? 'text-danger' : undefined}>{loading ? 'Loading…' : failure ? 'Not loaded' : 'Older frames'}</span>
		</button>
	)
}
