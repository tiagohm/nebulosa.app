import type { CampaignDecision, CampaignEntry, CampaignFrameDecision, CampaignFrameEntry, CampaignFramePage, CampaignFrameState, CampaignMembershipReason } from 'api'
import { nightDate, timeZoneOffsetAt } from 'nebulosa/src/astronomy/time/temporal'
import { type ReactNode, type Ref, useEffect, useRef, useState } from 'react'
import { CAMPAIGN_PAGE_SIZE, decideCampaignFrames, fetchCampaignFrames } from '../../campaigns/campaigns'
import { formatAngularSize, formatClockTime, formatExposureTime, formatPixelLength, formatSentence } from '../../format'
import { aborted } from '../../http'
import { openInFiles } from '../../images/opencameratool'
import { navigate, routeState } from '../../shell/route'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Checkbox'
import { LinkButton } from '../../ui/LinkButton'
import { Notice } from '../../ui/Notice'
import { Pager } from '../../ui/Pager'
import { SectionHeading } from '../../ui/SectionHeading'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { Select } from '../../ui/Select'
import { Cell, GroupRow, Row, Table } from '../../ui/Table'

// Frames of a campaign in the Campaigns tool, where the operator reviews which frames count: three lists (matched,
// candidates, and excluded) with how many each holds, of every night or of the one chosen, the newest first and grouped by
// night. Each frame tells why it is or is not a member and how far its aim was from the center, and opens in the Files tab of Darkroom. The
// operator attaches a candidate, excludes a member (or detaches one attached by hand), or includes an excluded one, frame
// by frame or for the frames selected on the page, such as a whole cloudy night; every decision is said in place with an
// Undo that puts back the decisions it replaced, and the focus moves there, since the rows decided leave the list. A list
// changing (another state, page, or night) shows nothing of the one before while it is read. Times are those of the
// display zone; offsets are angles on the sky.

// Lists of the section, in order.
const FRAME_STATES: readonly CampaignFrameState[] = ['matched', 'candidates', 'excluded']

// Labels of the lists of the section.
const FRAME_STATE_LABELS: Readonly<Record<CampaignFrameState, string>> = { matched: 'Matched', candidates: 'Candidates', excluded: 'Excluded' }

// Why a frame is or is not a member, for people.
const REASON_LABELS: Readonly<Record<CampaignMembershipReason, string>> = {
	matched: 'Matched',
	attached: 'Attached by hand',
	excluded: 'Excluded by hand',
	otherCamera: 'Another camera',
	noAim: 'No aim recorded',
	noOptics: 'No optics recorded',
	otherScale: 'Other image scale',
	offCenter: 'Off center',
	noOrientation: 'No orientation recorded',
	otherOrientation: 'Other orientation',
}

// Decision of each list for the frames selected, and the verb that says it was made.
const BULK: Readonly<Record<CampaignFrameState, { readonly decision?: CampaignDecision; readonly label: string; readonly done: string }>> = {
	matched: { decision: 'excluded', label: 'Exclude', done: 'Excluded' },
	candidates: { decision: 'attached', label: 'Attach', done: 'Attached' },
	excluded: { label: 'Include', done: 'Included' },
}

// Classes of a column hidden in a narrow detail (a phone, or beside the docked panel), which keeps the frame's time, why,
// and its decision.
const NARROW_HIDDEN = '@max-xl:hidden'

// A decision just made: what it did, in words, and the decisions it replaced, which Undo puts back; none once undone.
interface LastDecision {
	readonly text: string
	readonly undo?: readonly CampaignFrameDecision[]
}

// Returns a count with its noun, plural when it is not one.
function counted(count: number, noun: string) {
	return `${count} ${count === 1 ? noun : `${noun}s`}`
}

