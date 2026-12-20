import type { CampaignDocument, CampaignEntry } from 'api'
import { cn } from 'cn'
import { useEffect, useState } from 'react'
import { useSnapshot } from 'valtio'
import {
	campaignDraftOf,
	campaignEditor,
	campaignHandoff,
	campaignOpticsOf,
	type CampaignOrder,
	campaignsState,
	deleteCampaign,
	editCampaign,
	formatIntegration,
	goalAcceptedHours,
	goalHours,
	newCampaignDraft,
	newCampaignName,
	opticsGap,
	orderCampaigns,
	refreshCampaigns,
	saveCampaign,
	sortedCampaigns,
	takeCampaignHandoff,
} from '../../campaigns/campaigns'
import { inventoryState } from '../../equipment/inventory'
import { formatCount, formatDate, formatSentence } from '../../format'
import { useResolvedFramings } from '../../framing/resolve'
import { openInSky } from '../../images/skyHandoff'
import { useActiveTimeZone } from '../../location/useLocation'
import { activeProfile, activeSetup, profileState } from '../../profile/profile'
import { navigate, routeState } from '../../shell/route'
import { NARROW_SCREEN, useMediaQuery } from '../../shell/useMediaQuery'
import { EmptyState, useWorkspacePanel, WorkspaceLayout } from '../../shell/WorkspaceLayout'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Checkbox'
import { IconButton } from '../../ui/IconButton'
import { LinkButton } from '../../ui/LinkButton'
import { List, ListItem } from '../../ui/List'
import { Modal, ModalActions } from '../../ui/Modal'
import { Notice } from '../../ui/Notice'
import { ProgressBar } from '../../ui/ProgressBar'
import { SectionHeading } from '../../ui/SectionHeading'
import { Select } from '../../ui/Select'
import { StatusBadge } from '../../ui/StatusBadge'
import { TextInput } from '../../ui/TextInput'
import { framingPreviewState, setPreviewCenter } from '../framing/framing'
import { CampaignDetail } from './CampaignDetail'
import { CampaignForm } from './CampaignForm'

// Campaigns tool: the fields of the sky the operator accumulates integration on, listed with their accepted hours toward
// their goal hours, and the detail of the one the URL names (its progress, nights, frames, and field). The workspace
// actions act on the campaign shown: Edit, Show in Sky (marks its center on the map), Open in Framing (centers the Framing
// preview on it), Archive, and Delete, which says what is lost and offers Archive instead. New Campaign and Edit open the
// editor in the contextual panel on the draft of campaignEditor, which survives leaving the tool: the panel's close keeps
// it, said under the detail with Resume and Discard, and only Cancel or Save ends it. A new campaign takes the camera of
// the profile's Main Camera and the optics of its Equipment Setup by value, or says why they could not be copied. Another
// tool (a Sequencer target, a framing, a sky object, a solved frame) hands over a new campaign, which opens the editor
// prefilled. The list and the detail scroll apart on wide screens; a narrow screen picks the campaign from a select. A long
// list offers a search by name and an order (name, latest frame, progress). Nothing here moves a device; campaigns are
// shared by every profile.

// Id of the editor's form, which the Save action of the panel's header submits.
const EDITOR_FORM_ID = 'campaigns-editor'

// Width below which the list stacks over the detail and a select picks the campaign instead: Tailwind's lg breakpoint.
const STACKED_SCREEN = '(width < 64rem)'

// Campaigns the list holds above which it offers a search by name and an order.
const LONG_LIST = 5

// Orders of the list, in the order offered.
const CAMPAIGN_ORDERS: readonly CampaignOrder[] = ['name', 'latest', 'progress']

// Labels of the orders of the list.
const ORDER_LABELS: Readonly<Record<CampaignOrder, string>> = { name: 'Name', latest: 'Latest frame first', progress: 'Furthest toward its goals first' }

// What the tool just did to a campaign that left the view, said until another campaign is shown.
type Done = { readonly kind: 'archived' | 'deleted'; readonly campaign: CampaignEntry }

// Shows a campaign, or the tool's own choice.
function showCampaign(id: string | undefined) {
	navigate(routeState, { workspace: 'darkroom', tool: 'campaigns', ...(id !== undefined && { campaign: id }) })
}

// Returns the document of a saved campaign, without what the server adds.
function documentOf({ id: _id, revision: _revision, createdAt: _created, updatedAt: _updated, summary: _summary, stackingProjectId: _project, ...document }: CampaignEntry): CampaignDocument {
	return document
}

