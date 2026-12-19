import type { CampaignEntry, CampaignFrameEntry, CampaignFramePage, CampaignFrameState, CampaignMembershipReason, CampaignProgress } from 'api'
import { toDeg } from 'nebulosa/src/math/units/angle'
import { useEffect, useState } from 'react'
import { useSnapshot } from 'valtio'
import { CAMPAIGN_PAGE_SIZE, campaignFraming, campaignsState, decideCampaignFrame, fetchCampaignFrames, fetchCampaignProgress, goalHours, paceSentence, stackCampaign } from '../../campaigns/campaigns'
import { inventoryState } from '../../equipment/inventory'
import { formatAngularSize, formatCivilDate, formatCount, formatDateTime, formatExposureTime, formatFixed, formatPixelLength, formatSentence } from '../../format'
import { isFraming } from '../../framing/geometry'
import { aborted } from '../../http'
import { formatDeclinationAs, formatRightAscensionAs } from '../../platesolving/coordinates'
import { activeProfile, imageAstrometrySettings, profileState } from '../../profile/profile'
import { navigate, routeState } from '../../shell/route'
import { Actions } from '../../ui/Actions'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Checkbox'
import { DataList, DataRow } from '../../ui/DataRow'
import { LinkButton } from '../../ui/LinkButton'
import { Modal } from '../../ui/Modal'
import { Notice } from '../../ui/Notice'
import { Pager } from '../../ui/Pager'
import { ProgressBar } from '../../ui/ProgressBar'
import { SectionHeading } from '../../ui/SectionHeading'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { Cell, Row, Table } from '../../ui/Table'
import { imageStackingRuntime, reviewStackingImport } from '../imagestacking/projects'

// Detail of a campaign in the Campaigns tool: its field (center, orientation, camera, field of view, image scale, and
// notes), its progress toward each goal with the pace, its nights, and its frames in three lists (matched, candidates,
// and excluded) where the operator attaches, excludes, or includes a frame. Stack in Image Stacking imports the accepted
// frames of the nights chosen into the campaign's project there (created the first time) and opens their review; the
// nights not in it yet are pointed out. The progress and the frames are read again whenever the campaign's frames or
// decisions change on the server; nights are evenings of the display zone.

// Lists of the Frames section, in order.
const FRAME_STATES: readonly CampaignFrameState[] = ['matched', 'candidates', 'excluded']

// Labels of the lists of the Frames section.
const FRAME_STATE_LABELS: Readonly<Record<CampaignFrameState, string>> = { matched: 'Matched', candidates: 'Candidates', excluded: 'Excluded' }

// Why a frame is or is not a member, for people.
const REASON_LABELS: Readonly<Record<CampaignMembershipReason, string>> = {
	matched: 'Matched',
	attached: 'Attached',
	excluded: 'Excluded',
	otherCamera: 'Another camera',
	noAim: 'No aim recorded',
	noOptics: 'No optics recorded',
	otherScale: 'Other image scale',
	offCenter: 'Off center',
	noOrientation: 'No orientation recorded',
	otherOrientation: 'Other orientation',
}

// Returns an integration time in seconds in the unit that shows it: hours with one decimal from an hour ("12.4 h"),
// whole minutes from a minute ("25 min"), else whole seconds ("40 s").
function hours(seconds: number) {
	if (seconds >= 3600) return `${formatFixed(seconds / 3600, 1)} h`
	return seconds >= 60 ? `${Math.round(seconds / 60)} min` : `${Math.round(seconds)} s`
}

// Props of the detail.
export interface CampaignDetailProps {
	readonly campaign: CampaignEntry
	// IANA zone the nights and times are shown in.
	readonly timeZone: string
}

// Detail of a campaign.
export function CampaignDetail({ campaign, timeZone }: CampaignDetailProps) {
	const changes = useSnapshot(campaignsState).changes[campaign.id] ?? 0
	const [progress, setProgress] = useState<CampaignProgress>()
	const [error, setError] = useState<string>()

	useEffect(() => {
		const controller = new AbortController()

		fetchCampaignProgress(campaign.id, timeZone, controller.signal)
			.then((value) => {
				setProgress(value)
				setError(undefined)
			})
			.catch((failure: unknown) => {
				if (!aborted(failure)) setError(failure instanceof Error ? failure.message : String(failure))
			})

		return () => controller.abort()
	}, [campaign.id, timeZone, changes])

	return (
		<div className="flex flex-col gap-4">
			<FieldSection campaign={campaign} />
			{error && <Notice error>{formatSentence(error)}</Notice>}
			{progress && <ProgressSection progress={progress} timeZone={timeZone} />}
			{progress && <NightsSection campaign={campaign} progress={progress} timeZone={timeZone} />}
			<FramesSection campaign={campaign} changes={changes} timeZone={timeZone} />
		</div>
	)
}

