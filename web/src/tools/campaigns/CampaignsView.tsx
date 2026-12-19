import type { CampaignDocument, CampaignEntry } from 'api'
import { useEffect, useState } from 'react'
import { useSnapshot } from 'valtio'
import { campaignHandoff, campaignOpticsOf, campaignsState, deleteCampaign, goalAcceptedHours, goalHours, newCampaignDocument, newCampaignName, saveCampaign, sortedCampaigns, takeCampaignHandoff } from '../../campaigns/campaigns'
import { inventoryState } from '../../equipment/inventory'
import { formatDate, formatFixed, formatSentence } from '../../format'
import { useResolvedFramings } from '../../framing/resolve'
import { openInSky } from '../../images/skyHandoff'
import { useActiveTimeZone } from '../../location/useLocation'
import { activeProfile, activeSetup, profileState } from '../../profile/profile'
import { navigate, routeState } from '../../shell/route'
import { EmptyState, useWorkspacePanel, WorkspaceLayout } from '../../shell/WorkspaceLayout'
import { Actions } from '../../ui/Actions'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Checkbox'
import { ConfirmButton } from '../../ui/ConfirmButton'
import { List, ListItem } from '../../ui/List'
import { Notice } from '../../ui/Notice'
import { ProgressBar } from '../../ui/ProgressBar'
import { SectionHeading } from '../../ui/SectionHeading'
import { framingPreviewState, setPreviewCenter } from '../framing/framing'
import { CampaignDetail } from './CampaignDetail'
import { CampaignForm } from './CampaignForm'

// Campaigns tool: the fields of the sky the operator accumulates integration on, listed with their accepted hours of
// their goal hours, and the detail of the one the URL names (its field, progress, nights, and frames). New Campaign and
// Edit open the editor in the contextual panel; a new campaign takes the camera of the profile's Main Camera and the
// optics of its Equipment Setup by value. Show in Sky marks the center on the map; Open in Framing centers the Framing
// preview on it. Another tool (a Sequencer target, a framing, a sky object, a solved frame) hands over a new campaign, which
// opens the editor prefilled. Nothing here moves a device; campaigns are shared by every profile.

// What the editor edits: a new campaign, or a saved one from the revision it opened at.
type Editing = { readonly id?: string; readonly document: CampaignDocument; readonly revision: number }

// Shows a campaign, or the tool's own choice.
function showCampaign(id: string | undefined) {
	navigate(routeState, { workspace: 'tools', tool: 'campaigns', ...(id !== undefined && { campaign: id }) })
}

// Returns the document of a saved campaign, without what the server adds.
function documentOf({ id: _id, revision: _revision, createdAt: _created, updatedAt: _updated, summary: _summary, stackingProjectId: _project, ...document }: CampaignEntry): CampaignDocument {
	return document
}

