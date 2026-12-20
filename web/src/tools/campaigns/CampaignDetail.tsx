import type { CampaignEntry, CampaignProgress } from 'api'
import { toDeg } from 'nebulosa/src/math/units/angle'
import { useEffect, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { type CampaignBuildUp, campaignBuildUp, campaignFraming, campaignsState, campaignVerdict, fetchCampaignProgress, formatIntegration, goalHours, goalRemainingHours, stackCampaign } from '../../campaigns/campaigns'
import { inventoryState } from '../../equipment/inventory'
import { formatAngularSize, formatCount, formatDateTime, formatFixed, formatPixelLength, formatSentence } from '../../format'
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
import { ProgressBar } from '../../ui/ProgressBar'
import { Readout } from '../../ui/Readout'
import { SectionHeading } from '../../ui/SectionHeading'
import { Cell, Row, Table } from '../../ui/Table'
import { imageStackingRuntime, reviewStackingImport } from '../imagestacking/projects'
import { CampaignBuildUpCharts } from './CampaignBuildUp'
import { FramesSection } from './CampaignFrames'

// Detail of a campaign in the Campaigns tool, led by how far it is: its progress in a sentence (the hours toward the goals,
// what each goal lacks, and the nights that takes at the pace), a readout per goal with what it lacks, and how the hours
// built up night by night; then the progress per filter, its nights with a Show frames per night, its frames in three
// lists where the operator attaches, excludes, or includes them, and last its field (center, orientation, camera, field of
// view, image scale, and notes). Stack in Image Stacking imports the accepted frames of the nights chosen into the
// campaign's project there (created the first time) and opens their review, and becomes the main action once every goal
// is met; the nights not in it yet are pointed out. The progress and the frames are read again whenever the campaign's
// frames or decisions change on the server; nights are evenings of the display zone. All integration is in hours.

// Classes of a column of a table hidden in a narrow detail (a phone, or beside the docked panel), which keeps the columns a
// decision needs.
const NARROW_HIDDEN = '@max-xl:hidden'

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
	const [attempt, setAttempt] = useState(0)
	// Night the Frames section lists, YYYY-MM-DD; absent for every night.
	const [night, setNight] = useState<string>()
	const frames = useRef<HTMLElement>(null)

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
	}, [campaign.id, timeZone, changes, attempt])

	// Lists the frames of a night and brings them into view.
	function showNight(date: string) {
		setNight(date)
		frames.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
	}

	return (
		<div className="flex flex-col gap-6">
			{error && (
				<div className="flex flex-col items-start gap-2">
					<Notice error>{`Could not read the progress: ${formatSentence(error)}`}</Notice>
					<Button variant="secondary" onClick={() => setAttempt((value) => value + 1)}>
						Retry
					</Button>
				</div>
			)}
			{progress ? (
				<>
					<Overview progress={progress} />
					<ProgressSection progress={progress} timeZone={timeZone} />
					<NightsSection campaign={campaign} progress={progress} timeZone={timeZone} onShowNight={showNight} />
				</>
			) : (
				!error && <p className="m-0 text-sm leading-5 text-ink-300">Reading the progress…</p>
			)}
			<FramesSection ref={frames} campaign={campaign} changes={changes} timeZone={timeZone} nights={progress?.nights.map((each) => each.night) ?? []} night={night} onNight={setNight} />
			<FieldSection campaign={campaign} />
		</div>
	)
}