// Props of the Frames section.
export interface FramesSectionProps {
	// Section, which a Show frames of a night brings into view.
	readonly ref?: Ref<HTMLElement>
	readonly campaign: CampaignEntry
	// Counter of the changes of the campaign's frames, which reads the page again.
	readonly changes: number
	// IANA zone the nights and times are in.
	readonly timeZone: string
	// Nights of the campaign with accepted frames (YYYY-MM-DD), the latest first, which the night select offers.
	readonly nights: readonly string[]
	// Night listed; absent for every night.
	readonly night?: string
	// Lists another night, or every night.
	readonly onNight: (night: string | undefined) => void
}

// Frames of a campaign in three lists, with the decisions an operator makes about them.
export function FramesSection({ ref, campaign, changes, timeZone, nights, night, onNight }: FramesSectionProps) {
	const [state, setState] = useState<CampaignFrameState>('matched')
	const [page, setPage] = useState(0)
	// Page read, under the list it belongs to, so a page of another list is never shown with this one's decisions.
	const [read, setRead] = useState<{ readonly key: string; readonly page: CampaignFramePage }>()
	const [loading, setLoading] = useState(false)
	const [error, setError] = useState<string>()
	const [selection, setSelection] = useState<ReadonlySet<string>>(() => new Set())
	const [last, setLast] = useState<LastDecision>()
	const [deciding, setDeciding] = useState(false)
	const status = useRef<HTMLDivElement>(null)
	const key = `${state}|${page}|${night ?? ''}`
	const frames = read?.key === key ? read.page : undefined
	// Counts of the night listed, kept while another list of it is read.
	const counts = read && read.key.endsWith(`|${night ?? ''}`) ? read.page.counts : undefined

	useEffect(() => {
		const controller = new AbortController()
		setLoading(true)

		fetchCampaignFrames(campaign.id, state, page, night, timeZone, controller.signal)
			.then((value) => {
				setRead({ key, page: value })
				setError(undefined)
				setLoading(false)
			})
			.catch((failure: unknown) => {
				if (aborted(failure)) return
				setError(failure instanceof Error ? failure.message : String(failure))
				setLoading(false)
			})

		return () => controller.abort()
	}, [campaign.id, key, timeZone, changes])

	// A selection belongs to the list it was made in.
	useEffect(() => setSelection(new Set()), [key])

	// Another night starts at its first page.
	useEffect(() => setPage(0), [night])

	// The rows decided leave the list, so the focus goes to what says the decision.
	useEffect(() => {
		if (last) (status.current?.querySelector<HTMLElement>('button:not(:disabled)') ?? status.current)?.focus()
	}, [last])

	// Records a decision about frames, or clears it when decision is undefined; the event of the server reads the page
	// again. The decisions it replaces are kept for Undo.
	async function decide(entries: readonly CampaignFrameEntry[], decision: CampaignDecision | undefined, done: string) {
		setDeciding(true)
		setError(undefined)

		try {
			await decideCampaignFrames(
				campaign.id,
				entries.map((entry) => ({ frameId: entry.frameId, ...(decision && { decision }) })),
			)
			setLast({ text: `${done} ${counted(entries.length, 'frame')}.`, undo: entries.map((entry) => ({ frameId: entry.frameId, ...(entry.decision && { decision: entry.decision }) })) })
			setSelection(new Set())
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : String(failure))
		} finally {
			setDeciding(false)
		}
	}

	// Puts back the decisions the last one replaced.
	async function undo() {
		if (!last?.undo) return
		setDeciding(true)
		setError(undefined)

		try {
			await decideCampaignFrames(campaign.id, last.undo)
			setLast({ text: `Undone: ${counted(last.undo.length, 'frame')} as before.` })
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : String(failure))
		} finally {
			setDeciding(false)
		}
	}

	const listed = frames?.frames ?? []
	const selected = listed.filter((frame) => selection.has(frame.frameId))
	const bulk = BULK[state]

	// Selects or unselects a frame.
	function toggle(frameId: string, checked: boolean) {
		const next = new Set(selection)
		if (checked) next.add(frameId)
		else next.delete(frameId)
		setSelection(next)
	}

	// Rows of the page, under a heading per night when every night is listed.
	const rows: ReactNode[] = []
	let group: string | undefined

	for (const frame of listed) {
		const of = nightDate(frame.time, timeZoneOffsetAt(frame.time, timeZone))

		if (night === undefined && of !== group) {
			group = of
			rows.push(<GroupRow key={`night:${of}`} span={8}>{`Night of ${of}`}</GroupRow>)
		}

		rows.push(<FrameRow key={frame.frameId} frame={frame} state={state} timeZone={timeZone} selected={selection.has(frame.frameId)} disabled={deciding} onSelect={(checked) => toggle(frame.frameId, checked)} onDecide={(decision, done) => void decide([frame], decision, done)} />)
	}

	return (
		<section ref={ref} className="flex scroll-mt-4 flex-col gap-2">
			<SectionHeading as="h3">Frames</SectionHeading>
			<div className="flex flex-wrap items-end gap-x-4 gap-y-2">
				<SegmentedControl
					options={FRAME_STATES}
					value={state}
					format={(value) => (counts ? `${FRAME_STATE_LABELS[value]} ${counts[value]}` : FRAME_STATE_LABELS[value])}
					onChange={(value) => {
						setState(value)
						setPage(0)
						setLast(undefined)
					}}
				/>
				<Select label="Night" className="w-56 flex-none" options={['', ...nights]} value={night ?? ''} format={(value) => value || 'Every night'} onChange={(value) => onNight(value || undefined)} />
			</div>
			<div ref={status} tabIndex={-1} className="outline-none">
				{last && (
					<p className="m-0 flex flex-wrap items-center gap-x-3 text-sm leading-5 text-ink-200">
						<span>{last.text}</span>
						{last.undo && (
							<LinkButton disabled={deciding} onClick={() => void undo()}>
								Undo
							</LinkButton>
						)}
					</p>
				)}
			</div>
			{error && <Notice error>{formatSentence(error)}</Notice>}
			{!frames && !error && <p className="m-0 text-sm leading-5 text-ink-300">Reading the frames…</p>}
			{frames && frames.total === 0 && <EmptyFrames state={state} night={night} />}
			{frames && frames.total > 0 && (
				<>
					<div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 text-sm leading-5 text-ink-200">
						{selected.length > 0 ? (
							<>
								<span>{`${counted(selected.length, 'frame')} selected`}</span>
								<Button variant="secondary" disabled={deciding} onClick={() => void decide(selected, bulk.decision, bulk.done)}>
									{`${bulk.label} ${counted(selected.length, 'Frame')}`}
								</Button>
								<LinkButton onClick={() => setSelection(new Set())}>Clear the selection</LinkButton>
							</>
						) : (
							<span className="text-ink-300">{`Select frames to ${bulk.label.toLowerCase()} them together, such as the frames of a cloudy night.`}</span>
						)}
					</div>
					<Table
						columns={[
							{
								key: 'select',
								label: <Checkbox label="Select every frame of this page" title="Select every frame of this page" hideLabel checked={listed.length > 0 && selected.length === listed.length} onChange={(checked) => setSelection(checked ? new Set(listed.map((frame) => frame.frameId)) : new Set())} />,
								className: 'w-8',
							},
							'Time',
							{ key: 'filter', label: 'Filter', className: NARROW_HIDDEN },
							{ key: 'exposure', label: 'Exposure', numeric: true, className: NARROW_HIDDEN },
							{ key: 'hfd', label: 'HFD', numeric: true, className: NARROW_HIDDEN },
							{ key: 'offset', label: 'Offset', numeric: true, className: NARROW_HIDDEN },
							'Why',
							{ key: 'action', label: '' },
						]}
						className="max-h-[32rem]"
					>
						{rows}
					</Table>
				</>
			)}
			{frames && frames.total > CAMPAIGN_PAGE_SIZE && <Pager page={page} total={frames.total} pageSize={CAMPAIGN_PAGE_SIZE} noun="frames" loading={loading} onPage={setPage} />}
		</section>
	)
}