// Field of a campaign.
function FieldSection({ campaign }: { readonly campaign: CampaignEntry }) {
	const { equipment } = useSnapshot(inventoryState)
	const { coordinates } = imageAstrometrySettings(activeProfile(useSnapshot(profileState)).settings)
	const camera = campaign.cameraId === undefined ? undefined : equipment.find((item) => item.id === campaign.cameraId)
	const field = campaignFraming(campaign.optics)
	const { orientation } = campaign

	return (
		<section className="flex flex-col gap-2">
			<SectionHeading as="h2">Field</SectionHeading>
			<DataList>
				<DataRow label="Center (J2000)">{`${formatRightAscensionAs(campaign.rightAscension, coordinates)} ${formatDeclinationAs(campaign.declination, coordinates)}`}</DataRow>
				<DataRow label="Orientation">{orientation ? `PA ${formatFixed(toDeg(orientation.positionAngle), 1)}°${orientation.flipEquivalent ? ' or + 180°' : ''}` : 'Any'}</DataRow>
				<DataRow label="Camera" tone={camera ? undefined : 'danger'}>
					{camera?.name ?? 'Deleted: no frame counts'}
				</DataRow>
				<DataRow label="Field of view">{isFraming(field) ? `${formatAngularSize(field.width)} × ${formatAngularSize(field.height)}` : 'Unknown'}</DataRow>
				{isFraming(field) && field.scale !== undefined && <DataRow label="Image scale">{`${formatFixed(field.scale, 2)}″/px`}</DataRow>}
				<DataRow label="Focal length">{`${formatFixed(campaign.optics.focalLength, 0)} mm`}</DataRow>
				{campaign.notes && <DataRow label="Notes">{campaign.notes}</DataRow>}
			</DataList>
		</section>
	)
}

// Progress of a campaign toward each goal, with the filters no goal names and the pace.
function ProgressSection({ progress, timeZone }: { readonly progress: CampaignProgress; readonly timeZone: string }) {
	const { goals, others, summary, pace, unknownExposure } = progress

	return (
		<section className="flex flex-col gap-2">
			<SectionHeading as="h2">Progress</SectionHeading>
			<Table columns={['Filter', { key: 'accepted', label: 'Accepted', numeric: true }, { key: 'goal', label: 'Goal', numeric: true }, { key: 'bar', label: '', className: 'w-1/4' }, { key: 'frames', label: 'Frames', numeric: true }, 'Last frame']}>
				{goals.map((goal) => (
					<Row key={goal.filter ?? ''}>
						<Cell>{goal.filter ?? 'No filter'}</Cell>
						<Cell numeric>{hours(goal.seconds)}</Cell>
						<Cell numeric>{`${formatFixed(goal.hours, 1)} h`}</Cell>
						<Cell className="w-1/4">
							<ProgressBar fraction={goal.seconds / 3600 / goal.hours} tone={goal.seconds / 3600 >= goal.hours ? 'success' : 'accent'} />
						</Cell>
						<Cell numeric>{formatCount(goal.frames)}</Cell>
						<Cell>{goal.lastAt === undefined ? '—' : formatDateTime(goal.lastAt, timeZone, false)}</Cell>
					</Row>
				))}
				{others.map((total) => (
					<Row key={`other:${total.filter ?? ''}`} title="Not in the goals">
						<Cell>{`${total.filter ?? 'No filter'} (not in the goals)`}</Cell>
						<Cell numeric>{hours(total.seconds)}</Cell>
						<Cell numeric>—</Cell>
						<Cell className="w-1/4" />
						<Cell numeric>{formatCount(total.frames)}</Cell>
						<Cell>{total.lastAt === undefined ? '—' : formatDateTime(total.lastAt, timeZone, false)}</Cell>
					</Row>
				))}
				<Row>
					<Cell className="font-medium text-ink-100">Total</Cell>
					<Cell numeric className="font-medium text-ink-100">
						{hours(summary.seconds)}
					</Cell>
					<Cell numeric>{goals.length > 0 ? `${formatFixed(goalHours(progress), 1)} h` : '—'}</Cell>
					<Cell className="w-1/4" />
					<Cell numeric className="font-medium text-ink-100">
						{formatCount(summary.frames)}
					</Cell>
					<Cell>{summary.lastAt === undefined ? '—' : formatDateTime(summary.lastAt, timeZone, false)}</Cell>
				</Row>
			</Table>
			{pace ? <p className="m-0 text-sm leading-5 text-ink-200">{paceSentence(pace)}</p> : summary.frames > 0 && <p className="m-0 text-sm leading-5 text-ink-300">The pace shows after three nights with frames.</p>}
			{unknownExposure > 0 && <Notice warning>{`${formatCount(unknownExposure)} accepted ${unknownExposure === 1 ? 'frame records' : 'frames record'} no exposure and ${unknownExposure === 1 ? 'adds' : 'add'} no time.`}</Notice>}
		</section>
	)
}

