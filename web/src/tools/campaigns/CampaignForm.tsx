import type { CampaignDocument, CampaignEntry, CampaignGoal } from 'api'
import { nanoid } from 'nanoid'
import { deg, toDeg } from 'nebulosa/src/math/units/angle'
import { useState } from 'react'
import { useSnapshot } from 'valtio'
import { campaignBlocker, campaignOpticsOf, campaignsState, overlappingCampaigns, saveCampaign } from '../../campaigns/campaigns'
import { cameraEquipment, inventoryState } from '../../equipment/inventory'
import { formatList, formatSentence } from '../../format'
import { useResolvedFramings } from '../../framing/resolve'
import { AngleField } from '../../platesolving/PlateSolveControls'
import { Actions } from '../../ui/Actions'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Checkbox'
import { IconButton } from '../../ui/IconButton'
import { Notice } from '../../ui/Notice'
import { NumberInput } from '../../ui/NumberInput'
import { SectionHeading } from '../../ui/SectionHeading'
import { Select } from '../../ui/Select'
import { TextInput } from '../../ui/TextInput'
import { CenterSearch } from '../framing/CenterSearch'

// Editor of a campaign in the contextual panel of the Campaigns tool: its name, center (typed, or filled by the catalog
// search), optional orientation, camera, optics (typed, or copied by value from a framing, the Main Camera's of the
// Equipment Setup by default), goals per filter, and notes. Nothing is written until Save, from the revision the editor
// opened; a campaign another tab saved first is pointed out with its two ways out (keep theirs, or save this one over it).
// Another campaign of the same camera centered within the tolerance of this one is pointed out, never refused.

// Props of the editor.
export interface CampaignFormProps {
	// Id of the campaign edited; absent for a new one.
	readonly id?: string
	// Document the editor opens with.
	readonly initial: CampaignDocument
	// Revision it was read at; 0 for a new campaign.
	readonly revision: number
	// Called with the id of the campaign once saved.
	readonly onSaved: (id: string) => void
	// Called when the operator leaves the editor without saving.
	readonly onCancel: () => void
}

