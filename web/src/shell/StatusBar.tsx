import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { captureRuntime } from '../camera/capture'
import { guidingRuntime } from '../camera/guiding'
import { liveStackingRuntime } from '../camera/livestacking'
import { controlRuntime, watchedDeviceState } from '../equipment-control/control'
import { domeSlavingKey, domeSlavingState } from '../equipment-control/domeslaving'
import { focusCompensationKey, focusCompensationState } from '../equipment-control/focuscompensation'
import { roleDevice, roleStatus } from '../equipment/equipment'
import { equipmentOf, inventoryState, siteSyncText } from '../equipment/inventory'
import { roleBadge, roleDefinition, roleIcon } from '../equipment/roles'
import { useActiveServerIds, useClosedEquipment, useWatchedDevices } from '../equipment/useEquipment'
import { siteState } from '../location/site'
import { useActiveSite, useDisplayZone } from '../location/useLocation'
import { notificationsState } from '../notifications/notifications'
import { operationsState } from '../operations'
import { activeProfile, activeSetup, astronomicalClockPreferences, profileState, statusChipPreferences } from '../profile/profile'
import { activeRuns, sequencerState } from '../sequencer/sequencer'
import { skyState } from '../sky/sky'
import { meridianFlipState, monitorKey } from '../tools/meridianflip/meridianflip'
import { capturePausedBy, latestExecution, MERIDIAN_FLIP_STEP_LABELS, meridianFlipExecutorState } from '../tools/meridianflip/meridianflipexecutor'
import { mountListeners, mountRemoteControlState } from '../tools/mountremotecontrol/listeners'
import { safetyAnchor, safetyState, setupSafetyArm, unsafeSafetySources } from '../tools/safety/safety'
import { spiceKernelsState } from '../tools/spicekernels/spicekernels'
import type { IconName } from '../ui/Icon'
import { astronomicalClockRuntime, CLOCK_ZONE_ID, effectiveReadings, watchAstronomicalClock } from './statusbar/astronomicalclock'
import { AstronomicalClockChip, ClockZoneChip } from './statusbar/AstronomicalClockChip'
import {
	activeCapture,
	activeGuiding,
	type BarOperation,
	barOperations,
	CHIP_ROLES,
	CHIP_WORDS,
	type ChipRole,
	type ChipValue,
	chipShown,
	deviceChip,
	fitClocks,
	fitItems,
	fitOperations,
	groupLeaders,
	MOUNT_MOTION_ID,
	mountAbortTarget,
	mountChip,
	mountMotionRunning,
	mountMoving,
	type ScopedDevice,
	scopedRunningOperations,
	SKY_SELECTION_ID,
} from './statusbar/selectors'
import { SkySelectionItem } from './statusbar/SkySelectionItem'
import { StatusDetails } from './statusbar/StatusDetailsPanel'
import { EphemerisOfflineItem, LiveStackingItem, MeridianFlipItem, MountRemoteItem, OperationItem, RunPillItem, SafetyItem, ServerLinkItem, StatusChip, useOperationAbortable } from './statusbar/StatusItems'
import { useEquipmentAlerts } from './statusbar/useEquipmentAlerts'
import { NARROW_SCREEN, ROOMY_SCREEN, useMediaQuery } from './useMediaQuery'

