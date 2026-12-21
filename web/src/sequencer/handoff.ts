import { proxy } from 'valtio'
import { navigate, type RouteState, routeState } from '../shell/route'

// Handoff of a target to the plan the Sequencer shows, from another tool such as the Observing Planner or Framing: the
// target's name and J2000 position, with the Moon limit of the tool it comes from when it has one, applied once by the plan editor (a sequence number tells two handoffs apart), which
// appends it to the plan open and not running, or asks to open one first and keeps it until then. The target is added as
// a typed one would be, through the editor, and the plan is validated as for any target.

// Where a target was handed from.
export type SequencerTargetSource = 'observing-planner' | 'framing'

// Target handed to the Sequencer.
export interface SequencerTargetIntent {
	// Number of the handoff, which the editor applies once.
	readonly seq: number
	readonly name: string
	// ICRS (J2000) position, in radians.
	readonly rightAscension: number
	readonly declination: number
	// Position angle of the image top, radians, north through east; absent for none.
	readonly positionAngle?: number
	// Minimum separation from the Moon of its window, radians, such as the Observing Planner's for its mode; absent for none.
	readonly minimumMoonSeparation?: number
	readonly source: SequencerTargetSource
}

// Handoff of the tab.
export interface SequencerHandoff {
	intent?: SequencerTargetIntent
}

// Handoff of the tab.
export const sequencerHandoff = proxy<SequencerHandoff>({})

// Hands a target to the Sequencer and shows its workspace.
export function sendToSequencer(target: Omit<SequencerTargetIntent, 'seq'>, state: SequencerHandoff = sequencerHandoff, route: RouteState = routeState, history: Pick<History, 'pushState'> = window.history) {
	state.intent = { ...target, seq: (state.intent?.seq ?? 0) + 1 }
	navigate(route, { workspace: 'sequencer' }, history)
}

// Takes the target handed to the Sequencer, if any, so it is applied once.
export function takeSequencerIntent(state: SequencerHandoff = sequencerHandoff): SequencerTargetIntent | undefined {
	const intent = state.intent
	state.intent = undefined
	return intent && { ...intent }
}

// What the Sequencer shows when a handed target could be applied: the plan of the route, the draft edited and the saved
// plan it was taken from (each absent while not loaded), and whether the plan of the route runs.
export interface SequencerHandoffView {
	readonly planId?: string
	readonly draftId?: string
	readonly baseId?: string
	readonly running: boolean
}

// Returns whether a handed target can be appended now: a plan is shown and not running, and its draft is the one edited,
// never the draft of the plan shown before while the new one is still being taken.
export function takesHandedTarget({ planId, draftId, baseId, running }: SequencerHandoffView) {
	return planId !== undefined && !running && draftId === planId && baseId === planId
}

// Largest separation between a handed target and a target of the plan at which it is pointed out as a duplicate, in
// radians: 1′.
export const DUPLICATE_SEPARATION = Math.PI / (180 * 60)