// Editor of a campaign.
export function CampaignForm({ id, initial, revision: initialRevision, onSaved, onCancel }: CampaignFormProps) {
	const [document, setDocument] = useState(initial)
	// Keys of the goal rows, in the order of the goals, so a row keeps its fields while another is removed.
	const [goalKeys, setGoalKeys] = useState(() => initial.goals.map(() => nanoid()))
	const [revision, setRevision] = useState(initialRevision)
	const [saving, setSaving] = useState(false)
	const [error, setError] = useState<string>()
	const [conflict, setConflict] = useState<{ readonly current: CampaignEntry | null }>()
	const { equipment } = useSnapshot(inventoryState)
	const { campaigns } = useSnapshot(campaignsState)
	const framings = useResolvedFramings()
	const cameras = cameraEquipment(equipment).filter((camera) => !camera.archived || camera.id === document.cameraId)
	const sources = framings.filter((framing) => campaignOpticsOf(framing) !== undefined)
	const blocker = campaignBlocker(document)
	const overlaps = overlappingCampaigns(document, id, Object.values(campaigns))

	// Changes the document edited.
	function change(patch: Partial<CampaignDocument>) {
		setDocument((current) => ({ ...current, ...patch }))
	}

	// Changes one goal.
	function changeGoal(index: number, patch: Partial<CampaignGoal>) {
		change({ goals: document.goals.map((goal, i) => (i === index ? { ...goal, ...patch } : goal)) })
	}

	// Writes the campaign from the revision it was edited from, or over the one another tab saved when asked.
	async function save(over?: number) {
		setSaving(true)
		setError(undefined)

		try {
			const outcome = await saveCampaign(campaignsState, document, over ?? revision, id)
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
		const { id: _id, revision: theirs, createdAt: _created, updatedAt: _updated, summary: _summary, stackingProjectId: _project, ...rest } = current
		setDocument(rest)
		setGoalKeys(rest.goals.map(() => nanoid()))
		setRevision(theirs)
		setConflict(undefined)
	}

	return (
		<div className="flex flex-col gap-4">
			<TextInput label="Name" value={document.name} onChange={(event) => change({ name: event.target.value })} />

			<section className="flex flex-col gap-2">
				<SectionHeading as="h3">Center</SectionHeading>
				<CenterSearch label="Find object" onPick={(center, name) => change({ rightAscension: center.rightAscension, declination: center.declination, ...(!document.name.trim() || /^Campaign \d+$/.test(document.name) ? { name } : {}) })} />
				<div className="grid grid-cols-2 gap-2">
					<AngleField label="RA (J2000)" hour placeholder="Such as 05h 35m 17s" value={document.rightAscension} onChange={(value) => value !== undefined && change({ rightAscension: value })} />
					<AngleField label="Dec (J2000)" placeholder="Such as -05° 23′" value={document.declination} onChange={(value) => value !== undefined && change({ declination: value })} />
				</div>
				<Checkbox label="Fixed orientation" checked={document.orientation !== undefined} onChange={(checked) => change({ orientation: checked ? { positionAngle: 0, flipEquivalent: false } : undefined })} />
				{document.orientation && (
					<div className="flex flex-col gap-2">
						<NumberInput label="Position angle" suffix="°" min={0} max={359.9} step={0.1} value={Number(toDeg(document.orientation.positionAngle).toFixed(1))} onChange={(value) => change({ orientation: { ...document.orientation!, positionAngle: deg(value) } })} />
						<Checkbox label="Same field at θ + 180°" checked={document.orientation.flipEquivalent} onChange={(flipEquivalent) => change({ orientation: { ...document.orientation!, flipEquivalent } })} />
					</div>
				)}
			</section>

			<section className="flex flex-col gap-2">
				<SectionHeading as="h3">Camera and Optics</SectionHeading>
				<Select label="Camera" options={['', ...cameras.map((camera) => camera.id)]} value={document.cameraId ?? ''} format={(value) => (value ? (cameras.find((camera) => camera.id === value)?.name ?? 'Deleted camera') : 'None')} onChange={(value) => change({ cameraId: value || undefined })} />
				{sources.length > 0 && (
					<Select
						label="Copy optics from"
						options={['', ...sources.map((framing) => framing.id)]}
						value=""
						format={(value) => (value ? (sources.find((framing) => framing.id === value)?.name ?? value) : 'Choose a framing')}
						onChange={(value) => {
							const framing = sources.find((item) => item.id === value)
							const optics = framing && campaignOpticsOf(framing)
							if (optics) change({ optics })
						}}
					/>
				)}
				<div className="flex flex-col gap-2">
					<NumberInput label="Focal length" suffix="mm" min={0} step={1} value={document.optics.focalLength} onChange={(focalLength) => change({ optics: { ...document.optics, focalLength } })} />
					<NumberInput label="Pixel size" suffix="µm" min={0} step={0.01} value={document.optics.pixelSize.x} onChange={(size) => change({ optics: { ...document.optics, pixelSize: { x: size, y: size } } })} />
					<NumberInput label="Width" suffix="px" min={0} step={1} value={document.optics.width} onChange={(width) => change({ optics: { ...document.optics, width } })} />
					<NumberInput label="Height" suffix="px" min={0} step={1} value={document.optics.height} onChange={(height) => change({ optics: { ...document.optics, height } })} />
				</div>
			</section>

			<section className="flex flex-col gap-2">
				<SectionHeading as="h3">Goals</SectionHeading>
				{document.goals.map((goal, index) => (
					<div key={goalKeys[index]} className="flex flex-col gap-2 rounded-sm border border-line-100 p-2">
						<TextInput label="Filter" value={goal.filter ?? ''} onChange={(event) => changeGoal(index, { filter: event.target.value || undefined })} />
						<div className="flex items-end gap-2">
							<NumberInput label="Hours" className="min-w-0 flex-1" min={0} step={0.5} value={goal.hours} onChange={(hours) => changeGoal(index, { hours })} />
							<IconButton
								icon="close"
								label={`Remove the goal of ${goal.filter || 'no filter'}`}
								onClick={() => {
									change({ goals: document.goals.filter((_, i) => i !== index) })
									setGoalKeys(goalKeys.filter((_, i) => i !== index))
								}}
								className="mb-1"
							/>
						</div>
					</div>
				))}
				<Button
					variant="secondary"
					className="self-start"
					onClick={() => {
						change({ goals: [...document.goals, { hours: 1 }] })
						setGoalKeys([...goalKeys, nanoid()])
					}}
				>
					Add Goal
				</Button>
			</section>

			<TextInput label="Notes" value={document.notes ?? ''} onChange={(event) => change({ notes: event.target.value || undefined })} />

			{overlaps.length > 0 && <Notice>{`${formatList(overlaps.map((campaign) => campaign.name))} ${overlaps.length === 1 ? 'is' : 'are'} centered on the same field of this camera and may count the same frames.`}</Notice>}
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
			{blocker && <p className="m-0 text-xs leading-5 text-ink-300">{blocker}</p>}
			<Actions>
				<Button variant="secondary" onClick={onCancel}>
					Cancel
				</Button>
				<Button disabled={saving || blocker !== undefined} title={blocker} onClick={() => void save()}>
					Save
				</Button>
			</Actions>
		</div>
	)
}
