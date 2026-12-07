import { useSnapshot } from 'valtio'
import { Checkbox } from '../ui/Checkbox'
import { Notice } from '../ui/Notice'
import { SectionHeading } from '../ui/SectionHeading'
import { Select } from '../ui/Select'
import type { Draft, EnclosureKind } from './draft'
import { inventoryOrder, inventoryState } from './inventory'

// Enclosure of a dome in the editor of its equipment in the Inventory: a dome, or a roll-off roof with the mounts that stand
// under it. The server holds a declared roof to them always, whether Safety is armed or not: the roof moves only over
// those mounts parked, and they unpark only under it open. Nothing here commands the dome.

// Text of each enclosure.
const ENCLOSURES: Readonly<Record<EnclosureKind, string>> = { dome: 'Dome', rollOffRoof: 'Roll-off roof' }

export interface EnclosureFieldsProps {
	// Draft edited.
	readonly draft: Draft
	// Changes fields of the draft.
	readonly onEdit: (patch: Partial<Draft>) => void
}

// Enclosure of a dome: its kind and, for a roll-off roof, a checkbox per mount of the inventory saying it stands under it;
// an archived mount is offered only while it is checked.
export function EnclosureFields({ draft, onEdit }: EnclosureFieldsProps) {
	const { equipment } = useSnapshot(inventoryState)
	const mounts = inventoryOrder(equipment.filter((entry) => entry.kind === 'mount' && (!entry.archived || draft.roofMounts.includes(entry.id))))
	const roof = draft.enclosure === 'rollOffRoof'

	// Puts a mount under the roof, or takes it out.
	function cover(id: string, under: boolean) {
		onEdit({ roofMounts: under ? [...draft.roofMounts, id] : draft.roofMounts.filter((mount) => mount !== id) })
	}

	return (
		<section className="flex flex-col gap-2">
			<SectionHeading>Enclosure</SectionHeading>
			<Select label="Type" options={['dome', 'rollOffRoof'] as const} value={draft.enclosure} format={(kind) => ENCLOSURES[kind]} onChange={(enclosure) => onEdit({ enclosure })} />
			{roof && mounts.map((mount) => <Checkbox key={mount.id} label={`${mount.name} is under the roof`} checked={draft.roofMounts.includes(mount.id)} onChange={(under) => cover(mount.id, under)} />)}
			{roof && mounts.length === 0 && <Notice>No mount is in the inventory to stand under the roof.</Notice>}
			{roof && <Notice>The roof opens and closes only while every mount under it that is connected reports parked, and those mounts unpark only under it open, always, whether Safety is armed or not. A driver's own panel or another client of the INDI server is not held to it.</Notice>}
		</section>
	)
}