// Compact bar at the bottom of the window, visible from every workspace, showing everything the active profile has in
// as little room as it can: the tab's link to the application server, the pill of the Sequencer runs while any goes on, a
// chip per device of the Equipment Setup's roles, the safety monitor and the weather station included, in the groups of
// the setup (imaging, mount and guiding, observatory) parted by a hairline, each with a short word before its reading
// from 1280 px and its icon alone below, the device operations running on the profile's server
// connection, guiding with its state among them, each with its Abort, Safety while it arms the
// profile's safety monitor, the Meridian Flip Monitor of the profile's mount while it is enabled, the Mount Remote Control listeners of that mount while one runs, the
// Live Stacking sessions of the profile's connection, which hold no device,
// the offline switch of the ephemeris sources while it is on, its device failures, its warnings, such as a mount reporting
// another site than the profile's, and the details button that lists
// all of it. While the profile's server connection is open, every device the Equipment Setup assigns has a chip: a
// connected one with what the profile asks of it, or none while the profile hides it, any other with its status in
// words, or a disconnected one its icon in red, even when hidden, kept in view first, since the setup says it is in use. A narrower bar shows fewer chips, by priority, and fewer operations, and counts the others
// on the details button; the server link, Safety, the monitor, the listeners, the live stacking sessions, the offline switch, the failures, the warnings, and the first
// operation are never left out. Every operation has its own Abort, through the same command as the page that started
// it, and it interrupts that operation alone; a motion of the mount of the profile that no operation holds has one too.
// In the room all of that leaves, the bar shows the real-time clock the profile asks for, which opens the Astronomical
// Time Converter, then the object selected in the Sky, which opens its place and actions; neither ever takes room from
// anything else, and the clock is never the Sky simulation clock. On a phone held upright
// the bar is a strip over the bottom navigation: the server link, the run pill or else the first operation with its
// Abort, Safety, the failures, the warnings, and the details button, which counts and lists everything else, the device
// chips included.

// Gap between the items of the bar, in CSS pixels (gap-4).
const ITEM_GAP = 14

// Horizontal padding of the bar, in CSS pixels (px-4 on each side).
const BAR_PADDING = 32

// Width of the separator and padding that open the right group, in CSS pixels (border-l and pl-3).
const GROUP_INSET = 13

// Returns whether two sets hold the same ids.
function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>) {
	return a.size === b.size && [...a].every((id) => b.has(id))
}

// What the fitting decided for the bar.
interface FittedBar {
	// Roles of the chips shown.
	readonly chips: ReadonlySet<string>
	// Ids of the operations shown.
	readonly operations: ReadonlySet<string>
	// Chips and operations left out.
	readonly hidden: number
}

// Chip of the bar: its role, icon, name, reading, and device.
interface BarChip {
	// Role of the chip.
	readonly id: ChipRole
	// Icon of the chip.
	readonly icon: IconName
	// Badge of the icon, telling apart the roles that share a device type; absent for the others.
	readonly badge?: IconName
	// Name of the chip.
	readonly label: string
	// Short word of the chip, shown before its reading where the bar has room for words.
	readonly word: string
	// Name of the device the Equipment Setup assigns to the role.
	readonly name: string
	// Reading of the chip.
	readonly value: ChipValue
	// Whether the chip shows a running session.
	readonly active: boolean
	// Device the chip opens in Equipment Control; absent while the device is missing from the connection.
	readonly device?: ScopedDevice
}

