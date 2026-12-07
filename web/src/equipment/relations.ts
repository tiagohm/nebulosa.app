import { activeSetup, guideCameraRotates } from '../profile/profile'
import type { Profile } from '../profile/schema'
import { type EquipmentRole, roleDefinition } from './roles'

// Relations of the Equipment Setup: the settings that tie two parts of the setup together, such as the telescope a camera
// looks through or the rotator a guide camera turns with, each read as its two ends joined by a verb. The RELATIONS table
// is the single place to add one; the Relations tab of the Equipment Setup lists them in its order, and counts the
// questions still open on the tab.

// One end of a relation: a role of the setup, the main or guide telescope optics no device reports, or a thermometer any
// device of the equipment may hold.
export type RelationEnd = EquipmentRole | 'MAIN_TELESCOPE' | 'GUIDE_TELESCOPE' | 'THERMOMETER'

// Identifier of a relation.
export type RelationId = 'mainOptics' | 'guideOptics' | 'offAxisGuider' | 'focusOffsets' | 'darkFilter' | 'domeGeometry' | 'temperatureCompensation'

// Definition of a relation.
export interface RelationDefinition {
	// Relation identifier.
	readonly id: RelationId
	// Display name.
	readonly title: string
	// End the relation is said of, such as the camera that looks through a telescope.
	readonly from: RelationEnd
	// How the first end relates to the second, in lowercase words, such as "looks through".
	readonly verb: string
	// End the first one relates to.
	readonly to: RelationEnd
}

// Relations in display order.
export const RELATIONS: readonly RelationDefinition[] = [
	{ id: 'mainOptics', title: 'Main optics', from: 'MAIN_CAMERA', verb: 'looks through', to: 'MAIN_TELESCOPE' },
	{ id: 'guideOptics', title: 'Guide optics', from: 'GUIDE_CAMERA', verb: 'looks through', to: 'GUIDE_TELESCOPE' },
	{ id: 'offAxisGuider', title: 'Off-axis guider', from: 'GUIDE_CAMERA', verb: 'turns with', to: 'ROTATOR' },
	{ id: 'focusOffsets', title: 'Focus offsets', from: 'FILTER_WHEEL', verb: 'shifts the focus of', to: 'FOCUSER' },
	{ id: 'darkFilter', title: 'Dark filter', from: 'FILTER_WHEEL', verb: 'darkens', to: 'MAIN_CAMERA' },
	{ id: 'domeGeometry', title: 'Dome geometry', from: 'DOME', verb: 'turns around', to: 'MOUNT' },
	{ id: 'temperatureCompensation', title: 'Temperature compensation', from: 'FOCUSER', verb: 'follows', to: 'THERMOMETER' },
]

// Display name of each end that is not a role.
const OTHER_END_LABELS: Readonly<Record<Exclude<RelationEnd, EquipmentRole>, string>> = { MAIN_TELESCOPE: 'Main Telescope', GUIDE_TELESCOPE: 'Guide Telescope', THERMOMETER: 'Thermometer' }

// Whether an end of a relation is a role of the setup rather than optics or a thermometer.
export function isRoleEnd(end: RelationEnd): end is EquipmentRole {
	return !(end in OTHER_END_LABELS)
}

// Returns the display name of an end of a relation.
export function relationEndLabel(end: RelationEnd): string {
	return isRoleEnd(end) ? roleDefinition(end).label : OTHER_END_LABELS[end]
}

// Returns the relations of the active setup of a profile that wait for an answer the operator alone can give, in display
// order: today the off-axis guider, while the setup has a Guide Camera and a Rotator and no answer whether the guide camera
// turns with that rotator.
export function unansweredRelations(profile: Pick<Profile, 'connectionId' | 'equipment' | 'settings'>): RelationId[] {
	const setup = activeSetup(profile)
	const unanswered: RelationId[] = []
	if (setup.GUIDE_CAMERA && setup.ROTATOR && guideCameraRotates(profile) === undefined) unanswered.push('offAxisGuider')
	return unanswered
}
