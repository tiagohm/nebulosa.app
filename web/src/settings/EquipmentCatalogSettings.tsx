import type { CatalogCameraFields } from 'api'
import { useEffect, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { calibrationLibraryRuntime } from '../calibrationlibrary/calibrationlibrary'
import { cameraBindingsState, type CatalogCamera, catalogState } from '../equipment/catalog'
import { formatPixelSize } from '../format'
import { navigate, routeState, setLeaveGuard } from '../shell/route'
import { useMediaQuery, WIDE_SCREEN } from '../shell/useMediaQuery'
import { EmptyState } from '../shell/WorkspaceLayout'
import { Button } from '../ui/Button'
import { List, ListItem } from '../ui/List'
import { Modal, ModalActions } from '../ui/Modal'
import { Select } from '../ui/Select'
import { CatalogCameraEditor, cameraUsageText } from './CatalogCameraEditor'

// Equipment Catalog section of the Settings page: the physical cameras calibration frames and masters are recorded
// against, one catalog shared by every profile, tab, and browser, and the editor of the one shown. Each camera device is
// bound to a camera in the Equipment Setup. The camera shown is part of the URL; without one, the first camera is shown.
// The list shows the archived cameras last. Leaving a camera or a new one with unsaved changes, for another camera,
// another section, or another workspace, asks before discarding them. Nothing here commands a device.

export interface EquipmentCatalogSettingsProps {
	// Id of the camera shown, from the route; absent shows the first one.
	readonly item?: string
}

// What the editor shows: a saved camera, a new one being created, or the first one of the list.
type Shown = { readonly kind: 'item'; readonly id: string } | { readonly kind: 'new' } | { readonly kind: 'list' }

// One item of the list of the catalog.
interface CatalogItem {
	// Id of the camera.
	readonly id: string
	// Name shown as its title.
	readonly name: string
	// What it declares.
	readonly description: string
	// Its use, on its own line under the description.
	readonly meta: string
	// Whether it is archived, which lists it last.
	readonly archived: boolean
}

// Content of the Equipment Catalog section.
export function EquipmentCatalogSettings({ item }: EquipmentCatalogSettingsProps) {
	const { cameras } = useSnapshot(catalogState)
	const wide = useMediaQuery(WIDE_SCREEN)
	const [creating, setCreating] = useState(false)
	const [dirty, setDirty] = useState(false)
	// Step held until the person discards the unsaved changes or keeps editing.
	const [pending, setPending] = useState<() => void>()
	// Removes the leave guard of the unsaved changes; absent while there are none.
	const unguard = useRef<() => void>(undefined)
	const listed = listOrder(cameras)
	const selectedId = item !== undefined ? listed.find((entry) => entry.id === item)?.id : listed[0]?.id
	const camera = cameras.find((entry) => entry.id === selectedId)

	// Holds every navigation away from the item while its changes are unsaved.
	useEffect(() => {
		if (!dirty) return undefined
		const remove = setLeaveGuard((proceed) => {
			setPending(() => proceed)
			return false
		})
		unguard.current = remove
		return () => {
			remove()
			unguard.current = undefined
		}
	}, [dirty])

	// Drops the unsaved changes and their guard at once, so a navigation right after it is not held.
	function forget() {
		unguard.current?.()
		setDirty(false)
	}

	function show(next: Shown) {
		forget()
		setCreating(next.kind === 'new')
		if (next.kind === 'item') navigate(routeState, { workspace: 'settings', section: 'equipment-catalog', item: next.id })
		else navigate(routeState, { workspace: 'settings', section: 'equipment-catalog' })
	}

	function request(next: Shown) {
		if (next.kind === 'item' && !creating && next.id === selectedId) return
		if (next.kind === 'new' && creating) return
		if (next.kind === 'list') return

		if (dirty) setPending(() => () => show(next))
		else show(next)
	}

	function closed() {
		show({ kind: 'list' })
	}

	function saved(id: string) {
		if (creating) show({ kind: 'item', id })
		else forget()
	}

	function discard() {
		const proceed = pending
		setPending(undefined)
		forget()
		proceed?.()
	}

	function detail() {
		if (creating) return <CatalogCameraEditor key="new" onDirtyChange={setDirty} onSaved={(entry) => saved(entry.id)} onClosed={closed} />
		if (camera) return <CatalogCameraEditor key={camera.id} camera={camera} onDirtyChange={setDirty} onSaved={(entry) => saved(entry.id)} onClosed={closed} />
		if (cameras.length === 0) return <EmptyState title="No cameras in the catalog" description="Add the physical cameras you calibrate; each camera device is then bound to one of them in the Equipment Setup." action={<Button onClick={() => request({ kind: 'new' })}>Add Camera</Button>} />
		return <EmptyState title="Camera not found" description="It was deleted, or never saved." />
	}

	return (
		<>
			<div className={wide ? 'relative flex min-h-0 flex-1' : 'relative flex min-h-0 flex-1 flex-col'}>
				<CameraList cameras={cameras} selected={creating ? undefined : selectedId} onSelect={(id) => request({ kind: 'item', id })} onAdd={() => request({ kind: 'new' })} wide={wide} creating={creating} />
				{detail()}
			</div>
			<Modal open={pending !== undefined} onClose={() => setPending(undefined)} title="Discard unsaved changes?" className="max-w-md">
				<p className="m-0 text-sm leading-5 text-ink-200">The changes to {creating ? 'the new camera' : camera?.name} were not saved. Leaving them discards them.</p>
				<ModalActions>
					<Button variant="secondary" onClick={() => setPending(undefined)} data-autofocus>
						Keep Editing
					</Button>
					<Button variant="danger" onClick={discard}>
						Discard
					</Button>
				</ModalActions>
			</Modal>
		</>
	)
}

interface ItemListProps {
	// Items listed, in list order.
	readonly items: readonly CatalogItem[]
	// Id of the item shown, if any.
	readonly selected?: string
	// Shows an item.
	readonly onSelect: (id: string) => void
	// Starts a new item.
	readonly onAdd: () => void
	// Whether the list is a sidebar (wide screens) or a select (narrow ones).
	readonly wide: boolean
	// Label of the action that adds an item, such as Add Camera.
	readonly addLabel: string
	// Text of the select option of an item being created.
	readonly newText: string
	// Whether an item is being created, which shows the list even while there is none.
	readonly creating: boolean
}

// Returns the items in the order the list shows them: as the catalog keeps them, the archived ones last.
function listOrder<T extends { readonly archived: boolean }>(items: readonly T[]): readonly T[] {
	return [...items.filter((entry) => !entry.archived), ...items.filter((entry) => entry.archived)]
}

// Items of the catalog with the action that adds one: a sidebar on wide screens, a select on narrow ones, whose options
// name the archived items. Nothing is shown while there is no item and none is being created, since the empty detail
// offers the action that adds one.
function ItemList({ items, selected, onSelect, onAdd, wide, addLabel, newText, creating }: ItemListProps) {
	const ordered = listOrder(items)
	if (items.length === 0 && !creating) return null

	if (!wide) {
		return (
			<div className="flex flex-none items-center gap-2 border-b border-line-100 p-3">
				{items.length > 0 && (
					<Select
						className="min-w-0 flex-1"
						options={ordered.map((entry) => entry.id)}
						value={selected ?? ''}
						format={(id) => {
							const entry = items.find((candidate) => candidate.id === id)
							return entry ? (entry.archived ? `${entry.name} · Archived` : entry.name) : newText
						}}
						onChange={onSelect}
					/>
				)}
				<Button variant="secondary" className="flex-none" onClick={onAdd}>
					{addLabel}
				</Button>
			</div>
		)
	}

	return (
		<aside className="flex w-80 flex-none flex-col border-r border-line-100 bg-base-000">
			<List emptyText={newText} className="min-h-0 flex-1 overflow-y-auto p-2">
				{ordered.map((entry) => (
					<ListItem
						opens
						key={entry.id}
						title={entry.name}
						description={
							<span className="flex flex-col">
								<span>{entry.description}</span>
								<span className="text-ink-300 tabular-nums">{entry.meta}</span>
							</span>
						}
						selected={entry.id === selected}
						onClick={() => onSelect(entry.id)}
					/>
				))}
			</List>
			<div className="flex-none border-t border-line-100 p-2">
				<Button variant="secondary" className="w-full" onClick={onAdd}>
					{addLabel}
				</Button>
			</div>
		</aside>
	)
}

export interface CameraListProps extends Pick<ItemListProps, 'selected' | 'onSelect' | 'onAdd' | 'wide' | 'creating'> {
	// Cameras of the catalog, in list order.
	readonly cameras: readonly CatalogCamera[]
}

// Returns what the list says of a camera: its model and sensor.
function cameraDescription({ model, sensor }: Pick<CatalogCameraFields, 'model' | 'sensor'>) {
	const size = sensor && `${sensor.width} × ${sensor.height}${sensor.pixelSize === undefined ? '' : ` · ${formatPixelSize(sensor.pixelSize)}${sensor.bits ? ` · ${sensor.bits} bits` : ''}`}`
	return [model, size].filter(Boolean).join(' · ') || 'No model or sensor'
}

// Cameras of the catalog, with how many devices are bound to each and how much the library records against it.
function CameraList({ cameras, ...props }: CameraListProps) {
	const { bindings } = useSnapshot(cameraBindingsState)
	const { summary } = useSnapshot(calibrationLibraryRuntime)

	// Says how many devices are bound to a camera, and how much the library records against it, on its own line under the
	// description: beside the title it would leave the name too little width in the sidebar.
	function meta(camera: CatalogCamera) {
		if (camera.archived) return 'Archived'
		const bound = Object.values(bindings).filter((binding) => binding.cameraId === camera.id).length
		const usage = summary?.cameras.find((entry) => entry.cameraId === camera.id)
		return cameraUsageText(bound, usage?.frames ?? 0, usage?.masters ?? 0)
	}

	const items = cameras.map((camera) => ({ id: camera.id, name: camera.name, description: cameraDescription(camera), meta: meta(camera), archived: camera.archived }))
	return <ItemList items={items} addLabel="Add Camera" newText="New Camera" {...props} />
}
