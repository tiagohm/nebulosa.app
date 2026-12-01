import type { OnlineServiceState } from 'api'
import { useEffect, useState } from 'react'
import { useSnapshot } from 'valtio'
import { formatSentence } from '../format'
import { navigate, routeState, setLeaveGuard } from '../shell/route'
import { useMediaQuery, WIDE_SCREEN } from '../shell/useMediaQuery'
import { EmptyState } from '../shell/WorkspaceLayout'
import { Button } from '../ui/Button'
import { List, ListItem } from '../ui/List'
import { Modal, ModalActions } from '../ui/Modal'
import { Notice } from '../ui/Notice'
import { Select } from '../ui/Select'
import { TONE_TEXT } from '../ui/StatusBadge'
import { OnlineServiceDetail } from './OnlineServiceDetail'
import { displayOf, ONLINE_SERVICE_DISPLAYS, onlineServicesState, refreshOnlineServices } from './onlineservices'

// Online Services section of the Settings page: the services the server queries, each with its state and whether it is
// asked at a custom URL, and the settings of the one shown. The service shown is part of the URL; without one, the
// first service is shown. Leaving a service with unsaved changes, for another service, another section, or another
// workspace, asks before discarding them. Opening the section or selecting a service never asks or saves anything.

export interface OnlineServicesSettingsProps {
	// Id of the service shown, from the route; absent shows the first one.
	readonly service?: string
}

interface OnlineServiceListProps {
	// Services of the server.
	readonly services: readonly OnlineServiceState[]
	// Id of the service shown, if any.
	readonly selected?: string
	// Shows a service.
	readonly onSelect: (id: string) => void
}

// Header action of the section: fetches the services and their states again.
export function OnlineServicesActions() {
	const { loading } = useSnapshot(onlineServicesState)

	return (
		<Button variant="secondary" disabled={loading} title={loading ? 'Loading the online services…' : 'Fetch the online services and their states from the server again'} onClick={() => void refreshOnlineServices(onlineServicesState)}>
			Reload
		</Button>
	)
}

// List of the services, for wide screens: the state leads the line under the name, then the custom URL when set.
function OnlineServicesSidebar({ services, selected, onSelect }: OnlineServiceListProps) {
	return (
		<aside className="flex w-80 flex-none flex-col border-r border-line-100 bg-base-000">
			<List emptyText="No online services." className="min-h-0 flex-1 overflow-y-auto p-2">
				{services.map((service) => {
					const display = ONLINE_SERVICE_DISPLAYS[displayOf(service)]
					const description = (
						<>
							<span className={TONE_TEXT[display.tone]} title={display.hint}>
								{display.label}
							</span>
							{service.config.url ? ' · Custom URL' : ''}
						</>
					)
					return <ListItem opens key={service.id} title={service.name} description={description} selected={service.id === selected} onClick={() => onSelect(service.id)} />
				})}
			</List>
		</aside>
	)
}

// Select of the services, for narrow screens.
function OnlineServicesSelect({ services, selected, onSelect }: OnlineServiceListProps) {
	return (
		<div className="flex-none border-b border-line-100 p-3">
			<Select options={services.map((service) => service.id)} value={selected ?? ''} format={(id) => services.find((e) => e.id === id)?.name ?? id} title="Online service shown" onChange={onSelect} />
		</div>
	)
}

// Content of the Online Services section.
export function OnlineServicesSettings({ service }: OnlineServicesSettingsProps) {
	const { services, loading, loadError } = useSnapshot(onlineServicesState)
	const wide = useMediaQuery(WIDE_SCREEN)
	const [dirty, setDirty] = useState(false)
	// Navigation held by the leave guard until the person discards the changes or keeps editing.
	const [pending, setPending] = useState<() => void>()
	const selected = service ? services.find((entry) => entry.id === service) : services[0]

	// Holds every navigation away from the service while its changes are unsaved.
	useEffect(() => {
		if (!dirty) return undefined
		return setLeaveGuard((proceed) => {
			setPending(() => proceed)
			return false
		})
	}, [dirty])

	function select(id: string) {
		if (id !== selected?.id) navigate(routeState, { workspace: 'settings', section: 'online-services', service: id })
	}

	function discard() {
		const proceed = pending
		setPending(undefined)
		setDirty(false)
		proceed?.()
	}

	function body() {
		if (services.length === 0) return <EmptyState title={loading ? 'Loading online services…' : 'No online services'} description={loading ? undefined : 'The server reported no online service.'} />

		const detail = selected ? <OnlineServiceDetail key={selected.id} service={selected} onDirtyChange={setDirty} /> : <EmptyState title="Online service not found" description="The server does not query this online service." />

		return wide ? (
			<div className="flex min-h-0 flex-1">
				<OnlineServicesSidebar services={services} selected={selected?.id} onSelect={select} />
				{detail}
			</div>
		) : (
			<div className="flex min-h-0 flex-1 flex-col">
				<OnlineServicesSelect services={services} selected={selected?.id} onSelect={select} />
				{detail}
			</div>
		)
	}

	return (
		<>
			{loadError && (
				<div className="flex-none border-b border-line-100 px-4 py-2">
					<Notice error>{formatSentence(`The online services could not be loaded: ${loadError}`)}</Notice>
				</div>
			)}
			<div className="relative flex min-h-0 flex-1 flex-col">{body()}</div>
			<Modal open={pending !== undefined} onClose={() => setPending(undefined)} title="Discard unsaved changes?" className="max-w-md">
				<p className="m-0 text-sm leading-5 text-ink-200">The changes to {selected?.name} were not saved. Leaving them discards them.</p>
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