// How far a campaign is: the sentence of its progress, a readout per goal with what it lacks and a bar, and the build-up
// of its hours night by night from its second night on.
function Overview({ progress }: { readonly progress: CampaignProgress }) {
	const { goals, summary, nights } = progress
	const buildUp: readonly CampaignBuildUp[] = nights.length > 1 ? campaignBuildUp(progress) : []

	return (
		<section className="flex flex-col gap-4">
			<p className="m-0 max-w-[75ch] text-sm leading-5 text-pretty text-ink-100">{campaignVerdict(progress)}</p>
			<div className="grid grid-cols-2 gap-x-4 gap-y-3 @xl:grid-cols-3 @4xl:grid-cols-4">
				{goals.length > 0 ? (
					goals.map((goal) => {
						const remaining = goalRemainingHours(goal)
						return (
							<div key={goal.filter ?? ''} className="flex min-w-0 flex-col gap-1.5">
								<Readout label={goal.filter ?? 'No filter'} caption={`of ${formatIntegration(goal.hours * 3600)} · ${remaining > 0 ? `${formatIntegration(remaining * 3600)} to go` : 'Reached'}`}>
									{formatIntegration(goal.seconds)}
								</Readout>
								<ProgressBar fraction={goal.seconds / 3600 / goal.hours} tone={remaining > 0 ? 'neutral' : 'success'} />
							</div>
						)
					})
				) : (
					<Readout label="Accepted" caption={`${formatCount(summary.frames)} ${summary.frames === 1 ? 'frame' : 'frames'} over ${nights.length} ${nights.length === 1 ? 'night' : 'nights'}`}>
						{formatIntegration(summary.seconds)}
					</Readout>
				)}
			</div>
			{buildUp.length > 0 && <CampaignBuildUpCharts series={buildUp} />}
		</section>
	)
}

// Progress of a campaign toward each goal, with the filters no goal names, every accepted frame in all, and the frames
// whose exposure is unknown.
function ProgressSection({ progress, timeZone }: { readonly progress: CampaignProgress; readonly timeZone: string }) {
	const { goals, others, summary, unknownExposure } = progress
	const lastFrame = (time: number | undefined) => (time === undefined ? '—' : formatDateTime(time, timeZone, false))

	return (
		<section className="flex flex-col gap-2">
			<SectionHeading as="h3">Progress</SectionHeading>
			<Table
				columns={[
					'Filter',
					{ key: 'accepted', label: 'Accepted', numeric: true },
					{ key: 'goal', label: 'Goal', numeric: true, className: NARROW_HIDDEN },
					{ key: 'remaining', label: 'To go', numeric: true },
					{ key: 'frames', label: 'Frames', numeric: true },
					{ key: 'last', label: 'Last frame', className: NARROW_HIDDEN },
				]}
			>
				{goals.map((goal) => {
					const remaining = goalRemainingHours(goal)
					return (
						<Row key={goal.filter ?? ''}>
							<Cell className="whitespace-nowrap">{goal.filter ?? 'No filter'}</Cell>
							<Cell numeric>{formatIntegration(goal.seconds)}</Cell>
							<Cell numeric className={NARROW_HIDDEN}>
								{formatIntegration(goal.hours * 3600)}
							</Cell>
							<Cell numeric className={remaining > 0 ? undefined : 'text-success'}>
								{remaining > 0 ? formatIntegration(remaining * 3600) : 'Reached'}
							</Cell>
							<Cell numeric>{formatCount(goal.frames)}</Cell>
							<Cell className={NARROW_HIDDEN}>{lastFrame(goal.lastAt)}</Cell>
						</Row>
					)
				})}
				{others.map((total) => (
					<Row key={`other:${total.filter ?? ''}`} title="Accepted frames of a filter no goal names, which count toward no goal">
						<Cell className="whitespace-nowrap">{`${total.filter ?? 'No filter'} (no goal)`}</Cell>
						<Cell numeric>{formatIntegration(total.seconds)}</Cell>
						<Cell numeric className={NARROW_HIDDEN}>
							—
						</Cell>
						<Cell numeric>—</Cell>
						<Cell numeric>{formatCount(total.frames)}</Cell>
						<Cell className={NARROW_HIDDEN}>{lastFrame(total.lastAt)}</Cell>
					</Row>
				))}
				<Row title="Every accepted frame, those of filters no goal names included">
					<Cell className="font-medium whitespace-nowrap text-ink-100">All accepted</Cell>
					<Cell numeric className="font-medium text-ink-100">
						{formatIntegration(summary.seconds)}
					</Cell>
					<Cell numeric className={NARROW_HIDDEN}>
						{goals.length > 0 ? formatIntegration(goalHours(progress) * 3600) : '—'}
					</Cell>
					<Cell numeric />
					<Cell numeric className="font-medium text-ink-100">
						{formatCount(summary.frames)}
					</Cell>
					<Cell className={NARROW_HIDDEN}>{lastFrame(summary.lastAt)}</Cell>
				</Row>
			</Table>
			{unknownExposure > 0 && <Notice warning>{`${formatCount(unknownExposure)} accepted ${unknownExposure === 1 ? 'frame records' : 'frames record'} no exposure and ${unknownExposure === 1 ? 'adds' : 'add'} no time.`}</Notice>}
		</section>
	)
}

