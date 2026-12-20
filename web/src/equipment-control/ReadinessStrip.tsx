import { cn } from 'cn'
import { useSnapshot } from 'valtio'
import { connectionState } from '../connection/connection'
import { useProfileConnections } from '../connection/useProfileConnections'
import { openEquipmentSetup, roleStatus } from '../equipment/equipment'
import { ROLES } from '../equipment/roles'
import { useClosedEquipment, useRoleDevice, useWatchedDevices } from '../equipment/useEquipment'
import { formatCount, formatList, formatTemperature } from '../format'
import { useActiveSite } from '../location/useLocation'
import { activeProfile, activeSetup, profileState } from '../profile/profile'
import { navigate, routeState, toolRoute } from '../shell/route'
import { roleAbsent } from '../shell/statusbar/selectors'
import { useEquipmentAlerts } from '../shell/statusbar/useEquipmentAlerts'
import { safetyAnchor, safetyHeadline, safetyState, setupSafetyArm } from '../tools/safety/safety'
import { useNow } from '../useNow'
import { controlRuntime, watchedDeviceState } from './control'

// Readiness strip of the Overview of Equipment: whether the rig of the active profile is ready, one item for each thing
// a night needs, in words, each opening the screen that fixes it. The observing site, the profile's connections, the
// devices of its setup that are connected, the cooling of the Main Camera when it has a cooler, what asks for attention
// (the failures and warnings the status bar lists), and Safety. It is a view: it connects, cools, and arms nothing.

// Tone of an item: fine, to look at, wrong, or not applicable.
type ReadinessTone = 'ok' | 'warning' | 'danger' | 'muted'

// Colour of the dot of each tone; the words of the item always say it too.
const TONE_DOTS: Readonly<Record<ReadinessTone, string>> = { ok: 'bg-success', warning: 'bg-warning', danger: 'bg-danger', muted: 'bg-ink-300' }

// Item of the strip.
interface ReadinessItem {
	// What the item is about, such as "Site".
	readonly label: string
	// Its state in words.
	readonly text: string
	// Tone of its dot.
	readonly tone: ReadinessTone
	// Name of the screen it opens, its tooltip.
	readonly fix: string
	// Opens the screen that fixes it.
	readonly open: () => void
}

// Readiness of the rig of the active profile, over the overview of its devices.
export function ReadinessStrip() {
	const site = useActiveSite()
	const { connections, status } = useProfileConnections()
	const profiles = useSnapshot(profileState)
	const devices = useWatchedDevices()
	const closed = useClosedEquipment()
	const control = useSnapshot(controlRuntime)
	const safety = useSnapshot(safetyState)
	const alerts = useEquipmentAlerts()
	const camera = useRoleDevice('MAIN_CAMERA').device
	const setup = activeSetup(activeProfile(profiles))
	const arm = setupSafetyArm(safety.arms, safetyAnchor(setup)?.equipmentId)
	const now = useNow(arm?.state === 'unsafePending' || arm?.state === 'recovering')
	const statuses = ROLES.map(({ role }) => roleStatus(setup, role, devices, closed)).filter((each) => each !== 'notSelected')
	const absent = statuses.filter(roleAbsent).length
	const connected = statuses.filter((each) => each === 'connected').length
	const cameraState = watchedDeviceState(control, 'camera', camera)
	const [headline, safetyTone] = safetyHeadline(arm, now)
	const attention = alerts.errors.length + alerts.warnings.length
	const open = status === 'connected' || status === 'partial'

	const items: ReadinessItem[] = [
		{ label: 'Site', text: site ? site.name : 'None chosen', tone: site ? 'ok' : 'warning', fix: 'Open Observing Sites', open: () => navigate(routeState, { workspace: 'settings', section: 'observing-sites' }) },
		{
			label: connections.length === 1 ? 'Connection' : 'Connections',
			text: connections.length === 0 ? 'None used' : `${formatList(connections.map(({ connection }) => connection.name))} · ${status === 'connected' ? 'connected' : status === 'partial' ? 'partly connected' : status === 'connecting' ? 'connecting' : 'not connected'}`,
			tone: status === 'connected' ? 'ok' : 'warning',
			fix: 'Open Connections',
			open: () => (connectionState.open = true),
		},
		{
			label: 'Devices',
			text: statuses.length === 0 ? 'No role assigned' : `${formatCount(connected)} of ${formatCount(statuses.length)} connected`,
			tone: statuses.length === 0 ? 'warning' : !open ? 'muted' : absent > 0 ? 'danger' : connected === statuses.length ? 'ok' : 'warning',
			fix: 'Open the Equipment Setup',
			open: () => openEquipmentSetup(),
		},
	]

	if (camera && cameraState?.connected && cameraState.cooler) {
		const { cooler, temperature } = cameraState
		const reading = temperature !== undefined && Number.isFinite(temperature) ? formatTemperature(temperature) : undefined
		items.push({
			label: 'Cooling',
			text: cooler.enabled === false ? `Cooler off${reading ? ` · ${reading}` : ''}` : `${reading ?? 'On'} · ${Math.round(cooler.power)} %`,
			tone: cooler.enabled === false ? 'muted' : 'ok',
			fix: 'Open the Main Camera',
			open: () => navigate(routeState, { workspace: 'equipment', tab: 'devices', device: camera.id }),
		})
	}

	items.push(
		{
			label: 'Attention',
			text:
				attention === 0
					? 'Nothing'
					: [alerts.errors.length > 0 && `${formatCount(alerts.errors.length)} ${alerts.errors.length === 1 ? 'failure' : 'failures'}`, alerts.warnings.length > 0 && `${formatCount(alerts.warnings.length)} ${alerts.warnings.length === 1 ? 'warning' : 'warnings'}`].filter((part) => part !== false).join(' · '),
			tone: alerts.errors.length > 0 ? 'danger' : alerts.warnings.length > 0 ? 'warning' : 'ok',
			fix: 'Open Devices',
			open: () => navigate(routeState, { workspace: 'equipment', tab: 'devices' }),
		},
		{ label: 'Safety', text: headline, tone: safetyTone === 'danger' ? 'danger' : safetyTone === 'warning' ? 'warning' : safetyTone === 'success' ? 'ok' : 'muted', fix: 'Open Safety', open: () => navigate(routeState, toolRoute('safety')) },
	)

	return (
		<div className="flex flex-none flex-wrap gap-x-1 gap-y-0.5 border-b border-line-100 bg-base-100 px-2.5 py-1.5">
			{items.map((item) => (
				<button
					key={item.label}
					type="button"
					title={item.fix}
					onClick={item.open}
					className="flex min-w-0 cursor-pointer items-center gap-2 rounded-sm border-0 bg-transparent px-1.5 py-1 text-left text-sm leading-5 transition-colors duration-150 hover:bg-base-300/70 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none"
				>
					<span className={cn('size-1.5 flex-none rounded-full', TONE_DOTS[item.tone])} />
					<span className="flex-none text-ink-300">{item.label}</span>
					<span className={cn('min-w-0 truncate', item.tone === 'danger' ? 'text-danger' : 'text-ink-100')}>{item.text}</span>
				</button>
			))}
		</div>
	)
}
