import type { DeviceSummary, MountSiteSyncSetting } from 'api'
import { useState } from 'react'
import { useSnapshot } from 'valtio'
import { equipmentOf, inventoryState, saveSiteSync, siteSyncText } from '../equipment/inventory'
import { siteState } from '../location/site'
import { useActiveSite } from '../location/useLocation'
import { Checkbox } from '../ui/Checkbox'
import { Notice } from '../ui/Notice'
import { Select } from '../ui/Select'

// Site and clock a mount is sent each time it connects, in the Configuration of the mount: a switch and the site sent,
// with the clock, kept on the mount's equipment record and only ever set here, by the operator. The server sends the
// site only when the mount reports another one, and the clock only when it is off (mountsitesync.ts). Turning it on
// takes the active site, else the first saved one; with no saved site, or a mount linked to no equipment, it cannot be
// turned on, and says why. While it is on, a line says what is sent. The controls wait for each save, whose record is the
// revision the next one is made from.

interface SiteSyncControlProps {
	// Mount, with the equipment it resolves to.
	readonly device: Pick<DeviceSummary, 'equipmentId'>
}

// Switch, site, and clock of the site sync of a mount.
export function SiteSyncControl({ device }: SiteSyncControlProps) {
	const inventory = useSnapshot(inventoryState)
	const { sites } = useSnapshot(siteState)
	const active = useActiveSite()
	const [error, setError] = useState<string>()
	const [saving, setSaving] = useState(false)
	const record = equipmentOf(inventory.equipment, device.equipmentId)
	const siteSync = record?.siteSync
	const fallback = active?.id ?? sites[0]?.id
	const reason = !record ? 'Link the mount to an equipment to send it a site on connect' : fallback === undefined && !siteSync ? 'Save an observing site first' : undefined

	// Saves the setting, saying why it was refused; the controls are disabled until it answers.
	async function save(next: MountSiteSyncSetting | undefined) {
		if (!record) return
		setSaving(true)

		try {
			setError(await saveSiteSync(record.id, next, record.revision))
		} finally {
			setSaving(false)
		}
	}

	return (
		<div className="flex flex-col gap-2">
			<Checkbox label="Send a site on connect" checked={siteSync !== undefined} disabled={reason !== undefined || saving} title={reason} onChange={(on) => void save(on && fallback !== undefined ? { siteId: fallback, clock: false } : undefined)} />
			{siteSync && (
				<div className="flex flex-wrap items-end gap-x-4 gap-y-2">
					<Select label="Site" options={sites.map((site) => site.id)} value={siteSync.siteId} format={(id) => sites.find((site) => site.id === id)?.name ?? 'Unknown site'} disabled={saving} onChange={(siteId) => void save({ ...siteSync, siteId })} />
					<Checkbox label="With the clock" title="The computer's clock with the offset of the site's time zone" checked={siteSync.clock} disabled={saving} onChange={(clock) => void save({ ...siteSync, clock })} />
				</div>
			)}
			{siteSync && <span className="text-sm text-ink-300">{siteSyncText(siteSync, sites)}</span>}
			{error && <Notice warning>{error}</Notice>}
		</div>
	)
}
