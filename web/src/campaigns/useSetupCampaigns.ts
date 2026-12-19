import type { CampaignDocument, CampaignEntry, CampaignMatchAim } from 'api'
import { useEffect, useState } from 'react'
import { useSnapshot } from 'valtio'
import { effectiveFocalLength, type FramePoint } from '../framing/geometry'
import { useResolvedFramings } from '../framing/resolve'
import { aborted } from '../http'
import { activeProfile, activeSetup, profileState } from '../profile/profile'
import { useRoleSensors } from '../sky/useSkyDevices'
import { campaignOpticsOf, campaignsState, fetchCampaignMatches, newCampaignDocument, newCampaignName, openNewCampaign } from './campaigns'

// Campaigns as the Equipment Setup of the active profile sees them: the equipment of its Main Camera and the optics it
// captures through (the effective focal length of the main telescope and the pixel size of the camera), which tell which
// campaigns a field would count toward, and a new campaign of that camera and the Main Camera's field, prefilled for the
// Campaigns tool. A setup without a Main Camera, a focal length, or a pixel size matches nothing.

// Camera and optics a frame of the setup's Main Camera would record; absent pieces leave the setup unable to match.
export interface SetupCampaignOptics {
	readonly cameraId?: string
	readonly focalLength?: number
	readonly pixelSize?: number
}

// What a new campaign takes besides the setup's: an orientation, and optics copied from elsewhere, such as a framing.
export type NewCampaignOverrides = Partial<Pick<CampaignDocument, 'orientation' | 'optics'>>

// Returns the camera and optics of the setup's Main Camera, and a function that opens the Campaigns tool on a new campaign
// of it named name (a new name when blank), centered at center (J2000, radians), through the optics of the Main Camera's
// field unless others are given, with an orientation when given.
export function useSetupCampaigns() {
	const profile = activeProfile(useSnapshot(profileState))
	const sensors = useRoleSensors()
	const framings = useResolvedFramings()
	const cameraId = activeSetup(profile).MAIN_CAMERA?.equipmentId
	const focalLength = effectiveFocalLength(profile.settings.mainTelescope)
	const pixelSize = sensors.MAIN_CAMERA?.pixelSize
	const optics: SetupCampaignOptics = { ...(cameraId !== undefined && { cameraId }), ...(focalLength !== undefined && { focalLength }), ...(pixelSize !== undefined && pixelSize > 0 && { pixelSize }) }

	// Opens the Campaigns tool on a new campaign of the setup's Main Camera.
	function create(name: string | undefined, center: FramePoint, { orientation, optics: copied }: NewCampaignOverrides = {}) {
		const document = newCampaignDocument(name?.trim() || newCampaignName(Object.values(campaignsState.campaigns).map((campaign) => campaign.name)), cameraId, copied ?? campaignOpticsOf(framings[0]), center)
		openNewCampaign(orientation ? { ...document, orientation } : document)
	}

	return { optics, create }
}

// Returns, for each field of aims, the campaigns of the setup's camera its frames would count toward, as the mirror knows
// them (so their totals follow), read again when the aims, the optics, or any campaign change; an empty record while the
// setup cannot match or nothing was read yet.
export function useCampaignMatches(aims: readonly CampaignMatchAim[], optics: SetupCampaignOptics): Readonly<Record<string, readonly CampaignEntry[]>> {
	const { campaigns, changes } = useSnapshot(campaignsState)
	const [ids, setIds] = useState<Readonly<Record<string, readonly string[]>>>({})
	const { cameraId, focalLength, pixelSize } = optics
	const request = cameraId !== undefined && focalLength !== undefined && pixelSize !== undefined && aims.length > 0 ? JSON.stringify({ cameraId, focalLength, pixelSize: { x: pixelSize, y: pixelSize }, aims }) : undefined
	// Revision of the campaigns, so a campaign saved, removed, or changed in its frames reads the matches again.
	let revision = Object.keys(campaigns).length
	for (const value of Object.values(changes)) revision += value

	useEffect(() => {
		if (request === undefined) {
			setIds({})
			return undefined
		}

		const controller = new AbortController()

		fetchCampaignMatches(JSON.parse(request), controller.signal)
			.then(({ matches }) => setIds(Object.fromEntries(Object.entries(matches).map(([key, found]) => [key, found.map((campaign) => campaign.id)]))))
			.catch((failure: unknown) => {
				if (!aborted(failure)) setIds({})
			})

		return () => controller.abort()
	}, [request, revision])

	return Object.fromEntries(Object.entries(ids).map(([key, found]) => [key, found.flatMap((id) => (campaigns[id] ? [campaigns[id]] : []))]))
}