// Says why a list is empty, and where frames come from when no frame counts yet.
function EmptyFrames({ state, night }: { readonly state: CampaignFrameState; readonly night?: string }) {
	const of = night === undefined ? '' : ' of this night'

	if (state === 'matched')
		return (
			<p className="m-0 text-sm leading-5 text-pretty text-ink-300">
				{`No frame${of} counts yet. Frames of this camera aimed at this field through these optics count as they are saved: from a target of a Sequencer plan, or from Camera Acquisition with this campaign as its Aim. `}
				<LinkButton onClick={() => navigate(routeState, { workspace: 'sequencer' })}>Open the Sequencer</LinkButton>
				{' · '}
				<LinkButton onClick={() => navigate(routeState, { workspace: 'capture' })}>Open Capture</LinkButton>
			</p>
		)

	return <p className="m-0 text-sm leading-5 text-ink-300">{state === 'candidates' ? `No candidate${of}: every frame of this camera either counts or was taken elsewhere.` : `No frame${of} is excluded.`}</p>
}

// Props of a row of a frame.
interface FrameRowProps {
	readonly frame: CampaignFrameEntry
	readonly state: CampaignFrameState
	readonly timeZone: string
	readonly selected: boolean
	// Whether a decision is being recorded, which disables the others.
	readonly disabled: boolean
	readonly onSelect: (checked: boolean) => void
	// Records a decision about the frame, said with the verb done.
	readonly onDecide: (decision: CampaignDecision | undefined, done: string) => void
}

