import type { CampaignEntry, CampaignGoal } from 'api'
import { nanoid } from 'nanoid'
import { deg, toDeg } from 'nebulosa/src/math/units/angle'
import { useState } from 'react'
import { useSnapshot } from 'valtio'
import {
	type CampaignDraft,
	type CampaignDraftField,
	type CampaignDraftOptics,
	type CampaignEditing,
	campaignBlockers,
	campaignDocumentOf,
	campaignDraftOf,
	campaignEditor,
	campaignFraming,
	campaignOpticsOf,
	campaignOpticsOfDraft,
	campaignsState,
	draftOpticsOf,
	overlappingCampaigns,
	saveCampaign,
} from '../../campaigns/campaigns'
import { controlRuntime } from '../../equipment-control/control'
import { roleDevice } from '../../equipment/equipment'
import { filterSlotName } from '../../equipment/filterslots'
import { cameraEquipment, inventoryState } from '../../equipment/inventory'
import { useWatchedDevices } from '../../equipment/useEquipment'
import { formatAngularSize, formatFixed, formatList, formatSentence } from '../../format'
import { isFraming } from '../../framing/geometry'
import { useResolvedFramings } from '../../framing/resolve'
import { formatDeclinationAs, formatRightAscensionAs } from '../../platesolving/coordinates'
import { AngleField } from '../../platesolving/PlateSolveControls'
import { activeProfile, activeSetup, imageAstrometrySettings, profileState } from '../../profile/profile'
import { CollapsibleSection } from '../../shell/CollapsibleSection'
import { panelActionReason } from '../../shell/panelActionLayout'
import { PanelActions } from '../../shell/PanelActions'
import { Actions } from '../../ui/Actions'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Checkbox'
import { DataList, DataRow } from '../../ui/DataRow'
import { IconButton } from '../../ui/IconButton'
import { Notice } from '../../ui/Notice'
import { NumberInput } from '../../ui/NumberInput'
import { Select } from '../../ui/Select'
import { TextInput } from '../../ui/TextInput'
import { CenterSearch } from '../framing/CenterSearch'

// Editor of a campaign in the contextual panel of the Campaigns tool, over the draft of campaignEditor, so leaving the tool
// keeps it: its name and notes, center (typed, or filled by the catalog search), optional orientation, camera, optics
// (typed, or copied by value from a framing, the Main Camera's of the Equipment Setup by default), with the field of view
// and image scale they give, and goals per filter, each filter chosen among the slots of the setup's filter wheel and the
// filters this campaign's frames recorded, or typed. A center and optics stay empty until given. Collapsible sections only;
// the last one reviews what the draft still lacks, the campaigns it overlaps, and a save another tab made first, with Cancel
// and Save; Save is also the panel's main action, and Enter in a field saves. Nothing is written until Save, from the
// revision the editor opened; a campaign another tab saved first is pointed out with its two ways out (keep theirs, or save
// this one over it). Another campaign of the same camera centered within the tolerance of this one is pointed out, never
// refused.

// Value of the filter of a goal chosen to type another name than those offered.
const TYPED_FILTER = '\u0000typed'

// Props of the editor.
export interface CampaignFormProps {
	// Id of the form, which the Save action of the panel's header submits.
	readonly formId: string
	// Called with the id of the campaign once saved.
	readonly onSaved: (id: string) => void
	// Called when the operator leaves the editor without saving.
	readonly onCancel: () => void
}

// Editor of a campaign.
export function CampaignForm({ formId, onSaved, onCancel }: CampaignFormProps) {
	const { editing } = useSnapshot(campaignEditor, { sync: true })
	if (!editing) return null
	return <DraftForm key={editing.id ?? 'new'} formId={formId} editing={editing} onSaved={onSaved} onCancel={onCancel} />
}

// Props of the editor of a draft.
interface DraftFormProps extends CampaignFormProps {
	readonly editing: CampaignEditing
}

