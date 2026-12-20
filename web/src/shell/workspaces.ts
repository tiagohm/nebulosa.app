import type { ComponentType } from 'react'
import { EquipmentControlPage } from '../equipment-control/EquipmentControlPage'
import { CaptureWorkspace } from '../images/CaptureWorkspace'
import { SequencerWorkspace } from '../sequencer/SequencerWorkspace'
import { SkyWorkspace } from '../sky/SkyWorkspace'
import { TonightWorkspace } from '../tonight/TonightWorkspace'
import { TabbedWorkspace, ToolsWorkspace } from '../tools/ToolsWorkspace'
import type { IconName } from '../ui/Icon'
import { WORKSPACE_IDS, WORKSPACE_LABELS, type WorkspaceId } from './route'

// Static registry of the destinations of the navigation rail: what the rail lists, in the groups of a night, and what
// the shell renders. A new destination is added to WORKSPACE_IDS and here; individual tools never are.

// Moment of a night a destination serves, the heading of its group in the rail.
export type WorkspaceGroupId = 'plan' | 'prepare' | 'observe' | 'review'

// Groups of the rail, in the order of a night, with their headings.
export const WORKSPACE_GROUPS: readonly { readonly id: WorkspaceGroupId; readonly label: string }[] = [
	{ id: 'plan', label: 'Plan' },
	{ id: 'prepare', label: 'Prepare' },
	{ id: 'observe', label: 'Observe' },
	{ id: 'review', label: 'Review' },
]

// Definition of a destination.
export interface WorkspaceDefinition {
	// Stable identifier, also the first URL path segment.
	readonly id: WorkspaceId
	// Display name in the navigation rail.
	readonly label: string
	// Navigation rail icon.
	readonly icon: IconName
	// Group of the rail it is listed under; absent for one used at any moment, listed after the groups.
	readonly group?: WorkspaceGroupId
	// Component rendering the whole destination, including its WorkspaceLayout.
	readonly component: ComponentType
}

// Icon, group, and component of every destination, by id.
const DEFINITIONS: Readonly<Record<WorkspaceId, Omit<WorkspaceDefinition, 'id' | 'label'>>> = {
	sky: { icon: 'sky', group: 'plan', component: SkyWorkspace },
	planner: { icon: 'compass', group: 'plan', component: TabbedWorkspace },
	sequencer: { icon: 'sequencer', group: 'plan', component: SequencerWorkspace },
	equipment: { icon: 'mount', group: 'prepare', component: EquipmentControlPage },
	tonight: { icon: 'moon', group: 'observe', component: TonightWorkspace },
	capture: { icon: 'camera', group: 'observe', component: CaptureWorkspace },
	darkroom: { icon: 'stack', group: 'review', component: TabbedWorkspace },
	tools: { icon: 'tools', component: ToolsWorkspace },
}

// Destinations in navigation order.
export const WORKSPACES: readonly WorkspaceDefinition[] = WORKSPACE_IDS.map(workspaceDefinition)

// Returns the definition of a destination.
export function workspaceDefinition(id: WorkspaceId): WorkspaceDefinition {
	return { id, label: WORKSPACE_LABELS[id], ...DEFINITIONS[id] }
}
