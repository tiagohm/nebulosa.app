import type { CommandRequest } from './commands'
import type { DomeSlavingGeometry } from './domeslaving.policy'
import type { FocusCompensationEnableRequest } from './focuscompensation'
import type { MeridianFlipExecutorPolicy } from './meridianflipexecutor.policy'
import type { PlanningSite } from './observingplanner.astronomy'
import type { ProfileEquipmentRole, ProfileRoleResolution } from './profilesetup'
import { enabledBlocks, filterKey, type SequencerPlan, type SequencerTarget } from './sequencer.plan'
import { DEFAULT_FRAME_OVERHEAD } from './sequencer.policy'
import type { SequencerNightWindows } from './sequencer.windows'

// Validation of the start of a run (SEQ-07): what refuses it (errors, each with its remedy), what it allows but tells
// (warnings), and the acknowledgement a run without any safety source needs. Pure: the service reads the equipment
// setup, the devices, Safety, and the other runs, and hands this module what it found. A plan names its filters; the start
// request names the hardware relations the tab resolved from the profile, which the server checks against the live
// devices.

// Hardware relations of the equipment setup, resolved by the tab from the profile when it starts a run.
export interface SequencerRelations {
	// Focus offsets of the filters, by filter name; null when unknown.
	readonly focusOffsets?: { readonly offsets: readonly { readonly filter: string; readonly offset: number | null }[] }
	// Name of the opaque filter of the wheel, which no block may take.
	readonly darkFilter?: string
	// Geometry of the dome around the mount, for its slaving.
	readonly domeGeometry?: DomeSlavingGeometry
	// Temperature compensation of the focuser, for its follower and for Auto Focus.
	readonly temperatureCompensation?: Omit<FocusCompensationEnableRequest, 'camera'>
	// Whether the guide camera turns with the rotator (an off-axis guider behind it); absent when the setup did not answer,
	// which is taken as turning.
	readonly guideCameraRotates?: boolean
	// Effective focal length of the guide telescope, in mm, > 0, for the pixel scale of guiding (angular dithers, the
	// arcsecond RMS, and the watchdog's arcsecond criteria); absent when the setup does not know it.
	readonly guideFocalLength?: number
	// Effective focal length of the main telescope, in mm, > 0, recorded with the optics of each light frame of the run;
	// absent when the setup does not know it, and the frames then record no optics.
	readonly mainFocalLength?: number
	// How the mount flips and its limits.
	readonly flip?: Pick<MeridianFlipExecutorPolicy, 'strategy' | 'firmwareLimitSeconds' | 'treatUnknownMountAsGem'>
}

// Acknowledgement a run may need for itself, never remembered: the setup has an enclosure but no safety source, or the
// start opens the observatory with the Sun up.
export type SequencerAcknowledgement = 'noSafetySource' | 'sunUp'

// Body of POST /api/sequencer/runs/validate and, with its token, of POST /api/sequencer/runs.
export interface SequencerStartRequest extends CommandRequest {
	readonly planId: string
	// Revision the tab read; a plan saved since is refused as stale.
	readonly expectedRevision: number
	// Profile whose equipment setup the run uses.
	readonly profileId: string
	// Site the run observes from.
	readonly site: PlanningSite
	readonly relations: SequencerRelations
	readonly acknowledgements?: readonly SequencerAcknowledgement[]
}

// Stable code of an issue of the validation.
export type SequencerIssueCode =
	| 'stale'
	| 'roleMissing'
	| 'filterMissing'
	| 'darkFilter'
	| 'siteMismatch'
	| 'safetyNotArmed'
	| 'noSafetySource'
	| 'observatoryUnsafe'
	| 'roofClosed'
	| 'sunUpOpening'
	| 'flipMonitorDisabled'
	| 'solverUnusable'
	| 'ditherWithoutGuiding'
	| 'ditherWhileGuiding'
	| 'noTemperatureSource'
	| 'nothingToDo'
	| 'planRunning'
	| 'enclosureShared'
	| 'noWindow'
	| 'shortWindow'
	| 'windowTooShortForPlan'
	| 'notReached'
	| 'mountParked'
	| 'filtersWithoutOffsets'
	| 'redundantTemperatureFocus'
	| 'hfdFocusUnmeasured'
	| 'outsideMountLimits'
	| 'roofLeftOpen'
	| 'coverLeftOpen'
	| 'mountLeftUnparked'
	| 'cameraLeftCold'
	| 'flatsFilterMissing'
	| 'noMainFocalLength'

