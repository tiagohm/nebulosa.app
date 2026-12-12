import type { ComponentType } from 'react'
import { ImagesWorkspace } from '../images/ImagesWorkspace'
import { SequencerWorkspace } from '../sequencer/SequencerWorkspace'
import { SkyWorkspace } from '../sky/SkyWorkspace'
import { ToolsWorkspace } from '../tools/ToolsWorkspace'
import type { IconName } from '../ui/Icon'
import { WORKSPACE_IDS, type WorkspaceId } from './route'

// Static registry of the main workspaces: what the navigation rail lists and the shell renders. A new
// workspace is added to WORKSPACE_IDS and here; individual tools never are.

// Definition of a main workspace.
export interface WorkspaceDefinition {
	// Stable identifier, also the first URL path segment.
	readonly id: WorkspaceId
	// Display name in the navigation rail.
	readonly label: string
	// Navigation rail icon.
	readonly icon: IconName
	// Component rendering the whole workspace, including its WorkspaceLayout.
	readonly component: ComponentType
}

// Definition of every workspace, by id.
const DEFINITIONS: Readonly<Record<WorkspaceId, WorkspaceDefinition>> = {
	images: { id: 'images', label: 'Images', icon: 'images', component: ImagesWorkspace },
	sky: { id: 'sky', label: 'Sky', icon: 'sky', component: SkyWorkspace },
	// Named by what it holds, since the rail has no room for its full name, which its header shows.
	sequencer: { id: 'sequencer', label: 'Plans', icon: 'sequencer', component: SequencerWorkspace },
	tools: { id: 'tools', label: 'Tools', icon: 'tools', component: ToolsWorkspace },
}

// Workspaces in navigation order.
export const WORKSPACES: readonly WorkspaceDefinition[] = WORKSPACE_IDS.map((id) => DEFINITIONS[id])

// Returns the definition of a workspace.
export function workspaceDefinition(id: WorkspaceId): WorkspaceDefinition {
	return DEFINITIONS[id]
}