// Status bar of the application.
export function StatusBar() {
	const footerRef = useRef<HTMLElement>(null)
	const leadRef = useRef<HTMLSpanElement>(null)
	const groupRef = useRef<HTMLSpanElement>(null)
	const measureRef = useRef<HTMLDivElement>(null)
	const [fitted, setFitted] = useState<FittedBar>()
	const [fittedClocks, setFittedClocks] = useState<ReadonlySet<string>>()
	const [, setFooterWidth] = useState(0)
	const serverIds = useActiveServerIds()
	const profiles = useSnapshot(profileState)
	const { server: link } = useSnapshot(notificationsState)
	const { operations: known } = useSnapshot(operationsState)
	const control = useSnapshot(controlRuntime)
	const captures = useSnapshot(captureRuntime)
	const guiding = useSnapshot(guidingRuntime)
	const liveStacking = useSnapshot(liveStackingRuntime)
	const meridianFlip = useSnapshot(meridianFlipState)
	const meridianFlipExecutor = useSnapshot(meridianFlipExecutorState)
	const safety = useSnapshot(safetyState)
	const domeSlaving = useSnapshot(domeSlavingState)
	const focusCompensation = useSnapshot(focusCompensationState)
	const remoteControl = useSnapshot(mountRemoteControlState)
	const ephemerisOffline = useSnapshot(spiceKernelsState).snapshot?.offline === true
	const sequencerRuns = activeRuns(useSnapshot(sequencerState))
	// A phone held upright shows a strip; from 1280 px the chips have room for a word.
	const narrow = useMediaQuery(NARROW_SCREEN)
	const roomy = useMediaQuery(ROOMY_SCREEN)
	const abortable = useOperationAbortable()
	const devices = useWatchedDevices()
	const closed = useClosedEquipment()
	const profile = activeProfile(profiles)
	const setup = activeSetup(profile)
	const observer = useActiveSite()
	const clock = astronomicalClockPreferences(profile.settings)
	const readings = effectiveReadings(clock, observer !== undefined)
	// The offset of the display zone follows the readings, and fits after them.
	const zoneShown = clock.showTimeZone && readings.length > 0
	const timeZone = useDisplayZone(observer).zone
	const mount = roleDevice(setup, 'MOUNT', devices)
	const mainCamera = roleDevice(setup, 'MAIN_CAMERA', devices)
	const running = scopedRunningOperations(known, serverIds)
	const mountState = watchedDeviceState(control, 'mount', mount)
	const monitor = mount ? meridianFlip.monitors[monitorKey(mount.connectionId, mount.id)] : undefined
	const { equipment } = useSnapshot(inventoryState)
	const { sites } = useSnapshot(siteState)
	const arm = setupSafetyArm(safety.arms, safetyAnchor(setup)?.equipmentId)
	// Names of the sources of the arm that do not read safe, by the device listed, else the equipment.
	const unsafeSources = arm ? unsafeSafetySources(arm).map((source) => devices.devices.find((device) => device.connectionId === arm.connectionId && device.id === source.deviceId)?.name ?? equipmentOf(equipment, source.equipmentId)?.name ?? source.deviceId) : []
	const flip = mount ? latestExecution(meridianFlipExecutor, mount.connectionId, mount.id) : undefined
	const executor = mount && { step: flip?.state === 'running' && flip.step ? MERIDIAN_FLIP_STEP_LABELS[flip.step] : undefined, armed: meridianFlipExecutor.arms[monitorKey(mount.connectionId, mount.id)] !== undefined, paused: capturePausedBy(flip, captures.sessions) }
	const listeners = mount ? mountListeners(remoteControl.servers, mount.connectionId, mount.id) : []
	const stackings = Object.values(liveStacking.sessions).filter((candidate) => serverIds.includes(candidate.connectionId))
	const capture = activeCapture(captures.sessions, mainCamera)
	const session = activeGuiding(guiding.sessions, roleDevice(setup, 'GUIDE_CAMERA', devices))
	const { errors, warnings } = useEquipmentAlerts()
	const selected = useSnapshot(skyState).selection !== undefined
	const abort = mountAbortTarget({ link, serverIds, watched: control.watched, mount, state: mountState, operations: running })
	const online = link === 'online'
	const chips: BarChip[] = []

	// The devices of the setup are known only once the device lists of the profile's open connections are.
	for (const role of serverIds.length > 0 && !devices.loading ? CHIP_ROLES : []) {
		const preferences = statusChipPreferences(profile.settings, role)
		const status = roleStatus(setup, role, devices, closed)
		if (status === 'notSelected' || !chipShown(preferences.visible, status)) continue
		const device = roleDevice(setup, role, devices)
		const domeFollowing = role === 'DOME' && device !== undefined && domeSlaving.slavings[domeSlavingKey(device.connectionId, device.id)] !== undefined
		const focuserCompensating = role === 'FOCUSER' && device !== undefined && focusCompensation.compensations[focusCompensationKey(device.connectionId, device.id)] !== undefined
		const mountSiteSync = role === 'MOUNT' ? siteSyncText(equipmentOf(equipment, device?.equipmentId)?.siteSync, sites) : undefined
		const value = deviceChip(role, status, device, control, { capture: role === 'MAIN_CAMERA' ? capture : undefined, domeFollowing, focuserCompensating, mountSiteSync }, preferences.fields)
		// A mount moved by an operation the driver does not report yet is moving too.
		const moving = role === 'MOUNT' && status === 'connected' && device ? value.moving || mountMoving(mountState, running, device) : value.moving
		chips.push({
			id: role,
			icon: roleIcon(role),
			badge: roleBadge(role),
			label: roleDefinition(role).label,
			word: CHIP_WORDS[role],
			name: equipmentOf(equipment, setup[role]?.equipmentId)?.name ?? device?.name ?? '',
			value: { ...value, moving },
			active: (role === 'GUIDE_CAMERA' && !!session) || (role === 'MAIN_CAMERA' && !!capture),
			device,
		})
	}

	const operations: BarOperation[] = barOperations(running, { captures: captures.sessions, guiding: guiding.sessions }, abortable, devices.devices)

	// A motion of the mount no operation holds, as from a hand controller, can be aborted just the same.
	if (abort && mount && !mountMotionRunning(running, mount)) {
		const motion = mountChip(mountState, ['status']).text
		operations.unshift({ id: MOUNT_MOTION_ID, icon: 'mount', label: motion, target: abort.name, title: `${abort.name}: ${motion}`, abortable: true })
	}

	const [latitude, longitude, elevation] = [observer?.latitude, observer?.longitude, observer?.elevation]
	const clockShown = clock.enabled

	// Keeps the sample of the clock current while it is shown, for the observing site of the profile; a socket that comes back
	// starts it again, since a server that was away may have restarted.
	useEffect(() => {
		if (!clockShown) return
		return watchAstronomicalClock(astronomicalClockRuntime, latitude === undefined || longitude === undefined || elevation === undefined ? undefined : { latitude, longitude, elevation })
	}, [clockShown, latitude, longitude, elevation, link])

	// Re-renders when the bar or a chip changes size, so the chips are fitted again.
	useLayoutEffect(() => {
		const footer = footerRef.current
		const measure = measureRef.current
		if (!footer || !measure) return
		const observer = new ResizeObserver(() => setFooterWidth(footer.clientWidth))
		observer.observe(footer)
		observer.observe(measure)
		return () => observer.disconnect()
	}, [])

	// Fits the operations and then the chips, measured on their hidden copies, in the room the server link and the
	// always-shown part of the right group leave, before the browser paints.
	useLayoutEffect(() => {
		const footer = footerRef.current
		const measure = measureRef.current
		const group = groupRef.current
		if (!footer || !measure || !group) return
		const widths = new Map(Array.from(measure.children, (child) => [(child as HTMLElement).dataset.chip, (child as HTMLElement).offsetWidth]))
		const fixed = Array.from(group.querySelectorAll<HTMLElement>('[data-fixed]'))
		const groupWidth = GROUP_INSET + fixed.reduce((sum, element) => sum + element.offsetWidth, 0) + ITEM_GAP * Math.max(0, fixed.length - 1)
		const room = footer.clientWidth - BAR_PADDING - (leadRef.current?.offsetWidth ?? 0) - ITEM_GAP - groupWidth
		// The strip of a phone shows the run pill, or else the first operation, and no chip: the details list the others.
		const shown =
			narrow && sequencerRuns.length > 0
				? { visible: new Set<string>(), width: 0 }
				: fitOperations(
						operations.map(({ id }) => ({ id, width: widths.get(id) ?? 0 })),
						room,
						ITEM_GAP,
					)
		const items = chips.map((chip) => ({ id: chip.id, failed: chip.value.tone === 'error', moving: chip.value.moving, active: chip.active, width: widths.get(chip.id) ?? 0 }))
		const left = room - shown.width
		const next = narrow ? { visible: new Set<string>(), hidden: chips.length + operations.length - shown.visible.size } : fitItems(items, left, ITEM_GAP, operations.length - shown.visible.size)
		setFitted((current) => (current && current.hidden === next.hidden && sameIds(current.chips, next.visible) && sameIds(current.operations, shown.visible) ? current : { chips: next.visible, operations: shown.visible, hidden: next.hidden }))
		const clocks = narrow
			? new Set<string>()
			: fitClocks(
					[...readings, ...(zoneShown ? [CLOCK_ZONE_ID] : []), ...(selected ? [SKY_SELECTION_ID] : [])].map((id) => ({ id, width: widths.get(id) ?? 0 })),
					items,
					next,
					left,
					ITEM_GAP,
				)
		setFittedClocks((current) => (current && sameIds(current, clocks) ? current : clocks))
	})

	const hidden = fitted?.hidden ?? 0
	const shownChips = chips.filter((chip) => !fitted || fitted.chips.has(chip.id))
	const leaders = groupLeaders(shownChips.map((chip) => chip.id))

	return (
		<footer ref={footerRef} className="relative flex h-7 flex-none items-center gap-4 overflow-clip border-t border-line-100 bg-base-000 px-4 font-mono text-xs leading-4 whitespace-nowrap text-ink-200">
			<div ref={measureRef} className="pointer-events-none invisible absolute top-0 left-0 flex">
				{chips.map((chip) => (
					<span key={chip.id} data-chip={chip.id} className="flex">
						<StatusChip icon={chip.icon} badge={chip.badge} label={chip.label} word={roomy ? chip.word : undefined} name={chip.name} value={chip.value} measure />
					</span>
				))}
				{operations.map((operation) => (
					<span key={operation.id} data-chip={operation.id} className="flex">
						<OperationItem operation={operation} online={online} />
					</span>
				))}
				{readings.map((reading) => (
					<span key={reading} data-chip={reading} className="flex">
						<AstronomicalClockChip reading={reading} timeZone={timeZone} showSeconds={clock.showSeconds} hasSite={observer !== undefined} measure />
					</span>
				))}
				<span data-chip={CLOCK_ZONE_ID} className="flex">
					<ClockZoneChip timeZone={timeZone} measure />
				</span>
				<span data-chip={SKY_SELECTION_ID} className="flex">
					<SkySelectionItem measure />
				</span>
			</div>
			<span ref={leadRef} className="flex flex-none items-center gap-4">
				<ServerLinkItem />
				{sequencerRuns.length > 0 && <RunPillItem runs={sequencerRuns} />}
			</span>
			{!narrow && shownChips.map((chip) => <StatusChip key={chip.id} icon={chip.icon} badge={chip.badge} label={chip.label} word={roomy ? chip.word : undefined} leading={leaders.has(chip.id)} name={chip.name} value={chip.value} device={chip.device} />)}
			<span ref={groupRef} className="ml-auto flex min-w-0 items-center gap-4 border-l border-line-100 pl-3">
				{operations.map((operation) => (!fitted || fitted.operations.has(operation.id)) && <OperationItem key={operation.id} operation={operation} online={online} />)}
				{fittedClocks?.has(SKY_SELECTION_ID) && <SkySelectionItem />}
				{readings.map((reading) => fittedClocks?.has(reading) && <AstronomicalClockChip key={reading} reading={reading} timeZone={timeZone} showSeconds={clock.showSeconds} hasSite={observer !== undefined} />)}
				{fittedClocks?.has(CLOCK_ZONE_ID) && <ClockZoneChip timeZone={timeZone} />}
				{arm && <SafetyItem arm={arm} unsafe={unsafeSources} />}
				{!narrow && monitor && <MeridianFlipItem monitor={monitor} name={mount?.name} executor={executor} />}
				{!narrow && listeners.length > 0 && <MountRemoteItem servers={listeners} name={mount?.name} />}
				{!narrow && stackings.map((stacking) => <LiveStackingItem key={stacking.sessionId} session={stacking} />)}
				{!narrow && ephemerisOffline && <EphemerisOfflineItem />}
				<StatusDetails hidden={hidden} errors={errors} warnings={warnings} />
			</span>
		</footer>
	)
}