// An error or a warning, meant for people, with what to do about it and what it is about.
export interface SequencerIssue {
	readonly code: SequencerIssueCode
	readonly message: string
	readonly remedy?: string
	readonly targetId?: string
	readonly blockId?: string
	// Instant the problem ends by itself if nothing changes, Unix milliseconds, such as when Safety reads safe again after
	// recovering; absent when it does not end by itself.
	readonly until?: number
}

// Answer of a validation: errors refuse the start, warnings do not, and the acknowledgements the start must carry.
export interface SequencerValidationReport {
	readonly errors: readonly SequencerIssue[]
	readonly warnings: readonly SequencerIssue[]
	readonly acknowledgements: readonly SequencerAcknowledgement[]
}

// What the service found for a start, besides the plan and the request.
export interface SequencerValidationInput {
	readonly plan: SequencerPlan
	// Revision of the plan stored now.
	readonly revision: number
	readonly request: SequencerStartRequest
	// Resolution of every role of the equipment setup.
	readonly roles: Readonly<Record<ProfileEquipmentRole, ProfileRoleResolution>>
	// Slot names of the wheel of the setup; absent without one.
	readonly wheelNames?: readonly string[]
	// Roles the plan needs whose device is on an open connection but not connected to its hardware.
	readonly disconnected: readonly ProfileEquipmentRole[]
	// Mount of the setup: whether it reports the site of the run, whether it is a German equatorial mount (or an unknown one
	// the relations classify as one), whether its Meridian Flip Monitor is enabled, and whether it is parked.
	readonly mount?: { readonly sameSite: boolean; readonly gem: boolean; readonly monitorEnabled: boolean; readonly parked: boolean }
	// Whether the setup has a dome, whether an armed arm of Safety guards it and the mount, and whether any safety source
	// (a safety monitor or a weather station of an arm, or the WEATHER of the setup) exists.
	readonly safety: { readonly dome: boolean; readonly guarded: boolean; readonly sources: boolean }
	// State of Safety over the dome or the mount of the setup when an arm is in any state but safe now: unsafe, about to
	// be, or recovering, with the instant (Unix milliseconds) it reads safe if the conditions hold; absent while every arm
	// over them is safe, or none is.
	readonly unsafe?: { readonly state: 'unsafePending' | 'unsafe' | 'recovering'; readonly safeAt?: number }
	// Whether a roll-off roof covers the mount of the setup and is closed now, so the mount does not unpark under it.
	readonly roofClosed: boolean
	// Now, Unix milliseconds: the start of a run that waits for nothing.
	readonly now: number
	// Whether the plate solver can solve.
	readonly solverUsable: boolean
	// Whether a thermometer is there for the temperature criterion of Auto Focus: of the compensation, else of the focuser.
	readonly temperatureSource: boolean
	// Windows of the targets tonight.
	readonly windows: SequencerNightWindows
	// Frames acquired per block id.
	readonly acquired: Readonly<Record<string, number>>
	// Targets that stay outside the limits of the mount for their whole window, by id.
	readonly outsideLimits: ReadonlySet<string>
	// Concurrency with the other runs: this plan runs already; a roof this run would control, or under which its mount is,
	// is controlled by, or covers the mount of, another run.
	readonly planRunning: boolean
	readonly enclosureShared: boolean
}

// Text of a role, completing sentences.
export const ROLE_TEXT: Readonly<Record<ProfileEquipmentRole, string>> = {
	MAIN_CAMERA: 'Main Camera',
	GUIDE_CAMERA: 'Guide Camera',
	MOUNT: 'Mount',
	FOCUSER: 'Focuser',
	FILTER_WHEEL: 'Filter Wheel',
	ROTATOR: 'Rotator',
	GUIDE_OUTPUT: 'Guide Output',
	DOME: 'Dome',
	COVER: 'Cover',
	FLAT_PANEL: 'Flat Panel',
	WEATHER: 'Weather',
}

// Whether a plan runs Auto Focus at all.
export function usesAutoFocus(plan: SequencerPlan) {
	const { afterFrames, afterMinutes, afterTemperatureDelta, afterFlip, firstUseOfEachFilter } = plan.triggers.autoFocus
	return activeTargets(plan).some((target) => target.onArrival.autoFocus) || afterFrames !== undefined || afterMinutes !== undefined || afterTemperatureDelta !== undefined || afterFlip || firstUseOfEachFilter || (plan.triggers.meridianFlip && plan.settings.flip.autofocusAfterFlip)
}

// Whether a plan guides at all: a target starts guiding, or the dithers go through guiding.
export function usesGuiding(plan: SequencerPlan) {
	return activeTargets(plan).some((target) => target.onArrival.startGuiding) || (plan.triggers.dither && plan.settings.dither.method === 'guided')
}