// Props of the Nights section.
interface NightsSectionProps {
	readonly campaign: CampaignEntry
	readonly progress: CampaignProgress
	readonly timeZone: string
	// Lists the frames of a night (YYYY-MM-DD) in the Frames section.
	readonly onShowNight: (night: string) => void
}

// Nights of a campaign, the latest first: a column of hours per goal filter, and the frames of each a click away.
function NightsSection({ campaign, progress, timeZone, onShowNight }: NightsSectionProps) {
	const [stacking, setStacking] = useState(false)
	if (progress.nights.length === 0) return null
	const { stacking: project, goals } = progress
	const keys = goals.map((goal) => goal.filter?.trim().toLowerCase() ?? '')
	const met = goals.length > 0 && goals.every((goal) => goalRemainingHours(goal) === 0)
	const stacked = project !== undefined && project.unstacked.length === 0
	const filterHours = (night: CampaignProgress['nights'][number], key: string) => night.filters.reduce((total, filter) => total + ((filter.filter?.trim().toLowerCase() ?? '') === key ? filter.seconds : 0), 0)
	const otherHours = (night: CampaignProgress['nights'][number]) => night.filters.reduce((total, filter) => total + (keys.includes(filter.filter?.trim().toLowerCase() ?? '') ? 0 : filter.seconds), 0)
	const others = progress.others.length > 0

	return (
		<section className="flex flex-col gap-2">
			<div className="flex flex-wrap items-center gap-2">
				<SectionHeading as="h3" className="mr-auto">
					Nights
				</SectionHeading>
				<Button variant={met && !stacked ? 'primary' : 'secondary'} disabled={stacked} title={stacked ? 'Every night is in its Image Stacking project already.' : undefined} onClick={() => setStacking(true)}>
					Stack in Image Stacking
				</Button>
			</div>
			{project && (
				<p className="m-0 flex flex-wrap items-center gap-x-2 text-sm leading-5 text-ink-300">
					<span>{stacked ? 'Every night is in its Image Stacking project.' : `${project.unstacked.length} ${project.unstacked.length === 1 ? 'night is' : 'nights are'} not in its Image Stacking project yet.`}</span>
					<LinkButton onClick={() => navigate(routeState, { workspace: 'darkroom', tool: 'image-stacking', project: project.projectId })}>Open the project</LinkButton>
				</p>
			)}
			{stacking && <StackDialog campaign={campaign} progress={progress} timeZone={timeZone} onClose={() => setStacking(false)} />}
			<Table
				columns={[
					'Night',
					...(goals.length > 0 ? goals.map((goal, index) => ({ key: `goal:${keys[index]}`, label: goal.filter ?? 'No filter', numeric: true, className: NARROW_HIDDEN })) : []),
					...(others || goals.length === 0 ? [{ key: 'others', label: goals.length === 0 ? 'Filters' : 'Others', numeric: goals.length > 0, className: NARROW_HIDDEN }] : []),
					{ key: 'frames', label: 'Frames', numeric: true },
					{ key: 'hours', label: 'Time', numeric: true },
					{ key: 'hfd', label: 'HFD', numeric: true, className: NARROW_HIDDEN },
					{ key: 'fwhm', label: 'FWHM', numeric: true, className: NARROW_HIDDEN },
					{ key: 'show', label: '' },
				]}
				className="max-h-80"
			>
				{progress.nights.map((night) => (
					<Row key={night.night}>
						<Cell className="whitespace-nowrap">{night.night}</Cell>
						{goals.map((goal, index) => (
							<Cell key={goal.filter ?? ''} numeric className={NARROW_HIDDEN}>
								{formatIntegration(filterHours(night, keys[index]))}
							</Cell>
						))}
						{goals.length === 0 && <Cell className={NARROW_HIDDEN}>{night.filters.map((filter) => `${filter.filter ?? 'No filter'} ${formatIntegration(filter.seconds)}`).join(' · ')}</Cell>}
						{goals.length > 0 && others && (
							<Cell numeric className={NARROW_HIDDEN}>
								{formatIntegration(otherHours(night))}
							</Cell>
						)}
						<Cell numeric>{formatCount(night.frames)}</Cell>
						<Cell numeric>{formatIntegration(night.seconds)}</Cell>
						<Cell numeric className={NARROW_HIDDEN}>
							{formatPixelLength(night.hfd)}
						</Cell>
						<Cell numeric className={NARROW_HIDDEN}>
							{formatPixelLength(night.fwhm)}
						</Cell>
						<Cell className="text-right">
							<LinkButton title={`List the frames of ${night.night}`} onClick={() => onShowNight(night.night)}>
								Frames
							</LinkButton>
						</Cell>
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
			navigate(routeState, { workspace: 'darkroom', tool: 'image-stacking', project: projectId })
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
				<div className={progress.nights.length > 8 ? 'flex max-h-72 flex-col gap-1 overflow-y-auto' : 'flex flex-col gap-1'}>
					{progress.nights.map((night) => (
						<Checkbox
							key={night.night}
							label={`${night.night} · ${formatCount(night.frames)} ${night.frames === 1 ? 'frame' : 'frames'} · ${formatIntegration(night.seconds)}${progress.stacking && !progress.stacking.unstacked.includes(night.night) ? ' · in the project' : ''}`}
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
					<Button disabled={pending || chosen.size === 0} title={pending ? 'The nights are being imported.' : chosen.size === 0 ? 'Choose a night to stack.' : undefined} onClick={() => void stack()}>
						Stack
					</Button>
				</Actions>
			</div>
		</Modal>
	)
}

// Field of a campaign: its center, orientation, camera, and the optics its field is computed from.
function FieldSection({ campaign }: { readonly campaign: CampaignEntry }) {
	const { equipment } = useSnapshot(inventoryState)
	const { coordinates } = imageAstrometrySettings(activeProfile(useSnapshot(profileState)).settings)
	const camera = campaign.cameraId === undefined ? undefined : equipment.find((item) => item.id === campaign.cameraId)
	const field = campaignFraming(campaign.optics)
	const { orientation } = campaign

	return (
		<section className="flex flex-col gap-2">
			<SectionHeading as="h3">Field</SectionHeading>
			<DataList>
				<DataRow label="RA (J2000)">{formatRightAscensionAs(campaign.rightAscension, coordinates)}</DataRow>
				<DataRow label="Dec (J2000)">{formatDeclinationAs(campaign.declination, coordinates)}</DataRow>
				<DataRow label="Orientation">{orientation ? `PA ${formatFixed(toDeg(orientation.positionAngle), 1)}°${orientation.flipEquivalent ? ' or + 180°' : ''}` : 'Any'}</DataRow>
				<DataRow label="Camera" tone={camera ? undefined : 'danger'}>
					{camera?.name ?? 'Deleted: no frame counts'}
				</DataRow>
				<DataRow label="Field of view">{isFraming(field) ? `${formatAngularSize(field.width)} × ${formatAngularSize(field.height)}` : 'Unknown'}</DataRow>
				{isFraming(field) && field.scale !== undefined && <DataRow label="Image scale">{`${formatFixed(field.scale, 2)}″/px`}</DataRow>}
				<DataRow label="Focal length">{`${formatFixed(campaign.optics.focalLength, 0)} mm`}</DataRow>
				<DataRow label="Pixel size">{`${formatFixed(campaign.optics.pixelSize.x, 2)} µm`}</DataRow>
				{campaign.notes && <DataRow label="Notes">{campaign.notes}</DataRow>}
			</DataList>
		</section>
	)
}