// Editor of the draft the editor holds.
function DraftForm({ formId, editing, onSaved, onCancel }: DraftFormProps) {
	const { document: draft, goalKeys, id, opticsNote } = editing
	const [saving, setSaving] = useState(false)
	const [error, setError] = useState<string>()
	const [conflict, setConflict] = useState<{ readonly current: CampaignEntry | null }>()
	// Keys of the goals whose filter is typed rather than chosen.
	const [typed, setTyped] = useState<ReadonlySet<string>>(() => new Set())
	const { equipment } = useSnapshot(inventoryState)
	const { campaigns } = useSnapshot(campaignsState)
	const profile = activeProfile(useSnapshot(profileState))
	const { coordinates } = imageAstrometrySettings(profile.settings)
	const watched = useWatchedDevices()
	const control = useSnapshot(controlRuntime)
	const framings = useResolvedFramings()
	const cameras = cameraEquipment(equipment).filter((camera) => !camera.archived || camera.id === draft.cameraId)
	const sources = framings.filter((framing) => campaignOpticsOf(framing) !== undefined)
	const blockers = campaignBlockers(draft)
	const blocked = (field: CampaignDraftField) => blockers.find((blocker) => blocker.field === field)?.text
	const overlaps = overlappingCampaigns(draft, id, Object.values(campaigns))
	const field = campaignFraming(campaignOpticsOfDraft(draft.optics))
	const filters = filterChoices(slotNames(), id === undefined ? undefined : campaigns[id], draft.goals)

	// Names of the slots of the setup's filter wheel; undefined while the wheel is not known.
	function slotNames() {
		const wheel = roleDevice(activeSetup(profile), 'FILTER_WHEEL', watched)
		const slots = wheel && control.states.wheel[wheel.id]
		return slots ? Array.from({ length: slots.count }, (_, slot) => filterSlotName(slots, slot)) : undefined
	}

	// Changes the draft edited.
	function change(patch: Partial<CampaignDraft>) {
		const current = campaignEditor.editing
		if (current) current.document = { ...current.document, ...patch }
	}

	// Changes the optics of the draft.
	function changeOptics(patch: CampaignDraftOptics) {
		const current = campaignEditor.editing
		if (current) change({ optics: { ...current.document.optics, ...patch } })
	}

	// Changes one goal.
	function changeGoal(index: number, patch: Partial<CampaignGoal>) {
		const current = campaignEditor.editing
		if (current) change({ goals: current.document.goals.map((goal, i) => (i === index ? withFilter({ ...goal, ...patch }) : goal)) })
	}

	// Adds a goal of an hour through the first filter offered that no goal names yet.
	function addGoal() {
		const current = campaignEditor.editing
		if (!current) return
		const named = new Set(current.document.goals.map((goal) => goal.filter?.trim().toLowerCase() ?? ''))
		const filter = filters.find((name) => !named.has(name.trim().toLowerCase()))
		change({ goals: [...current.document.goals, withFilter({ hours: 1, filter: filter || undefined })] })
		current.goalKeys = [...current.goalKeys, nanoid()]
	}

	// Removes a goal.
	function removeGoal(index: number) {
		const current = campaignEditor.editing
		if (!current) return
		change({ goals: current.document.goals.filter((_, i) => i !== index) })
		current.goalKeys = current.goalKeys.filter((_, i) => i !== index)
	}

	// Writes the campaign from the revision it was edited from, or over the one another tab saved when asked; reads the
	// draft of the editor, so a field committed just before is saved with it.
	async function save(over?: number) {
		const current = campaignEditor.editing
		const document = current && campaignBlockers(current.document).length === 0 ? campaignDocumentOf(current.document) : undefined
		if (!current || !document) return
		setSaving(true)
		setError(undefined)

		try {
			const outcome = await saveCampaign(campaignsState, document, over ?? current.revision, current.id)
			if (outcome.status === 'saved') onSaved(outcome.campaign.id)
			else setConflict({ current: outcome.current })
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : String(failure))
		} finally {
			setSaving(false)
		}
	}

	// Takes the campaign another tab saved, dropping the edits.
	function keepTheirs(current: CampaignEntry) {
		const { id: _id, revision, createdAt: _created, updatedAt: _updated, summary: _summary, stackingProjectId: _project, ...document } = current
		const shown = campaignEditor.editing
		if (!shown) return
		shown.document = campaignDraftOf(document)
		shown.goalKeys = document.goals.map(() => nanoid())
		shown.revision = revision
		setConflict(undefined)
	}

	const { rightAscension, declination } = draft
	const center = rightAscension !== undefined && declination !== undefined ? `${formatRightAscensionAs(rightAscension, coordinates)} ${formatDeclinationAs(declination, coordinates)}` : 'Not chosen'
	const goalTotal = draft.goals.reduce((total, goal) => total + goal.hours, 0)

	return (
		<form
			id={formId}
			onSubmit={(event) => {
				// Enter or the panel's Save saves once the field being typed in committed what it holds, such as RA and Dec,
				// which commit when they lose the focus.
				event.preventDefault()
				const focused = window.document.activeElement
				if (focused instanceof HTMLElement && event.currentTarget.contains(focused)) focused.blur()
				void save()
			}}
		>
			<PanelActions actions={[{ id: 'save', icon: 'save', label: 'Save the campaign', form: formId, disabled: saving || blockers.length > 0, reason: panelActionReason(blockers[0]?.text) ?? 'it is being saved', primary: true }]} />
			<CollapsibleSection id="campaigns.editor.campaign" title="Campaign" summary={draft.name || 'No name'}>
				<TextInput label="Name" value={draft.name} invalid={!!blocked('name')} onChange={(event) => change({ name: event.target.value })} />
				<TextInput label="Notes" value={draft.notes ?? ''} onChange={(event) => change({ notes: event.target.value || undefined })} />
			</CollapsibleSection>

			<CollapsibleSection id="campaigns.editor.center" title="Center" summary={center}>
				<CenterSearch label="Find object" onPick={(point, name) => change({ rightAscension: point.rightAscension, declination: point.declination, ...(!draft.name.trim() || /^Campaign \d+$/.test(draft.name) ? { name } : {}) })} />
				<div className="grid grid-cols-2 gap-2">
					<AngleField label="RA (J2000)" hour placeholder="05 35 17" value={draft.rightAscension} onChange={(value) => change({ rightAscension: value })} />
					<AngleField label="Dec (J2000)" placeholder="-05 23 45" value={draft.declination} onChange={(value) => change({ declination: value })} />
				</div>
				<Checkbox label="Fixed orientation" checked={draft.orientation !== undefined} onChange={(checked) => change({ orientation: checked ? { positionAngle: 0, flipEquivalent: false } : undefined })} />
				{draft.orientation && (
					<>
						<NumberInput label="Position angle" suffix="°" min={0} max={359.9} step={0.1} value={Number(toDeg(draft.orientation.positionAngle).toFixed(1))} onChange={(value) => change({ orientation: { ...draft.orientation!, positionAngle: deg(value) } })} />
						<Checkbox label="Same field at θ + 180°" checked={draft.orientation.flipEquivalent} onChange={(flipEquivalent) => change({ orientation: { ...draft.orientation!, flipEquivalent } })} />
					</>
				)}
				<FieldHint>{blocked('center')}</FieldHint>
				{overlaps.length > 0 && <Notice warning>{`${formatList(overlaps.map((campaign) => campaign.name))} ${overlaps.length === 1 ? 'is' : 'are'} centered on the same field of this camera and may count the same frames.`}</Notice>}
			</CollapsibleSection>

			<CollapsibleSection id="campaigns.editor.optics" title="Camera and Optics" summary={isFraming(field) ? `${formatAngularSize(field.width)} × ${formatAngularSize(field.height)}` : 'No field yet'}>
				<Select label="Camera" options={['', ...cameras.map((camera) => camera.id)]} value={draft.cameraId ?? ''} format={(value) => (value ? (cameras.find((camera) => camera.id === value)?.name ?? 'Deleted camera') : 'None')} onChange={(value) => change({ cameraId: value || undefined })} />
				<FieldHint>{blocked('camera')}</FieldHint>
				<Select
					label="Copy optics from"
					options={['', ...sources.map((framing) => framing.id)]}
					value=""
					disabled={sources.length === 0}
					title={sources.length === 0 ? 'No framing gives a focal length and a sensor in pixels.' : undefined}
					format={(value) => (value ? (sources.find((framing) => framing.id === value)?.name ?? value) : sources.length === 0 ? 'No framing to copy' : 'Choose a framing')}
					onChange={(value) => {
						const framing = sources.find((item) => item.id === value)
						const optics = framing && campaignOpticsOf(framing)
						if (optics) change({ optics: draftOpticsOf(optics) })
					}}
				/>
				{opticsNote && !isFraming(field) && <Notice>{opticsNote}</Notice>}
				<NumberInput label="Focal length" suffix="mm" min={0} step={1} placeholder="800" value={draft.optics.focalLength} classNames={{ input: opticsMissing(draft.optics.focalLength) }} onChange={(focalLength) => changeOptics({ focalLength })} />
				<NumberInput label="Pixel size" suffix="µm" min={0} step={0.01} placeholder="3.76" value={draft.optics.pixelSize} classNames={{ input: opticsMissing(draft.optics.pixelSize) }} onChange={(pixelSize) => changeOptics({ pixelSize })} />
				<div className="grid grid-cols-2 gap-2">
					<NumberInput label="Width" suffix="px" min={0} step={1} placeholder="6248" value={draft.optics.width} classNames={{ input: opticsMissing(draft.optics.width) }} onChange={(width) => changeOptics({ width })} />
					<NumberInput label="Height" suffix="px" min={0} step={1} placeholder="4176" value={draft.optics.height} classNames={{ input: opticsMissing(draft.optics.height) }} onChange={(height) => changeOptics({ height })} />
				</div>
				{isFraming(field) ? (
					<DataList>
						<DataRow label="Field of view">{`${formatAngularSize(field.width)} × ${formatAngularSize(field.height)}`}</DataRow>
						{field.scale !== undefined && <DataRow label="Image scale">{`${formatFixed(field.scale, 2)}″/px`}</DataRow>}
					</DataList>
				) : (
					<FieldHint>{blocked('optics')}</FieldHint>
				)}
			</CollapsibleSection>

			<CollapsibleSection id="campaigns.editor.goals" title="Goals" summary={draft.goals.length === 0 ? 'None' : `${draft.goals.length} · ${formatFixed(goalTotal, 2)} h`}>
				{draft.goals.length === 0 && <p className="m-0 text-sm leading-5 text-ink-300">A goal is the hours of accepted frames a filter should reach; the progress and the pace count toward it.</p>}
				{draft.goals.map((goal, index) => {
					const key = goalKeys[index]
					const typing = typed.has(key) || (goal.filter !== undefined && !filters.includes(goal.filter))

					return (
						<div key={key} className="flex flex-col gap-2 rounded-sm border border-line-100 p-2">
							<div className="flex items-end gap-2">
								<Select
									label="Filter"
									className="min-w-0 flex-1"
									options={['', ...filters, TYPED_FILTER]}
									value={typing ? TYPED_FILTER : (goal.filter ?? '')}
									format={(value) => (value === TYPED_FILTER ? 'Another name' : value || 'No filter')}
									onChange={(value) => {
										const next = new Set(typed)
										if (value === TYPED_FILTER) next.add(key)
										else next.delete(key)
										setTyped(next)
										if (value !== TYPED_FILTER) changeGoal(index, { filter: value || undefined })
									}}
								/>
								<IconButton icon="close" label={`Remove the goal of ${goal.filter || 'no filter'}`} onClick={() => removeGoal(index)} className="mb-1" />
							</div>
							{typing && <TextInput label="Filter name" placeholder="As the frames record it" value={goal.filter ?? ''} onChange={(event) => changeGoal(index, { filter: event.target.value || undefined })} />}
							<NumberInput label="Hours" suffix="h" min={0} step={0.5} value={goal.hours} classNames={{ input: goal.hours > 0 ? undefined : INVALID_INPUT }} onChange={(hours) => changeGoal(index, { hours })} />
						</div>
					)
				})}
				<p className="m-0 text-xs leading-4 text-ink-300">
					{filters.length > 0 ? 'Filters are named as the frames record them: a slot of the setup’s filter wheel, a filter of this campaign’s frames, or another name.' : 'Filters are named as the frames record them. Connect the setup’s filter wheel to choose among its slots.'}
				</p>
				<FieldHint>{blocked('goals')}</FieldHint>
				<Button variant="secondary" className="self-start" onClick={addGoal}>
					Add Goal
				</Button>
			</CollapsibleSection>

			<CollapsibleSection id="campaigns.editor.review" title="Review" summary={blockers.length === 0 ? 'Ready to save' : `${blockers.length} to fix`}>
				{blockers.length > 0 ? (
					<ul className="m-0 flex list-none flex-col gap-1 p-0">
						{blockers.map((blocker) => (
							<li key={blocker.text} className="text-sm leading-5 text-ink-200">
								{blocker.text}
							</li>
						))}
					</ul>
				) : (
					<p className="m-0 text-sm leading-5 text-ink-200">{id === undefined ? 'Ready to save. Frames of this camera aimed at this field through these optics count from then on, those saved before included.' : 'Ready to save. Frames are counted again against the saved field.'}</p>
				)}
				{error && <Notice error>{formatSentence(error)}</Notice>}
				{conflict && (
					<Notice error>
						<span className="flex flex-col gap-2">
							<span>{conflict.current ? 'Another tab saved this campaign first.' : 'Another tab deleted this campaign.'}</span>
							<Actions>
								{conflict.current && (
									<Button variant="secondary" onClick={() => keepTheirs(conflict.current!)}>
										Keep Theirs
									</Button>
								)}
								<Button disabled={saving} onClick={() => void save(conflict.current?.revision ?? 0)}>
									{conflict.current ? 'Save Mine' : 'Save Again'}
								</Button>
							</Actions>
						</span>
					</Notice>
				)}
				<Actions>
					<Button variant="secondary" onClick={onCancel}>
						Cancel
					</Button>
					<Button type="submit" disabled={saving || blockers.length > 0} title={blockers[0]?.text}>
						Save
					</Button>
				</Actions>
			</CollapsibleSection>
		</form>
	)
}