// Whether the dithers of a plan move the mount by guide pulses, which go through the Guide Output.
export function usesPulseDithers(plan: SequencerPlan) {
	return plan.triggers.dither && plan.settings.dither.method === 'mount' && plan.settings.dither.movement === 'pulse'
}

// Whether a plan plate solves: a target is centered, or a flip recenters.
export function usesPlateSolving(plan: SequencerPlan) {
	return activeTargets(plan).some((target) => target.onArrival.center) || (plan.triggers.meridianFlip && plan.settings.flip.recenterAfterFlip)
}

// Enabled targets with an enabled block.
function activeTargets(plan: SequencerPlan) {
	return plan.targets.filter((target) => target.enabled && target.blocks.some((block) => block.enabled))
}

// Roles a plan needs resolved.
export function requiredRoles(plan: SequencerPlan): ProfileEquipmentRole[] {
	const roles: ProfileEquipmentRole[] = ['MAIN_CAMERA', 'MOUNT']
	const { start, end } = plan
	if (enabledBlocks(plan).some(({ block }) => block.filter !== undefined)) roles.push('FILTER_WHEEL')
	if (usesAutoFocus(plan) || start.temperatureCompensation) roles.push('FOCUSER')
	if (usesGuiding(plan)) roles.push('GUIDE_CAMERA', 'GUIDE_OUTPUT')
	else if (usesPulseDithers(plan)) roles.push('GUIDE_OUTPUT')
	if (activeTargets(plan).some((target) => target.orientation !== undefined)) roles.push('ROTATOR')
	if (start.openDome || end.closeDome || start.domeSlaving) roles.push('DOME')
	if (start.openCover || end.closeCover) roles.push('COVER')
	if (end.matchedFlats) roles.push('FLAT_PANEL')
	return roles
}

// Words of why a role did not resolve, completing "The <role> of the setup …".
const ROLE_STATUS_TEXT: Readonly<Record<Extract<ProfileRoleResolution, { status: string }>['status'], string>> = {
	notSelected: 'is not assigned',
	connectionClosed: 'is on a connection that is closed',
	conflict: 'is reached by two connections',
	unavailable: 'is not connected',
}

// Remedy of a role that did not resolve.
function roleRemedy(role: ProfileEquipmentRole, resolution: Extract<ProfileRoleResolution, { status: string }>) {
	switch (resolution.status) {
		case 'notSelected':
			return `Assign the ${ROLE_TEXT[role]} in the Equipment Setup`
		case 'connectionClosed':
			return `Connect the saved connection of the ${ROLE_TEXT[role]}`
		case 'conflict':
			return `Disconnect the second connection that reaches the ${ROLE_TEXT[role]}`
		case 'unavailable':
			return `Connect the ${ROLE_TEXT[role]}`
	}
}

