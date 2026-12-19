import { cn } from 'cn'
import type { ReactNode } from 'react'
import { connectionState } from '../connection/connection'
import { useProfileConnections } from '../connection/useProfileConnections'
import { deviceState, openEquipmentSetup, ROLE_STATUS_LABELS } from '../equipment/equipment'
import { useRoleDevice, useWatchedDevices } from '../equipment/useEquipment'
import { openObservingSites } from '../location/site'
import { useActiveSite } from '../location/useLocation'
import { EmptyState } from '../shell/WorkspaceLayout'
import { Button } from '../ui/Button'
import { type FirstLightStep, type FirstLightStepId, firstLightSteps } from './firstlight'

// Empty state of the Images workspace while no image is open: the first light checklist (firstlight.ts) while no camera
// of the active profile is connected, numbered, each step with whether it is done in words and the button that opens
// where it is done, and Open Image after it; otherwise the plain invitation to open an image. Nothing here connects or
// assigns anything: every button only opens the screen of its step.

export interface ImagesEmptyStateProps {
	// Opens the server file browser to choose an image.
	readonly onOpenImage: () => void
}

// Title and button of each step.
const STEPS: Readonly<Record<FirstLightStepId, { readonly title: string; readonly action: string; readonly open: () => void }>> = {
	site: { title: 'Observing site', action: 'Observing Sites', open: () => openObservingSites() },
	connection: { title: 'Connection', action: 'Open Connections', open: () => (connectionState.open = true) },
	camera: { title: 'Main Camera', action: 'Open Equipment Setup', open: () => openEquipmentSetup(deviceState, 'devices') },
}

// Empty state of the workspace without an open image.
export function ImagesEmptyState({ onOpenImage }: ImagesEmptyStateProps) {
	const site = useActiveSite()
	const { connections, status } = useProfileConnections()
	const camera = useRoleDevice('MAIN_CAMERA')
	const runtime = useWatchedDevices()
	const steps = firstLightSteps({ site: site !== undefined, connection: status, camera: camera.status, cameraConnected: runtime.devices.some((device) => device.type === 'camera' && device.connected) })
	const open = (
		<Button variant="secondary" onClick={onOpenImage}>
			Open Image
		</Button>
	)

	if (!steps) return <EmptyState title="No image open" description="Open a FITS or XISF image from the server, or take a frame with a camera to follow its frames." action={open} />

	// What each step has, or what it lacks.
	const details: Readonly<Record<FirstLightStepId, string>> = {
		site: site ? site.name : 'No observing site is chosen for this profile.',
		connection: status === 'connected' || status === 'partial' ? connections.map(({ connection }) => connection.name).join(', ') : connections.length === 0 ? 'This profile uses no connection.' : 'No connection of this profile is open.',
		camera: camera.device ? `${camera.device.name}: ${ROLE_STATUS_LABELS[camera.status]}` : ROLE_STATUS_LABELS[camera.status],
	}

	return (
		<EmptyState
			title="Ready for first light"
			description="Connect a camera to follow its frames, or open an image from the server."
			action={
				<div className="flex w-full max-w-lg flex-col items-center gap-3">
					<ol className="m-0 flex w-full list-none flex-col gap-2 p-0 text-left text-sm">
						{steps.map((step, index) => (
							<StepRow key={step.id} step={step} number={index + 1} detail={details[step.id]}>
								<Button variant="secondary" onClick={STEPS[step.id].open}>
									{STEPS[step.id].action}
								</Button>
							</StepRow>
						))}
					</ol>
					{open}
				</div>
			}
		/>
	)
}

// Row of a step: its number, title, what it has or lacks, whether it is done, and its button.
function StepRow({ step, number, detail, children }: { readonly step: FirstLightStep; readonly number: number; readonly detail: string; readonly children: ReactNode }) {
	return (
		<li className="flex items-center gap-3 rounded-md border border-line-100 bg-base-000 px-3 py-2">
			<span className="w-4 flex-none text-ink-300 tabular-nums">{number}</span>
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="truncate text-ink-100">{STEPS[step.id].title}</span>
				<span className="truncate text-xs leading-4 text-ink-300" title={detail}>
					{detail}
				</span>
			</span>
			<span className={cn('flex-none text-xs', step.done ? 'text-success' : 'text-ink-300')}>{step.done ? 'Done' : 'To do'}</span>
			{children}
		</li>
	)
}