// Nights of a campaign, the latest first.
function NightsSection({ campaign, progress, timeZone }: { readonly campaign: CampaignEntry; readonly progress: CampaignProgress; readonly timeZone: string }) {
	const [stacking, setStacking] = useState(false)
	if (progress.nights.length === 0) return null
	const { stacking: project } = progress

	return (
		<section className="flex flex-col gap-2">
			<div className="flex flex-wrap items-center gap-2">
				<SectionHeading as="h2" className="mr-auto">
					Nights
				</SectionHeading>
				<Button variant="secondary" onClick={() => setStacking(true)}>
					Stack in Image Stacking
				</Button>
			</div>
			{project && (
				<p className="m-0 flex flex-wrap items-center gap-x-2 text-sm leading-5 text-ink-300">
					<span>{project.unstacked.length === 0 ? 'Every night is in its Image Stacking project.' : `${project.unstacked.length} ${project.unstacked.length === 1 ? 'night is' : 'nights are'} not in its Image Stacking project yet.`}</span>
					<LinkButton onClick={() => navigate(routeState, { workspace: 'tools', tool: 'image-stacking', project: project.projectId })}>Open the project</LinkButton>
				</p>
			)}
			{stacking && <StackDialog campaign={campaign} progress={progress} timeZone={timeZone} onClose={() => setStacking(false)} />}
			<Table columns={['Night', 'Filters', { key: 'frames', label: 'Frames', numeric: true }, { key: 'hours', label: 'Time', numeric: true }, { key: 'hfd', label: 'HFD', numeric: true }, { key: 'fwhm', label: 'FWHM', numeric: true }]} className="max-h-80">
				{progress.nights.map((night) => (
					<Row key={night.night}>
						<Cell>{formatCivilDate(night.night)}</Cell>
						<Cell>{night.filters.map((filter) => `${filter.filter ?? 'No filter'} ${hours(filter.seconds)}`).join(' · ')}</Cell>
						<Cell numeric>{formatCount(night.frames)}</Cell>
						<Cell numeric>{hours(night.seconds)}</Cell>
						<Cell numeric>{formatPixelLength(night.hfd)}</Cell>
						<Cell numeric>{formatPixelLength(night.fwhm)}</Cell>
					</Row>
				))}
			</Table>
		</section>
	)
}

// Props of the dialog that stacks nights of a campaign.
interface StackDialogProps {
	readonly campaign: CampaignEntry
	readonly progress: CampaignProgress
	readonly timeZone: string
	readonly onClose: () => void
}

// Dialog that chooses the nights whose accepted frames go to the campaign's project of Image Stacking: those not in it yet
// when it has one, else every night. Stack imports them and opens their review in Image Stacking.
function StackDialog({ campaign, progress, timeZone, onClose }: StackDialogProps) {
	const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(progress.stacking ? progress.stacking.unstacked : progress.nights.map((night) => night.night)))
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string>()

	// Imports the frames of the nights chosen and shows their review in Image Stacking.
	async function stack() {
		setPending(true)
		setError(undefined)

		try {
			const { projectId, job } = await stackCampaign(campaign.id, [...chosen], timeZone)
			if (job) reviewStackingImport(imageStackingRuntime, job)
			navigate(routeState, { workspace: 'tools', tool: 'image-stacking', project: projectId })
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : String(failure))
			setPending(false)
		}
	}

	return (
		<Modal open title={`Stack ${campaign.name}`} className="w-full max-w-md" onClose={onClose}>
			<div className="flex flex-col gap-3">
				<p className="m-0 text-sm leading-5 text-ink-200">
					{progress.stacking
						? 'The accepted frames of the nights chosen that are not in the project of this campaign are imported into it, for you to review there.'
						: 'A project of Image Stacking named after this campaign is created, and the accepted frames of the nights chosen are imported into it, for you to review there.'}
				</p>
				<div className="flex max-h-72 flex-col gap-1 overflow-y-auto">
					{progress.nights.map((night) => (
						<Checkbox
							key={night.night}
							label={`${formatCivilDate(night.night)} · ${formatCount(night.frames)} ${night.frames === 1 ? 'frame' : 'frames'} · ${hours(night.seconds)}${progress.stacking && !progress.stacking.unstacked.includes(night.night) ? ' · in the project' : ''}`}
							checked={chosen.has(night.night)}
							onChange={(checked) => {
								const next = new Set(chosen)
								if (checked) next.add(night.night)
								else next.delete(night.night)
								setChosen(next)
							}}
						/>
					))}
				</div>
				{error && <Notice error>{formatSentence(error)}</Notice>}
				<Actions>
					<Button variant="secondary" onClick={onClose}>
						Cancel
					</Button>
					<Button disabled={pending || chosen.size === 0} onClick={() => void stack()}>
						Stack
					</Button>
				</Actions>
			</div>
		</Modal>
	)
}