// Validates the start of a run.
export function validateStart(input: SequencerValidationInput): SequencerValidationReport {
	const { plan, request, roles } = input
	const errors: SequencerIssue[] = []
	const warnings: SequencerIssue[] = []
	const acknowledgements: SequencerAcknowledgement[] = []
	const error = (issue: SequencerIssue) => errors.push(issue)
	const warn = (issue: SequencerIssue) => warnings.push(issue)

	if (input.revision !== request.expectedRevision) error({ code: 'stale', message: 'The plan was saved again since it was read', remedy: 'Check again' })
	if (input.planRunning) error({ code: 'planRunning', message: 'The plan is running already' })
	if (input.enclosureShared) error({ code: 'enclosureShared', message: 'Another run uses the roll-off roof over this mount', remedy: 'Run the plans under one roof one after the other' })

	for (const role of requiredRoles(plan)) {
		const resolution = roles[role]
		if ('status' in resolution) error({ code: 'roleMissing', message: `The ${ROLE_TEXT[role]} of the setup ${ROLE_STATUS_TEXT[resolution.status]}`, remedy: roleRemedy(role, resolution) })
		else if (input.disconnected.includes(role)) error({ code: 'roleMissing', message: `The ${ROLE_TEXT[role]} of the setup is not connected`, remedy: `Connect the ${ROLE_TEXT[role]}` })
	}

	// Filters by name, and never the dark filter.
	const names = new Set(input.wheelNames?.map(filterKey))
	const dark = request.relations.darkFilter === undefined ? undefined : filterKey(request.relations.darkFilter)

	for (const { target, block } of enabledBlocks(plan)) {
		if (block.filter === undefined) continue
		if (input.wheelNames && !names.has(filterKey(block.filter))) error({ code: 'filterMissing', message: `${block.filter} of ${target.name} is not on the filter wheel`, remedy: 'Name the slot of the wheel as the block names it', targetId: target.id, blockId: block.id })
		else if (dark !== undefined && filterKey(block.filter) === dark) error({ code: 'darkFilter', message: `${block.filter} of ${target.name} is the dark filter of the setup`, targetId: target.id, blockId: block.id })
	}

	if (input.mount && !input.mount.sameSite) error({ code: 'siteMismatch', message: 'The mount reports another site than the one of the run', remedy: 'Send Active Site to Mount' })
	if (input.mount?.parked && !plan.start.unpark) error({ code: 'mountParked', message: 'The mount is parked and the start of the plan does not unpark it', remedy: 'Unpark the mount in the Start of the plan' })

	const { safety } = input
	if (safety.dome && safety.sources && !safety.guarded) error({ code: 'safetyNotArmed', message: 'Safety does not guard the dome and the mount of the setup', remedy: 'Arm Safety' })

	if (safety.dome && !safety.sources) {
		acknowledgements.push('noSafetySource')
		if (!request.acknowledgements?.includes('noSafetySource')) error({ code: 'noSafetySource', message: 'The setup has an enclosure but no safety monitor or weather station', remedy: 'Acknowledge running without a safety source' })
	}

	if (input.roofClosed && input.mount?.parked && plan.start.unpark && !plan.start.openDome) error({ code: 'roofClosed', message: 'The mount unparks only under an open roll-off roof, which the start of the plan does not open', remedy: 'Open the dome or roof in the Start of the plan' })

	// Opening the observatory with the Sun up: the start opens it once its wait is over, or at once without a wait.
	const opens = plan.start.openDome || plan.start.openCover
	const at = input.windows.startAt ?? input.now

	// Safety not safe now refuses a start that opens the observatory before it reads safe, and only warns of one that opens
	// later or not at all: the run stops through Safety if it never does. An unsafe observatory has no time it reads safe.
	if (input.unsafe) {
		const { state, safeAt } = input.unsafe
		const until = safeAt !== undefined ? { until: safeAt } : {}
		const message = state === 'recovering' ? 'Safety is recovering: the observatory has not read safe for long enough yet' : 'Safety reads the observatory unsafe'
		if (opens && (safeAt === undefined || at < safeAt)) error({ code: 'observatoryUnsafe', message: `${message}, and the start opens it${safeAt === undefined ? '' : ' before then'}`, remedy: 'Start once Safety reads it safe, or wait later in the Start of the plan', ...until })
		else warn({ code: 'observatoryUnsafe', message: `${message}; the start opens the observatory only later, and the run stops if Safety still does not read it safe`, ...until })
	}
	const sunUp = (input.windows.sunset !== undefined && at < input.windows.sunset) || (input.windows.sunrise !== undefined && at >= input.windows.sunrise)

	if (opens && sunUp) {
		acknowledgements.push('sunUp')
		if (!request.acknowledgements?.includes('sunUp')) error({ code: 'sunUpOpening', message: 'The start opens the observatory with the Sun up', remedy: 'Wait for the Sun below a limit in the Start of the plan, or acknowledge opening in daylight' })
	}

	if (plan.triggers.meridianFlip && input.mount?.gem && !input.mount.monitorEnabled) error({ code: 'flipMonitorDisabled', message: 'The Meridian Flip Monitor of the mount is not enabled', remedy: 'Enable the Meridian Flip Monitor in the Meridian Flip tool' })
	if (usesPlateSolving(plan) && !input.solverUsable) error({ code: 'solverUnusable', message: 'The plate solver has no index to solve with', remedy: 'Download the quad indexes in Settings → External Tools' })

	const guiding = activeTargets(plan).some((target) => target.onArrival.startGuiding)
	if (plan.triggers.dither && plan.settings.dither.method === 'guided' && !guiding) error({ code: 'ditherWithoutGuiding', message: 'The dithers go through guiding, which no target starts', remedy: 'Start guiding on arrival, or dither with the mount' })
	if (plan.triggers.dither && plan.settings.dither.method === 'mount' && guiding) error({ code: 'ditherWhileGuiding', message: 'The dithers move the mount while guiding corrects it', remedy: 'Dither through guiding' })

	if (plan.triggers.autoFocus.afterTemperatureDelta !== undefined && !input.temperatureSource) error({ code: 'noTemperatureSource', message: 'No thermometer measures the temperature the focus drifts with', remedy: 'Choose a temperature source in the temperature compensation of the setup' })

	const active = activeTargets(plan).filter((target) => target.blocks.some((block) => block.enabled && (input.acquired[block.id] ?? 0) < block.count))
	if (active.length === 0) error({ code: 'nothingToDo', message: 'No enabled target has a block left to take', remedy: 'Enable a target, or reset its progress' })

	// Warnings.
	// What the start opens or changes that the end leaves so at dawn, unless Safety shuts it down.
	const { start, end } = plan
	if (start.openDome && !end.closeDome) warn({ code: 'roofLeftOpen', message: 'The start opens the dome or roof and the end does not close it', remedy: 'Close the dome or roof in the End of the plan' })
	if (start.openCover && !end.closeCover) warn({ code: 'coverLeftOpen', message: 'The start opens the cover and the end does not close it', remedy: 'Close the cover in the End of the plan' })
	if (start.unpark && !end.park) warn({ code: 'mountLeftUnparked', message: 'The start unparks the mount and the end does not park it', remedy: 'Park the mount in the End of the plan' })
	if (start.cool && !end.warm) warn({ code: 'cameraLeftCold', message: 'The start cools the camera and the end does not warm it', remedy: 'Warm the camera in the End of the plan' })

	// Matched flats take the settings the flats name for the filter of each light, else those of the first one named.
	if (end.matchedFlats && plan.settings.flats.filters.length > 0) {
		const named = new Set(plan.settings.flats.filters.map((entry) => filterKey(entry.filter)))
		const missing = [...new Set(enabledBlocks(plan).flatMap(({ block }) => (block.filter !== undefined && !named.has(filterKey(block.filter)) ? [block.filter] : [])))]
		if (missing.length > 0)
			warn({ code: 'flatsFilterMissing', message: `The flat settings name no ${missing.join(', ')}: their flats take the settings of ${plan.settings.flats.filters[0].filter}`, remedy: 'Copy the settings from the profile once the wheel is connected, or set the flats of these filters in the profile' })
	}

	const nights = new Map(input.windows.targets.map((night) => [night.targetId, night]))

	for (const target of active) {
		const night = nights.get(target.id)
		const window = night?.window
		const shortest = Math.min(...target.blocks.filter((block) => block.enabled).map((block) => block.exposure))

		if (!window && night && night.intervals.length === 0 && night.moon.length > 0) warn({ code: 'noWindow', message: `${target.name} has no window tonight: the Moon is too close all night`, remedy: 'Lower its Moon limit, or image it another night', targetId: target.id })
		else if (!window) warn({ code: 'noWindow', message: `${target.name} has no window tonight`, targetId: target.id })
		else if ((window.end - window.start) / 1000 < shortest + DEFAULT_FRAME_OVERHEAD) warn({ code: 'shortWindow', message: `The window of ${target.name} is shorter than one frame`, targetId: target.id })
		else if (night && night.needed > 0 && !night.scheduled) warn({ code: 'notReached', message: `${target.name} is not reached: the targets before it fill its window`, remedy: 'Move it earlier, or shorten the targets before it', targetId: target.id })
		else if (night && night.needed > (window.end - window.start) / 1000) warn({ code: 'windowTooShortForPlan', message: `${target.name} needs more time than its window has; the run leaves it when the window closes`, targetId: target.id })

		if (input.outsideLimits.has(target.id)) warn({ code: 'outsideMountLimits', message: `${target.name} stays outside the limits of the mount during its window`, targetId: target.id })

		const filters = new Set(target.blocks.filter((block) => block.enabled && block.filter !== undefined).map((block) => filterKey(block.filter!)))
		if (target.ordering !== 'sequential' && filters.size > 1 && !request.relations.focusOffsets) warn({ code: 'filtersWithoutOffsets', message: `${target.name} changes filters without focus offsets`, remedy: 'Calibrate the focus offsets of the filters', targetId: target.id })
	}

	if (plan.triggers.autoFocus.afterTemperatureDelta !== undefined && plan.start.temperatureCompensation) warn({ code: 'redundantTemperatureFocus', message: 'Auto Focus after a temperature change and the temperature compensation both follow the temperature' })
	if (plan.triggers.autoFocus.afterHfdIncrease !== undefined && !plan.settings.capture.measure) warn({ code: 'hfdFocusUnmeasured', message: 'Auto Focus on a rise of the HFD never runs: the light frames are not measured', remedy: 'Measure the frames in the capture settings of the plan' })
	if (request.relations.mainFocalLength === undefined) warn({ code: 'noMainFocalLength', message: 'The main telescope of the setup has no focal length, so the frames of the run record no image scale', remedy: 'Enter the focal length of the main telescope in the Equipment Setup' })

	return { errors, warnings, acknowledgements }
}