// Campaigns tool.
export function CampaignsView() {
	const { campaigns, loaded } = useSnapshot(campaignsState)
	const { route } = useSnapshot(routeState)
	const profile = activeProfile(useSnapshot(profileState))
	const framings = useResolvedFramings()
	const timeZone = useActiveTimeZone()
	const panel = useWorkspacePanel('tools')
	const [archived, setArchived] = useState(false)
	const [editing, setEditing] = useState<Editing>()
	const [error, setError] = useState<string>()
	const listed = sortedCampaigns({ campaigns }, archived)
	const requested = route.workspace === 'tools' ? route.campaign : undefined
	const selected = (requested !== undefined ? (campaigns[requested] as CampaignEntry | undefined) : undefined) ?? listed[0]
	const handed = useSnapshot(campaignHandoff).pending?.at

	// Opens the editor on a new campaign another tool handed over.
	useEffect(() => {
		const document = takeCampaignHandoff()
		if (!document) return
		setEditing({ document, revision: 0 })
		panel.setOpen(true)
	}, [handed])

	// Opens the editor on a new campaign of the Main Camera with the optics of the Equipment Setup.
	function create() {
		const name = newCampaignName(Object.values(campaignsState.campaigns).map((campaign) => campaign.name))
		const optics = campaignOpticsOf(framings[0])
		setEditing({ document: newCampaignDocument(name, activeSetup(profile).MAIN_CAMERA?.equipmentId, optics), revision: 0 })
		panel.setOpen(true)
	}

	// Opens the editor on the campaign shown.
	function edit(campaign: CampaignEntry) {
		setEditing({ id: campaign.id, document: documentOf(campaign), revision: campaign.revision })
		panel.setOpen(true)
	}

	// Archives the campaign shown, or brings it back.
	async function archive(campaign: CampaignEntry) {
		setError(undefined)

		try {
			const outcome = await saveCampaign(campaignsState, { ...documentOf(campaign), archived: !campaign.archived }, campaign.revision, campaign.id)
			if (outcome.status === 'conflict') setError('Another tab changed this campaign; try again.')
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : String(failure))
		}
	}

	// Deletes the campaign shown.
	async function remove(campaign: CampaignEntry) {
		setError(undefined)

		try {
			await deleteCampaign(campaignsState, campaign.id, campaign.revision)
			showCampaign(undefined)
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : String(failure))
		}
	}

	// Centers the Framing preview on a campaign and opens the Framing tool.
	function openInFraming(campaign: CampaignEntry) {
		setPreviewCenter(framingPreviewState, campaign, campaign.name)
		navigate(routeState, { workspace: 'tools', tool: 'framing' })
	}

	const actions = (
		<Actions>
			<Button onClick={create}>New Campaign</Button>
		</Actions>
	)

	const editor =
		editing === undefined
			? undefined
			: {
					title: editing.id ? `Edit ${editing.document.name}` : 'New Campaign',
					content: (
						<CampaignForm
							key={editing.id ?? 'new'}
							{...(editing.id !== undefined && { id: editing.id })}
							initial={editing.document}
							revision={editing.revision}
							onSaved={(id) => {
								setEditing(undefined)
								showCampaign(id)
							}}
							onCancel={() => setEditing(undefined)}
						/>
					),
				}

	return (
		<WorkspaceLayout workspace="tools" title="Campaigns" actions={actions} panelState={panel} panel={editor ?? undefined}>
			<div className="h-full overflow-y-auto bg-base-000">
				<div className="mx-auto flex max-w-7xl flex-col gap-4 p-4">
					{error && <Notice error>{formatSentence(error)}</Notice>}
					{loaded && Object.keys(campaigns).length === 0 ? (
						<EmptyState title="No campaigns" description="A campaign follows one field of the sky across nights: every frame of its camera aimed there through its optics counts toward goals of hours per filter." action={<Button onClick={create}>New Campaign</Button>} />
					) : (
						<div className="grid grid-cols-1 gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
							<section className="flex min-w-0 flex-col gap-2">
								<SectionHeading as="h2">Campaigns</SectionHeading>
								<List emptyText="Every campaign is archived.">
									{listed.map((campaign) => (
										<CampaignItem key={campaign.id} campaign={campaign} selected={campaign.id === selected?.id} />
									))}
								</List>
								<Checkbox label="Show archived" checked={archived} onChange={setArchived} />
							</section>
							{selected && (
								<section className="flex min-w-0 flex-col gap-4">
									<div className="flex flex-wrap items-center gap-2">
										<h2 className="m-0 mr-auto text-lg leading-7 font-medium text-ink-100">
											{selected.name}
											{selected.archived && <span className="ml-2 text-sm text-ink-300">Archived</span>}
										</h2>
										<Button variant="secondary" onClick={() => edit(selected)}>
											Edit
										</Button>
										<Button variant="secondary" onClick={() => openInSky([selected.rightAscension, selected.declination], selected.name)}>
											Show in Sky
										</Button>
										<Button variant="secondary" onClick={() => openInFraming(selected)}>
											Open in Framing
										</Button>
										<Button variant="secondary" onClick={() => void archive(selected)}>
											{selected.archived ? 'Unarchive' : 'Archive'}
										</Button>
										<ConfirmButton title={`Delete ${selected.name}`} message="The campaign and the frames attached or excluded by hand are forgotten. The frames themselves stay saved." confirmLabel="Delete" destructive onConfirm={() => void remove(selected)}>
											Delete
										</ConfirmButton>
									</div>
									<CampaignDetail key={selected.id} campaign={selected} timeZone={timeZone} />
								</section>
							)}
						</div>
					)}
				</div>
			</div>
		</WorkspaceLayout>
	)
}

// Item of the list: the name, the camera, the accepted hours of the goal hours with a bar, and the last night.
function CampaignItem({ campaign, selected }: { readonly campaign: CampaignEntry; readonly selected: boolean }) {
	const { equipment } = useSnapshot(inventoryState)
	const camera = campaign.cameraId === undefined ? 'No camera' : (equipment.find((item) => item.id === campaign.cameraId)?.name ?? 'Unknown camera')
	const goal = goalHours(campaign)
	const accepted = goalAcceptedHours(campaign, campaign.summary)
	const timeZone = useActiveTimeZone()
	const last = campaign.summary.lastAt === undefined ? 'No frames yet' : `Last ${formatDate(campaign.summary.lastAt, timeZone)}`

	return (
		<ListItem
			title={campaign.name}
			opens
			selected={selected}
			onClick={() => showCampaign(campaign.id)}
			description={
				<span className="flex flex-col gap-1">
					<span>{`${camera} · ${last}`}</span>
					<span>{goal > 0 ? `${formatFixed(accepted, 1)} of ${formatFixed(goal, 1)} h` : `${formatFixed(campaign.summary.seconds / 3600, 1)} h, no goals`}</span>
					{goal > 0 && <ProgressBar fraction={accepted / goal} tone={accepted >= goal ? 'success' : 'neutral'} />}
				</span>
			}
		/>
	)
}
