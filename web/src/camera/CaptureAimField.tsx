import type { DeviceSummary } from 'api'
import { useSnapshot } from 'valtio'
import { cameraCampaigns, campaignsState } from '../campaigns/campaigns'
import { deviceState, openEquipmentSetup } from '../equipment/equipment'
import { imagesState } from '../images/images'
import { Button } from '../ui/Button'
import { LinkButton } from '../ui/LinkButton'
import { Notice } from '../ui/Notice'
import { Select } from '../ui/Select'
import { targetCenteringRuntime } from './targetcentering'
import { sendToTargetCentering, targetCenteringHandoffBlocker } from './targetcentering.handoff'

// Aim of the LIGHT frames of the Main Camera in its Camera Acquisition: the campaign (web/src/campaigns) they are meant
// for, among the campaigns of the camera's equipment that are not archived. Choosing one names the object after it and
// records its center and orientation as the aim of every LIGHT frame, so they count toward it without being attached.
// What keeps the frames from counting by themselves is pointed out (no focal length of the main telescope, no pixel size
// of the camera), and Center hands the campaign's center and orientation over to the camera's Target Centering. A
// campaign deleted or archived after it was chosen reads as none.

// Props of the field.
export interface CaptureAimFieldProps {
	// Camera, when present on the watched connection; the Center handoff goes to its Target Centering.
	readonly device?: DeviceSummary
	// Equipment of the camera, whose campaigns are offered.
	readonly cameraId?: string
	// Id of the campaign chosen; absent for none.
	readonly aim?: string
	// Effective focal length of the main telescope, in millimeters; absent when the profile has none.
	readonly focalLength?: number
	// Whether the pixel size of the camera is known, reported or declared.
	readonly pixelSize: boolean
	// Whether the form is locked by a running capture.
	readonly disabled: boolean
	// Called with the campaign chosen (undefined for none) and the object it names.
	readonly onChange: (aim: string | undefined, object: string | undefined) => void
}

// Aim select of the Output section.
export function CaptureAimField({ device, cameraId, aim, focalLength, pixelSize, disabled, onChange }: CaptureAimFieldProps) {
	const campaigns = cameraCampaigns(useSnapshot(campaignsState), cameraId)
	const { documents } = useSnapshot(imagesState)
	const centering = useSnapshot(targetCenteringRuntime)
	const chosen = aim === undefined ? undefined : campaigns.find((campaign) => campaign.id === aim)
	const lost = aim !== undefined && !chosen
	const camera = device && { connectionId: device.connectionId, deviceId: device.id }
	const blocker = targetCenteringHandoffBlocker(documents, centering, camera)

	// Hands the campaign's center and orientation over to the camera's Target Centering.
	function center() {
		if (!camera || !chosen) return
		const { orientation } = chosen
		sendToTargetCentering(camera, { rightAscension: chosen.rightAscension, declination: chosen.declination, label: chosen.name, oriented: orientation !== undefined, ...(orientation && { positionAngle: orientation.positionAngle, orientationSource: `campaign ${chosen.name}` }) })
	}

	return (
		<>
			<Select
				label="Aim"
				options={['', ...campaigns.map((campaign) => campaign.id)]}
				value={chosen?.id ?? ''}
				disabled={disabled}
				format={(id) => (id ? (campaigns.find((campaign) => campaign.id === id)?.name ?? id) : 'None')}
				onChange={(id) => {
					const campaign = campaigns.find((item) => item.id === id)
					onChange(campaign?.id, campaign?.name)
				}}
			/>
			{lost && <Notice warning>The campaign chosen was deleted or archived: the frames record no aim.</Notice>}
			{chosen && (
				<>
					<Notice>
						<span className="flex flex-col gap-2">
							<span>Each frame records it was meant for this field. Center on it first.</span>
							<Button variant="secondary" className="self-start" disabled={blocker !== undefined} title={blocker ?? `Fill the Target Centering with the center${chosen.orientation ? ' and orientation' : ''} of ${chosen.name}`} onClick={center}>
								Center
							</Button>
						</span>
					</Notice>
					{focalLength === undefined && (
						<Notice warning>
							The profile's main telescope has no focal length: the frames record no optics and will not count by themselves. Set it in the <LinkButton onClick={() => openEquipmentSetup(deviceState, 'relations')}>Equipment Setup</LinkButton>.
						</Notice>
					)}
					{!pixelSize && <Notice warning>This camera has no known pixel size: declare its sensor in the Inventory of the Equipment Setup.</Notice>}
				</>
			)}
		</>
	)
}
