import type { DeviceSummary } from 'api'
import type { ReactNode } from 'react'
import { openCameraTool } from '../images/opencameratool'
import type { CameraPlateSolvingSettings } from '../profile/schema'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { PanelActions } from '../shell/PanelActions'
import { Notice } from '../ui/Notice'
import { STRATEGY_LABELS } from './platesolving'

// Plate Solving section of the panels of the camera operations that solve frames, as Star Detection is for those that
// detect stars: it says how the operation solves each frame with the camera's plate solving settings, which are edited
// only in the viewer → Plate Solver, so this section has no controls of its own; Open Plate Solving, an action of the panel's
// header, opens that tool on the same camera tab, which commands nothing.

interface CameraPlateSolvingSectionProps {
	// Id of the section, which keeps its open state.
	readonly id: string
	// Camera of the panel; Open Plate Solving is left out without one.
	readonly device?: DeviceSummary
	// Settings described: the camera's, or the ones a running session applied.
	readonly solving: Readonly<CameraPlateSolvingSettings>
	// How the operation solves its frames and uses the solutions, given the highlighted solver name and whether the
	// search is assisted.
	readonly description: (solver: ReactNode, assisted: boolean) => ReactNode
	// Whether the section starts expanded before the operator opens or closes it; true by default.
	readonly defaultOpen?: boolean
}

// Section with the operation's use of the solver, and the action that opens its settings.
export function CameraPlateSolvingSection({ id, device, solving, description, defaultOpen }: CameraPlateSolvingSectionProps) {
	return (
		<CollapsibleSection id={id} title="Plate Solving" summary={STRATEGY_LABELS[solving.strategy]} defaultOpen={defaultOpen}>
			<Notice>{description(<span className="text-accent">Nebulosa</span>, solving.strategy === 'assisted')}</Notice>
			{device && <PanelActions actions={[{ id: 'plateSolving', icon: 'plateSolve', label: 'Open Plate Solving (its settings)', onClick: () => openCameraTool(device.connectionId, device.id, 'plate-solver') }]} />}
		</CollapsibleSection>
	)
}