// Classes of a numeric field whose value is missing or not positive.
const INVALID_INPUT = 'border-danger hover:border-danger'

// Returns the classes of an optics field: marked while its value is absent or not positive.
function opticsMissing(value: number | undefined) {
	return value !== undefined && value > 0 ? undefined : INVALID_INPUT
}

// Sentence under the fields of a section that says what it still lacks; nothing when it lacks nothing.
function FieldHint({ children }: { readonly children: string | undefined }) {
	return children ? <p className="m-0 text-sm leading-5 text-warning">{children}</p> : null
}

// Returns a goal without an empty filter name, which means no filter.
function withFilter(goal: CampaignGoal): CampaignGoal {
	const { filter, ...rest } = goal
	return filter?.trim() ? { ...rest, filter } : rest
}

// Returns the filter names a goal is chosen among, each once without regard to case: the slots of the setup's wheel, the
// filters the campaign's accepted frames recorded, and those the goals already name, in that order.
function filterChoices(slots: readonly string[] | undefined, campaign: CampaignEntry | undefined, goals: readonly CampaignGoal[]) {
	const names = new Map<string, string>()
	const add = (name: string | undefined) => {
		const key = name?.trim().toLowerCase()
		if (key && !names.has(key)) names.set(key, name!.trim())
	}
	for (const name of slots ?? []) add(name)
	for (const total of campaign?.summary.filters ?? []) add(total.filter)
	for (const goal of goals) add(goal.filter)
	return Array.from(names.values())
}