// Campaigns tool.
export function CampaignsView() {
	const { campaigns, loaded, failed } = useSnapshot(campaignsState)
	const { editing } = useSnapshot(campaignEditor)
	const { route } = useSnapshot(routeState)
	const profile = activeProfile(useSnapshot(profileState))
	const framings = useResolvedFramings()
	const timeZone = useActiveTimeZone()
	const panel = useWorkspacePanel('tools')
	const narrow = useMediaQuery(NARROW_SCREEN)
	const stacked = useMediaQuery(STACKED_SCREEN)
	const [archived, setArchived] = useState(false)
	const [deleting, setDeleting] = useState(false)
	const [done, setDone] = useState<Done>()
	const [error, setError] = useState<string>()
	const [order, setOrder] = useState<CampaignOrder>('name')
	const [search, setSearch] = useState('')
	const shown = sortedCampaigns({ campaigns }, archived)
	// Whether the list is long enough for a search and an order to help find a campaign.
	const long = shown.length > LONG_LIST
	const listed = orderCampaigns(shown, order, long ? search : '')
	const requested = route.workspace === 'darkroom' ? route.campaign : undefined
	const named = requested !== undefined ? (campaigns[requested] as CampaignEntry | undefined) : undefined
	// A campaign archived while the archived ones are hidden leaves the list, and the next one is shown.
	const selected = (named && (archived || !named.archived) ? named : undefined) ?? listed[0] ?? shown[0]
	const handed = useSnapshot(campaignHandoff).pending?.at
	const edited = editing?.id === undefined ? undefined : campaigns[editing.id]

	// Opens the editor on a new campaign another tool handed over.
	useEffect(() => {
		const document = takeCampaignHandoff()
		if (!document) return
		editCampaign(document, 0)
		panel.setOpen(true)
	}, [handed])

	// Forgets what was done to a campaign once another is shown.
	useEffect(() => {
		if (done && selected?.id !== done.campaign.id) return
		setDone(undefined)
	}, [selected?.id])

	// Opens the editor on a new campaign of the Main Camera with the optics of the Equipment Setup, or says why they could
	// not be copied.
	function create() {
		const name = newCampaignName(Object.values(campaignsState.campaigns).map((campaign) => campaign.name))
		const optics = campaignOpticsOf(framings[0])
		editCampaign(newCampaignDraft(name, activeSetup(profile).MAIN_CAMERA?.equipmentId, optics), 0, undefined, optics ? undefined : opticsGap(framings[0]))
		panel.setOpen(true)
	}

	// Opens the editor on a saved campaign.
	function edit(campaign: CampaignEntry) {
		editCampaign(campaignDraftOf(documentOf(campaign)), campaign.revision, campaign.id)
		panel.setOpen(true)
	}

	// Drops the draft of the editor.
	function discard() {
		campaignEditor.editing = undefined
	}

	// Archives a campaign, or brings it back; an archived one leaves the list unless the archived ones are shown.
	async function archive(campaign: CampaignEntry) {
		setError(undefined)

		try {
			const outcome = await saveCampaign(campaignsState, { ...documentOf(campaign), archived: !campaign.archived }, campaign.revision, campaign.id)
			if (outcome.status === 'conflict') setError('Another tab changed this campaign; try again.')
			else setDone(outcome.campaign.archived ? { kind: 'archived', campaign: outcome.campaign } : undefined)
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : String(failure))
		}
	}

	// Deletes a campaign, and the editor's draft of it.
	async function remove(campaign: CampaignEntry) {
		setDeleting(false)
		setError(undefined)

		try {
			await deleteCampaign(campaignsState, campaign.id, campaign.revision)
			if (campaignEditor.editing?.id === campaign.id) discard()
			setDone({ kind: 'deleted', campaign })
			showCampaign(undefined)
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : String(failure))
		}
	}

	// Centers the Framing preview on a campaign and opens the Framing tool.
	function openInFraming(campaign: CampaignEntry) {
		setPreviewCenter(framingPreviewState, campaign, campaign.name)
		navigate(routeState, { workspace: 'planner', tool: 'framing' })
	}

	const actions = (
		<>
			{narrow ? <IconButton icon="plus" label="New Campaign" onClick={create} /> : <Button onClick={create}>New Campaign</Button>}
			{selected && (
				<>
					<IconButton icon="edit" label={`Edit ${selected.name}`} pressed={panel.open && editing?.id === selected.id} onClick={() => edit(selected)} />
					<IconButton icon="sky" label={`Show ${selected.name} in Sky`} onClick={() => openInSky([selected.rightAscension, selected.declination], selected.name)} />
					<IconButton icon="frame" label={`Open ${selected.name} in Framing`} onClick={() => openInFraming(selected)} />
					<IconButton icon="archive" label={selected.archived ? `Unarchive ${selected.name}` : `Archive ${selected.name}: it keeps counting its frames, out of the list and of Camera Acquisition’s Aim`} pressed={selected.archived} onClick={() => void archive(selected)} />
					<IconButton icon="trash" label={`Delete ${selected.name}`} onClick={() => setDeleting(true)} />
				</>
			)}
		</>
	)

	const editor = editing && {
		title: editing.id ? `Edit ${edited?.name ?? editing.document.name}` : 'New Campaign',
		content: (
			<CampaignForm
				formId={EDITOR_FORM_ID}
				onSaved={(id) => {
					discard()
					showCampaign(id)
				}}
				onCancel={discard}
			/>
		),
	}

	// What the editor holds while it is out of sight, or while it edits another campaign than the one shown.
	const draftNotice = editing && (!panel.open || (editing.id !== undefined && editing.id !== selected?.id)) && (
		<Notice>
			<span className="flex flex-wrap items-center gap-x-3 gap-y-1">
				<span>
					{editing.id === undefined ? `${editing.document.name.trim() ? editing.document.name : 'A new campaign'} is not saved yet.` : !panel.open ? `Edits of ${edited?.name ?? editing.document.name} are not saved yet.` : `The editor holds ${edited?.name ?? editing.document.name}, not the campaign shown.`}
				</span>
				{!panel.open && <LinkButton onClick={() => panel.setOpen(true)}>Resume</LinkButton>}
				{editing.id !== undefined && editing.id !== selected?.id && edited && <LinkButton onClick={() => showCampaign(edited.id)}>Show it</LinkButton>}
				{!panel.open && <LinkButton onClick={discard}>Discard</LinkButton>}
			</span>
		</Notice>
	)

	const doneNotice = done && (
		<Notice>
			{done.kind === 'archived' ? (
				<span className="flex flex-wrap items-center gap-x-3 gap-y-1">
					<span>{`${done.campaign.name} is archived: it keeps counting its frames, out of this list and of Camera Acquisition’s Aim.`}</span>
					<LinkButton onClick={() => void archive(campaignsState.campaigns[done.campaign.id] ?? done.campaign)}>Unarchive</LinkButton>
				</span>
			) : (
				`${done.campaign.name} is deleted. Its frames stay saved, and so does its Image Stacking project.`
			)}
		</Notice>
	)

	return (
		<WorkspaceLayout workspace="darkroom" title="Campaigns" actions={actions} compactActions={narrow} panelState={panel} panel={editor ?? undefined}>
			<div className="h-full overflow-y-auto bg-base-000 lg:overflow-hidden">
				{!loaded ? (
					<div className="flex flex-col items-start gap-2 p-4">
						{failed ? (
							<>
								<Notice error>{`Could not read the campaigns: ${formatSentence(failed)}`}</Notice>
								<Button variant="secondary" onClick={() => void refreshCampaigns(campaignsState)}>
									Retry
								</Button>
							</>
						) : (
							<p className="m-0 text-sm leading-5 text-ink-300">Reading the campaigns…</p>
						)}
					</div>
				) : Object.keys(campaigns).length === 0 ? (
					<div className="flex flex-col gap-4 p-4">
						{doneNotice}
						{draftNotice}
						<EmptyState title="No campaigns" description="A campaign follows one field of the sky across nights: every frame of its camera aimed there through its optics counts toward goals of hours per filter." action={<Button onClick={create}>New Campaign</Button>} />
					</div>
				) : (
					<div className="mx-auto grid max-w-7xl grid-cols-1 lg:h-full lg:grid-cols-[18rem_minmax(0,1fr)]">
						{stacked ? (
							<div className="flex flex-wrap items-end gap-x-4 gap-y-2 px-4 pt-4">
								<Select label="Campaign" className="min-w-48 flex-1" options={listed.map((campaign) => campaign.id)} value={selected?.id ?? ''} format={(id) => campaignLabel(campaigns[id])} onChange={showCampaign} />
								{long && <Select label="Order" className="w-40 flex-none" options={CAMPAIGN_ORDERS} value={order} format={(value) => ORDER_LABELS[value]} onChange={setOrder} />}
								<Checkbox label="Show archived" checked={archived} onChange={setArchived} className="pb-2" />
							</div>
						) : (
							<aside className="flex min-h-0 flex-col gap-2 overflow-y-auto p-4">
								<SectionHeading as="h2">Campaigns</SectionHeading>
								{long && (
									<div className="flex flex-col gap-2">
										<TextInput label="Find campaign" placeholder="By name" value={search} onChange={(event) => setSearch(event.target.value)} />
										<Select label="Order" options={CAMPAIGN_ORDERS} value={order} format={(value) => ORDER_LABELS[value]} onChange={setOrder} />
									</div>
								)}
								<List emptyText={shown.length === 0 ? 'Every campaign is archived: show the archived ones to see them.' : 'No campaign has this name.'}>
									{listed.map((campaign) => (
										<CampaignItem key={campaign.id} campaign={campaign} selected={campaign.id === selected?.id} timeZone={timeZone} />
									))}
								</List>
								<Checkbox label="Show archived" checked={archived} onChange={setArchived} />
							</aside>
						)}
						<div className="@container flex min-w-0 flex-col gap-4 p-4 lg:min-h-0 lg:overflow-y-auto">
							{error && <Notice error>{formatSentence(error)}</Notice>}
							{doneNotice}
							{draftNotice}
							{selected ? (
								<>
									<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
										<h2 className="m-0 min-w-0 text-lg leading-7 font-medium text-balance text-ink-100">{selected.name}</h2>
										{selected.archived && <StatusBadge tone="muted" label="Archived" />}
									</div>
									<CampaignDetail key={selected.id} campaign={selected} timeZone={timeZone} />
								</>
							) : (
								<p className="m-0 text-sm leading-5 text-ink-300">Every campaign is archived: show the archived ones to see them.</p>
							)}
						</div>
					</div>
				)}
			</div>
			{selected && (
				<Modal open={deleting} onClose={() => setDeleting(false)} title={`Delete ${selected.name}?`} className="max-w-md">
					<p className="m-0">{deleteMessage(selected)}</p>
					<ModalActions>
						{!selected.archived && (
							<Button
								variant="secondary"
								className="mr-auto"
								onClick={() => {
									setDeleting(false)
									void archive(selected)
								}}
							>
								Archive Instead
							</Button>
						)}
						<Button variant="secondary" data-autofocus onClick={() => setDeleting(false)}>
							Cancel
						</Button>
						<Button variant="danger" onClick={() => void remove(selected)}>
							Delete
						</Button>
					</ModalActions>
				</Modal>
			)}
		</WorkspaceLayout>
	)
}

