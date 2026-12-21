import { type KeyboardEvent, useState } from 'react'
import { useSnapshot } from 'valtio'
import { type DeviceView, summaryKey } from '../equipment/equipment'
import { deviceBusy, operationsState } from '../operations'
import { deviceFailure } from '../shell/statusbar/selectors'
import { List, ListItem } from '../ui/List'
import { Select } from '../ui/Select'
import { TextInput } from '../ui/TextInput'
import { controlRuntime } from './control'
import { type DeviceGroup, groupActivity, groupTypes, searchGroups } from './groups'
import { TONE_COLORS } from './parts'

// Device list of the Devices tab of Equipment: every physical device of the profile's open connections, once, with its
// type and what it reports doing, under the name of its connection when there are several, searchable by name or type;
// ArrowDown in the search moves into the list. Wide screens show
// it as a sidebar, the activity on the line under the name so names keep the whole row; narrow ones show a select
// instead, whose entries name the activity before the type so a cut entry still says it. Selecting a device only shows
// it: nothing is connected or commanded.

export interface DeviceListProps {
	// Physical devices of the connections, grouped by connection.
	readonly groups: readonly DeviceGroup[]
	// Name of each open connection, by server connection id; the devices are listed under it when there are several.
	readonly connectionNames: Readonly<Record<string, string>>
	// Device runtime of the connections, for pending connect requests and connect failures.
	readonly runtime: DeviceView
	// Group shown, if any.
	readonly selected?: DeviceGroup
	// Shows a group.
	readonly onSelect: (group: DeviceGroup) => void
}

// Returns the activity of a group, from the states, operations, requests, and failures of its interfaces: a refused or
// failed command marks it as an error as a connect failure does, the failures the status bar counts (deviceFailure).
export function useActivity(runtime: DeviceView) {
	const control = useSnapshot(controlRuntime)
	const operations = useSnapshot(operationsState)

	return (group: DeviceGroup) => {
		// The writes of INDI properties name the physical device when no interface manages it.
		const busy = group.devices.some((device) => deviceBusy(operations, device.connectionId, device.id)) || (group.indi !== undefined && deviceBusy(operations, group.indi.connectionId, group.hardwareId))
		const error = group.devices.map((device) => deviceFailure(device, runtime.errors, control)).find(Boolean)
		return groupActivity(group, control.states, busy, group.primary && runtime.pending[summaryKey(group.primary)], error)
	}
}

// Moves the focus from the search into the list on ArrowDown, to its first device.
function enterList(event: KeyboardEvent<HTMLInputElement>) {
	if (event.key !== 'ArrowDown') return
	const first = event.currentTarget.closest('aside')?.querySelector<HTMLButtonElement>('li button')
	if (!first) return
	event.preventDefault()
	first.focus()
}

// Searchable list of the devices, for wide screens.
export function DeviceSidebar({ groups, connectionNames, runtime, selected, onSelect }: DeviceListProps) {
	const [query, setQuery] = useState('')
	const activityOf = useActivity(runtime)
	const shown = searchGroups(groups, query)
	const headed = Object.keys(connectionNames).length > 1

	return (
		<aside className="flex w-80 flex-none flex-col border-r border-line-100 bg-base-000">
			<div className="flex-none p-3">
				<TextInput placeholder="Search devices" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={enterList} />
			</div>
			<List emptyText={query ? 'No device matches the search.' : 'No devices.'} className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
				{shown.flatMap((group, index) => {
					const activity = activityOf(group)
					const heading =
						headed && group.connectionId !== shown[index - 1]?.connectionId ? (
							<li key={`connection:${group.connectionId}`} className="truncate px-2 pt-3 pb-1 text-xs font-semibold text-ink-300 first:pt-0">
								{connectionNames[group.connectionId] ?? 'Connection'}
							</li>
						) : undefined

					const description = (
						<>
							{groupTypes(group)} · <span className={TONE_COLORS[activity.tone]}>{activity.label}</span>
						</>
					)

					const item = <ListItem opens key={group.hardwareId} title={group.name} description={description} selected={group === selected} onClick={() => onSelect(group)} />
					return heading ? [heading, item] : [item]
				})}
			</List>
		</aside>
	)
}

// Value of the select when no device is shown.
const NONE = ''

// Select of the devices, for narrow screens.
export function DeviceSelect({ groups, connectionNames, runtime, selected, onSelect }: DeviceListProps) {
	const activityOf = useActivity(runtime)
	const options = [NONE, ...groups.map((group) => group.id)]
	const named = Object.keys(connectionNames).length > 1

	function format(id: string) {
		const group = groups.find((g) => g.id === id)
		return group ? [group.name, activityOf(group).label, groupTypes(group), named && connectionNames[group.connectionId]].filter(Boolean).join(' · ') : 'Select a device'
	}

	return (
		<div className="flex-none border-b border-line-100 p-3">
			<Select
				options={options}
				value={selected?.id ?? NONE}
				format={format}
				onChange={(id) => {
					const group = groups.find((g) => g.id === id)
					if (group) onSelect(group)
				}}
			/>
		</div>
	)
}
