import type { NotificationTarget } from 'api'
import { cameraTabKey } from '../images/cameratabs'
import { type ImagesState, selectImage, selectImageTool } from '../images/images'
import { navigate, type RouteState, toolRoute } from '../shell/route'

// Opens the context of a notification: the camera tab and tool of a session, a device in Equipment Control, or a plan in
// the Sequencer. The target is resolved against what the tab shows now, so a context that is gone (a camera disconnected,
// another connection watched, a restarted server) is reported unavailable instead of being recreated. Opening only
// changes what is shown: it never switches profile or connection, commands a device, or touches a session.

// What a target is resolved against.
export interface NotificationTargetContext {
	// Image documents store, whose camera tabs are those of the connected cameras of the watched connection.
	readonly images: ImagesState
	// Navigation store of the tab.
	readonly route: RouteState
	// Devices of the watched connection.
	readonly devices: readonly { readonly id: string; readonly connectionId: string }[]
	// History the navigation adds its entry to.
	readonly history?: Pick<History, 'pushState'>
}

// What the tab shows that a target needs, of the stores or of snapshots of them.
export interface NotificationTargetView {
	// Open documents of the viewer, among them the camera tabs.
	readonly documents: readonly { readonly key: string }[]
	// Devices of the watched connection.
	readonly devices: readonly { readonly id: string; readonly connectionId: string }[]
}

// Whether a target can be opened now: its camera tab is open, or its device is one of the watched connection.
export function targetAvailable(target: NotificationTarget | undefined, view: NotificationTargetView): target is NotificationTarget {
	if (!target) return false
	if (target.kind === 'tool' || target.kind === 'sequencer') return true
	if (target.kind === 'cameraTool') return view.documents.some((document) => document.key === cameraTabKey(target.connectionId, target.deviceId))
	return view.devices.some((device) => device.id === target.deviceId && device.connectionId === target.connectionId)
}

// Says why a target cannot be opened now, in words for the row that names it: its camera or its device is not one the
// tab watches, being disconnected or of another connection. A tool of the Tools workspace is always available.
export function unavailableReason(target: NotificationTarget) {
	return target.kind === 'cameraTool' ? 'Camera not connected' : target.kind === 'equipment' ? 'Device not connected' : 'Tool not available'
}

// Opens a target. Returns false, changing nothing, when it is absent or unavailable.
export function openNotificationTarget(target: NotificationTarget | undefined, context: NotificationTargetContext): boolean {
	if (!targetAvailable(target, { documents: context.images.documents, devices: context.devices })) return false

	if (target.kind === 'tool') {
		navigate(context.route, toolRoute(target.tool, { group: target.group, campaign: target.campaign }), context.history)
	} else if (target.kind === 'sequencer') {
		navigate(context.route, { workspace: 'sequencer', plan: target.planId }, context.history)
	} else if (target.kind === 'cameraTool') {
		const key = cameraTabKey(target.connectionId, target.deviceId)
		// The camera tab and its tool are chosen only once the leave guard lets the tab go to Capture.
		navigate(context.route, { workspace: 'capture' }, context.history, () => {
			selectImage(context.images, key)
			selectImageTool(context.images, key, target.tool)
		})
	} else {
		navigate(context.route, { workspace: 'equipment', device: target.deviceId }, context.history)
	}

	return true
}