// Props of the Frames section.
interface FramesSectionProps {
	readonly campaign: CampaignEntry
	// Counter of the changes of the campaign's frames, which reads the page again.
	readonly changes: number
	readonly timeZone: string
}

// Frames of a campaign in three lists, with the decisions an operator makes about them.
function FramesSection({ campaign, changes, timeZone }: FramesSectionProps) {
	const [state, setState] = useState<CampaignFrameState>('matched')
	const [page, setPage] = useState(0)
	const [frames, setFrames] = useState<CampaignFramePage>()
	const [loading, setLoading] = useState(false)
	const [error, setError] = useState<string>()

	useEffect(() => {
		const controller = new AbortController()
		setLoading(true)

		fetchCampaignFrames(campaign.id, state, page, controller.signal)
			.then((value) => {
				setFrames(value)
				setError(undefined)
				setLoading(false)
			})
			.catch((failure: unknown) => {
				if (aborted(failure)) return
				setError(failure instanceof Error ? failure.message : String(failure))
				setLoading(false)
			})

		return () => controller.abort()
	}, [campaign.id, state, page, changes])

	// Records a decision about a frame, or clears it; the event of the server reads the page again.
	async function decide(frame: CampaignFrameEntry, decision: 'attached' | 'excluded' | undefined) {
		try {
			await decideCampaignFrame(campaign.id, frame.frameId, decision)
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : String(failure))
		}
	}

	return (
		<section className="flex flex-col gap-2">
			<SectionHeading as="h2">Frames</SectionHeading>
			<SegmentedControl
				options={FRAME_STATES}
				value={state}
				format={(value) => FRAME_STATE_LABELS[value]}
				onChange={(value) => {
					setState(value)
					setPage(0)
				}}
			/>
			{error && <Notice error>{formatSentence(error)}</Notice>}
			{frames && frames.total === 0 && (
				<p className="m-0 text-sm leading-5 text-ink-300">
					{state === 'matched' ? 'No frame counts yet: frames taken by the Sequencer at this field, through these optics, count as they are saved.' : state === 'candidates' ? 'No candidate: every frame of this camera either counts or is elsewhere.' : 'No frame is excluded.'}
				</p>
			)}
			{frames && frames.total > 0 && (
				<Table columns={['Time', 'Filter', { key: 'exposure', label: 'Exposure', numeric: true }, { key: 'hfd', label: 'HFD', numeric: true }, 'Object', 'State', { key: 'action', label: '' }]} className="max-h-[32rem]">
					{frames.frames.map((frame) => (
						<Row key={frame.frameId}>
							<Cell>{formatDateTime(frame.time, timeZone)}</Cell>
							<Cell>{frame.filter ?? '—'}</Cell>
							<Cell numeric>{frame.exposure === undefined ? '—' : formatExposureTime(frame.exposure)}</Cell>
							<Cell numeric>{formatPixelLength(frame.hfd)}</Cell>
							<Cell>{frame.object ?? '—'}</Cell>
							<Cell>{REASON_LABELS[frame.reason]}</Cell>
							<Cell>
								<FrameAction frame={frame} state={state} onDecide={(decision) => void decide(frame, decision)} />
							</Cell>
						</Row>
					))}
				</Table>
			)}
			{frames && frames.total > CAMPAIGN_PAGE_SIZE && <Pager page={page} total={frames.total} pageSize={CAMPAIGN_PAGE_SIZE} noun="frames" loading={loading} onPage={setPage} />}
		</section>
	)
}

// Decision an operator can make about a frame of a list: exclude a matched one (or clear its attachment), attach a
// candidate, or include an excluded one again.
function FrameAction({ frame, state, onDecide }: { readonly frame: CampaignFrameEntry; readonly state: CampaignFrameState; readonly onDecide: (decision: 'attached' | 'excluded' | undefined) => void }) {
	if (state === 'candidates')
		return (
			<Button variant="secondary" onClick={() => onDecide('attached')}>
				Attach
			</Button>
		)
	if (state === 'excluded')
		return (
			<Button variant="secondary" onClick={() => onDecide(undefined)}>
				Include
			</Button>
		)
	return (
		<span className="flex gap-1">
			{frame.decision === 'attached' && (
				<Button variant="secondary" title="Let the geometry decide again" onClick={() => onDecide(undefined)}>
					Detach
				</Button>
			)}
			<Button variant="secondary" onClick={() => onDecide('excluded')}>
				Exclude
			</Button>
		</span>
	)
}
