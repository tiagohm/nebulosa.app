import type { CampaignEntry, ObservingCandidate } from 'api'
import { useEffect, useState } from 'react'
import { useSnapshot } from 'valtio'
import { cameraCampaigns, campaignsState } from '../../campaigns/campaigns'
import { useCampaignMatches, useSetupCampaigns } from '../../campaigns/useSetupCampaigns'
import { fetchSkyPosition } from '../../sky/sky'

// Campaigns the targets of the Discover table would count toward, a view of Campaigns in the Planner: for each catalog
// object of the table, the campaigns of the setup's Main Camera whose field holds it, as the server matches them by
// geometry, camera, and optics. The J2000 position of a catalog object never changes, so it is read once for the tab and
// kept; nothing is read while the setup's camera has no campaign, and a body that moves matches none.

// J2000 position of a catalog object, in radians.
interface CatalogPosition {
	readonly rightAscension: number
	readonly declination: number
}

// Positions of the catalog objects read so far, by catalog id; a promise while one is being read.
const positions = new Map<number, CatalogPosition | Promise<void>>()

// Most positions read at once, so a long table never floods the server.
const CONCURRENT_READS = 4

// Returns the catalog ids of the candidates whose position was not read yet, in table order.
export function missingPositions(candidates: readonly Pick<ObservingCandidate, 'target'>[], known: ReadonlySet<number>): number[] {
	const missing = new Set<number>()
	for (const { target } of candidates) if (target.kind === 'catalog' && !known.has(target.id)) missing.add(target.id)
	return [...missing]
}

// Returns, for a candidate of the table, the campaigns of the setup's camera its frames would count toward: an empty list
// for none, and undefined while that is not known (no campaign of the camera, a position not read yet, a target that
// moves).
export function useCandidateCampaigns(candidates: readonly ObservingCandidate[]): (candidate: ObservingCandidate) => readonly CampaignEntry[] | undefined {
	const setup = useSetupCampaigns()
	const any = cameraCampaigns(useSnapshot(campaignsState), setup.optics.cameraId).length > 0
	// Bumped whenever a position arrives, so the aims are built again.
	const [, setRead] = useState(0)

	useEffect(() => {
		if (!any) return
		let live = true
		const queue = missingPositions(candidates, new Set(positions.keys()))

		// Reads the positions of the queue, a few at a time, until the table changes; a failed read is forgotten, so a later
		// table tries it again.
		async function drain() {
			for (;;) {
				const catalogId = queue.shift()
				if (catalogId === undefined || !live) return
				const pending = fetchSkyPosition({ kind: 'catalog', id: catalogId }, Date.now(), undefined, 'fast')
					.then(({ position }) => {
						positions.set(catalogId, { rightAscension: position.rightAscensionJ2000, declination: position.declinationJ2000 })
					})
					.catch(() => {
						positions.delete(catalogId)
					})
				positions.set(catalogId, pending)
				await pending
				// Told even to a table drawn again since the read began, which found the position already asked for.
				setRead((count) => count + 1)
			}
		}

		for (let worker = 0; worker < CONCURRENT_READS; worker++) void drain()

		return () => {
			live = false
		}
	}, [any, candidates])

	const aims = any
		? candidates.flatMap(({ target }) => {
				if (target.kind !== 'catalog') return []
				const position = positions.get(target.id)
				return position && !(position instanceof Promise) ? [{ key: String(target.id), rightAscension: position.rightAscension, declination: position.declination }] : []
			})
		: []
	const matches = useCampaignMatches(aims, setup.optics)

	return (candidate) => (any && candidate.target.kind === 'catalog' ? matches[String(candidate.target.id)] : undefined)
}