// Returns what deleting a campaign loses and keeps, for its confirmation.
function deleteMessage({ summary, stackingProjectId }: CampaignEntry) {
	const counted = summary.frames === 0 ? 'No frame counts toward it yet.' : `Its ${formatCount(summary.frames)} accepted ${summary.frames === 1 ? 'frame' : 'frames'} (${formatIntegration(summary.seconds)}) stop being counted here.`
	return `${counted} The frames you attached or excluded by hand lose those decisions. The frames themselves stay saved${stackingProjectId ? ', and so does its Image Stacking project' : ''}. This cannot be undone; archiving hides the campaign and keeps everything.`
}

// Returns the accepted hours of a campaign toward its goal hours, with the word for a campaign whose goals are all met, or
// its accepted hours when it has no goals.
function progressText(campaign: CampaignEntry) {
	const goal = goalHours(campaign)
	if (goal === 0) return `${formatIntegration(campaign.summary.seconds)}, no goals`
	const accepted = goalAcceptedHours(campaign, campaign.summary)
	return accepted >= goal ? `${formatIntegration(goal * 3600)} · Goals reached` : `${formatIntegration(accepted * 3600)} of ${formatIntegration(goal * 3600)}`
}

// Returns the label of a campaign in the select of a narrow screen: its name, archived or not, and its progress.
function campaignLabel(campaign: CampaignEntry | undefined) {
	return campaign ? `${campaign.name}${campaign.archived ? ' (archived)' : ''} · ${progressText(campaign)}` : 'Campaign'
}