// Row of a frame: its selection, time (which opens it in the Files tab of Darkroom), filter, exposure, HFD, offset from the center, why it
// is or is not a member, and its decisions: exclude a matched one (or detach one attached by hand), attach a candidate,
// or include an excluded one.
function FrameRow({ frame, state, timeZone, selected, disabled, onSelect, onDecide }: FrameRowProps) {
	const time = formatClockTime(frame.time, timeZone, { seconds: true })
	const { path } = frame

	return (
		<Row selected={selected}>
			<Cell className="w-8">
				<Checkbox label={`Select the frame of ${time}`} title={`Select the frame of ${time}`} hideLabel checked={selected} onChange={onSelect} />
			</Cell>
			<Cell className="whitespace-nowrap">
				{path ? (
					<LinkButton className="text-ink-200 hover:text-ink-100" title="Open in Files" onClick={() => openInFiles(path)}>
						{time}
					</LinkButton>
				) : (
					time
				)}
			</Cell>
			<Cell className={NARROW_HIDDEN}>{frame.filter ?? '—'}</Cell>
			<Cell numeric className={NARROW_HIDDEN}>
				{frame.exposure === undefined ? '—' : formatExposureTime(frame.exposure)}
			</Cell>
			<Cell numeric className={NARROW_HIDDEN}>
				{formatPixelLength(frame.hfd)}
			</Cell>
			<Cell numeric className={NARROW_HIDDEN}>
				{frame.offset === undefined ? '—' : formatAngularSize(frame.offset)}
			</Cell>
			<Cell>{REASON_LABELS[frame.reason]}</Cell>
			<Cell className="text-right whitespace-nowrap">
				<span className="inline-flex gap-3">
					{state === 'matched' && frame.decision === 'attached' && (
						<LinkButton disabled={disabled} title="Let the geometry decide again" onClick={() => onDecide(undefined, 'Detached')}>
							Detach
						</LinkButton>
					)}
					{state === 'matched' && (
						<LinkButton disabled={disabled} onClick={() => onDecide('excluded', 'Excluded')}>
							Exclude
						</LinkButton>
					)}
					{state === 'candidates' && (
						<LinkButton disabled={disabled} onClick={() => onDecide('attached', 'Attached')}>
							Attach
						</LinkButton>
					)}
					{state === 'excluded' && (
						<LinkButton disabled={disabled} onClick={() => onDecide(undefined, 'Included')}>
							Include
						</LinkButton>
					)}
				</span>
			</Cell>
		</Row>
	)
}
