import type { OnlineServiceConfig, OnlineServiceHost, OnlineServiceState } from 'api'
import { useEffect, useState } from 'react'
import { formatSentence, formatZonedDateTime } from '../format'
import { useActiveTimeZone } from '../location/useLocation'
import { PanelSection } from '../shell/ContextualPanel'
import { Actions } from '../ui/Actions'
import { Button } from '../ui/Button'
import { Notice } from '../ui/Notice'
import { StatusBadge, type StatusTone } from '../ui/StatusBadge'
import { TextInput } from '../ui/TextInput'
import { displayOf, HOST_STATUS_LABELS, ONLINE_SERVICE_DISPLAYS, onlineServicesState, sameConfig, saveOnlineService, URL_KIND_HINTS } from './onlineservices'

// Settings of one online service: what the server asks it for, the hosts it is asked at in order with how each one last
// answered, and its custom URL, edited as a local draft that only Save sends to the server. A custom URL replaces the
// built-in hosts and their mirrors, so the service is asked there alone; clearing it restores them. Nothing here asks the
// service: the state of a host comes from the requests the server made since it started. Saved settings changed by
// another tab replace an unchanged draft; an edited draft is kept and its save is refused until it is reloaded.

export interface OnlineServiceDetailProps {
	// Service shown, as the server reports it.
	readonly service: OnlineServiceState
	// Reports whether the draft differs from the saved settings.
	readonly onDirtyChange: (dirty: boolean) => void
}

// Saved settings a draft was edited from.
interface Base {
	// Revision of the saved settings.
	readonly revision: number
	// Saved settings.
	readonly config: OnlineServiceConfig
}

// Tone of each status of a host.
const HOST_TONES: Readonly<Record<OnlineServiceHost['status'], StatusTone>> = { ok: 'success', failed: 'danger', unknown: 'muted' }

// One host of the service: its URL, its state, and why it last failed.
function HostRow({ host, timeZone }: { readonly host: OnlineServiceHost; readonly timeZone: string }) {
	return (
		<li className="flex flex-col gap-1 border-b border-line-100 py-2 last:border-b-0">
			<div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
				<span className="min-w-0 font-mono text-xs leading-5 break-all text-ink-100">{host.url}</span>
				<StatusBadge tone={HOST_TONES[host.status]} label={HOST_STATUS_LABELS[host.status]} />
			</div>
			{host.status === 'failed' && host.lastFailureAt !== undefined && (
				<span className="text-xs leading-4 text-ink-300">
					Failed at {formatZonedDateTime(host.lastFailureAt, timeZone)}
					{host.lastError ? `: ${host.lastError}` : ''}
				</span>
			)}
		</li>
	)
}

// Settings of an online service.
export function OnlineServiceDetail({ service, onDirtyChange }: OnlineServiceDetailProps) {
	const timeZone = useActiveTimeZone()
	const [base, setBase] = useState<Base>({ revision: service.revision, config: service.config })
	const [draft, setDraft] = useState<OnlineServiceConfig>(service.config)
	const [saving, setSaving] = useState(false)
	const [error, setError] = useState<string>()
	const dirty = !sameConfig(draft, base.config)

	// Follows settings saved elsewhere while the draft is unchanged, or already has their values.
	if (service.revision !== base.revision && (!dirty || sameConfig(draft, service.config))) {
		setBase({ revision: service.revision, config: service.config })
		setDraft(service.config)
	}

	useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange])
	// An editor that goes away leaves no unsaved changes behind.
	useEffect(() => () => onDirtyChange(false), [onDirtyChange])

	const outdated = service.revision !== base.revision
	const display = ONLINE_SERVICE_DISPLAYS[displayOf(service)]
	const custom = service.config.url !== undefined
	// Why Save cannot be pressed, for its tooltip.
	const saveReason = outdated ? 'Reload the settings saved elsewhere first' : saving ? 'Saving…' : !dirty ? 'No changes to save' : undefined

	function reload() {
		setBase({ revision: service.revision, config: service.config })
		setDraft(service.config)
		setError(undefined)
	}

	async function save(config: OnlineServiceConfig = draft) {
		setSaving(true)
		setError(undefined)
		const result = await saveOnlineService(onlineServicesState, service.id, config, base.revision)
		setSaving(false)

		if (result.status === 'saved') {
			setBase({ revision: result.service.revision, config: result.service.config })
			setDraft(result.service.config)
		} else if (result.status === 'error') {
			setError(result.error)
		}
	}

	return (
		<div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
			<div className="max-w-xl">
				<header className="flex flex-col gap-1 border-b border-line-100 px-4 py-3">
					<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
						<h2 className="m-0 min-w-0 flex-1 truncate leading-6 font-medium text-ink-100">{service.name}</h2>
						<StatusBadge tone={display.tone} label={display.label} title={display.hint} />
					</div>
					<Notice>
						{service.use} Run by {service.owner}.
					</Notice>
				</header>
				{outdated && (
					<div className="flex flex-wrap items-center gap-3 border-b border-line-100 px-4 py-2">
						<Notice error>These settings were saved elsewhere since you started editing. Reload them to continue; your changes will be discarded.</Notice>
						<Button variant="secondary" onClick={reload}>
							Reload
						</Button>
					</div>
				)}
				<PanelSection title="Hosts">
					<ul className="m-0 flex list-none flex-col p-0">
						{service.hosts.map((host) => (
							<HostRow key={host.url} host={host} timeZone={timeZone} />
						))}
					</ul>
					<Notice>
						{custom
							? 'The custom URL is the only host asked. The state of a host comes from the requests the server made since it started.'
							: service.urls.length > 1
								? 'The hosts are asked in this order until one answers; a host that failed in the last minute is asked last. The state of a host comes from the requests the server made since it started.'
								: 'The state of the host comes from the requests the server made since it started.'}
					</Notice>
				</PanelSection>
				<PanelSection title="Configuration">
					<TextInput label="Custom URL" placeholder={service.urls[0]} value={draft.url ?? ''} onChange={(e) => setDraft({ url: e.target.value })} />
					<Notice>{URL_KIND_HINTS[service.urlKind]} While set, it replaces the built-in hosts and their mirrors; empty, they are asked again.</Notice>
					<Actions>
						<Button disabled={saveReason !== undefined} title={saveReason} onClick={() => void save()}>
							{saving ? 'Saving…' : 'Save'}
						</Button>
						{dirty && (
							<Button variant="secondary" disabled={saving} onClick={() => setDraft(base.config)}>
								Reset
							</Button>
						)}
						{!dirty && custom && (
							<Button variant="secondary" disabled={saving || outdated} onClick={() => void save({})}>
								Use Built-in Hosts
							</Button>
						)}
						{dirty && <span className="text-xs text-warning">Unsaved Changes</span>}
					</Actions>
					{error && <Notice error>{formatSentence(error)}</Notice>}
				</PanelSection>
			</div>
		</div>
	)
}