// Props of an item of the list.
interface CampaignItemProps {
	readonly campaign: CampaignEntry
	readonly selected: boolean
	// IANA zone the last frame's date is shown in.
	readonly timeZone: string
}

// Item of the list: the name, archived or not, the camera and the last night, and the accepted hours toward the goal hours
// with a bar, which turns to the success tone, with its word, once every goal is met.
function CampaignItem({ campaign, selected, timeZone }: CampaignItemProps) {
	const { equipment } = useSnapshot(inventoryState)
	const camera = campaign.cameraId === undefined ? 'No camera' : (equipment.find((item) => item.id === campaign.cameraId)?.name ?? 'Unknown camera')
	const goal = goalHours(campaign)
	const accepted = goalAcceptedHours(campaign, campaign.summary)
	const last = campaign.summary.lastAt === undefined ? 'No frames yet' : `Last ${formatDate(campaign.summary.lastAt, timeZone)}`

	return (
		<ListItem
			title={<span className={cn(campaign.archived && 'text-ink-300')}>{campaign.name}</span>}
			meta={campaign.archived ? 'Archived' : undefined}
			opens
			selected={selected}
			onClick={() => showCampaign(campaign.id)}
			description={
				<span className="flex flex-col gap-1">
					<span className="flex flex-wrap gap-x-1">
						<span className="whitespace-nowrap">{camera}</span>
						<span className="whitespace-nowrap">{`· ${last}`}</span>
					</span>
					<span className="tabular-nums">{progressText(campaign)}</span>
					{goal > 0 && <ProgressBar fraction={accepted / goal} tone={accepted >= goal ? 'success' : 'neutral'} />}
				</span>
			}
		/>
	)
}
