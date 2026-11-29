import type { FocuserBacklashConfig, FocuserBacklashMode, FocuserState } from 'api'
import { useEffect, useState } from 'react'
import { useSnapshot } from 'valtio'
import { formatSentence } from '../../format'
import { Actions } from '../../ui/Actions'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Checkbox'
import { DataRow } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { NumberInput } from '../../ui/NumberInput'
import { Select } from '../../ui/Select'
import { editFocuserBacklash, type FocuserBacklashDraft, focuserBacklashKey, focuserBacklashRuntime, loadFocuserBacklash, saveFocuserBacklash } from '../focuserBacklash'
import { CollapsedSection } from '../parts'

// Backlash compensation of a focuser, in a section closed by default that opens by itself while the compensation
// conflicts with the driver's own: whether it is enabled, its mode and its amounts in steps, edited as a draft and
// applied at once. The server applies the saved compensation to every positioning move of the
// focuser, from any tool; a move in progress keeps the settings it started with.

// Compensation modes in display order.
const MODES: readonly FocuserBacklashMode[] = ['OVERSHOOT', 'ABSOLUTE']

// Display name of each mode.
const MODE_LABELS: Readonly<Record<FocuserBacklashMode, string>> = { OVERSHOOT: 'Overshoot', ABSOLUTE: 'Absolute' }

// Outcome of the last apply shown under the form.
type ApplyStatus = { readonly status: 'idle' | 'saving' | 'conflict' } | { readonly status: 'error'; readonly error: string }

export interface FocuserBacklashProps {
	// State of the focuser on the watched connection.
	readonly focuser: FocuserState
}

// Whether two compensations are the same.
function sameConfig(a: FocuserBacklashConfig, b: FocuserBacklashConfig) {
	return a.enabled === b.enabled && a.mode === b.mode && a.backlashIn === b.backlashIn && a.backlashOut === b.backlashOut
}

// Section with the backlash compensation of a focuser.
export function FocuserBacklash({ focuser }: FocuserBacklashProps) {
	const runtime = useSnapshot(focuserBacklashRuntime)
	const { connectionId, id } = focuser
	const key = focuserBacklashKey(connectionId, id)
	const backlash = runtime.states[key]
	const loadError = runtime.errors[key]
	const [draft, setDraft] = useState<FocuserBacklashDraft>()
	const [apply, setApply] = useState<ApplyStatus>({ status: 'idle' })

	useEffect(() => {
		setDraft(undefined)
		setApply({ status: 'idle' })
		void loadFocuserBacklash(focuserBacklashRuntime, connectionId, id)
	}, [connectionId, id])

	if (!backlash)
		return (
			<CollapsedSection title="Backlash Compensation" summary={loadError ? 'Not loaded' : 'Loading…'}>
				{loadError ? <Notice error>{formatSentence(loadError)}</Notice> : <Notice>Loading…</Notice>}
			</CollapsedSection>
		)

	const saved = backlash.config
	const edited = draft?.config ?? saved
	const dirty = !sameConfig(edited, saved)
	const supported = focuser.canAbsoluteMove
	const status = !supported ? 'Unsupported' : saved.enabled ? `Enabled (${MODE_LABELS[saved.mode]})` : 'Disabled'
	// Both compensations at once make the server refuse compensated moves, which deserves to be seen without opening.
	const driverConflict = focuser.backlashEnabled && saved.enabled

	function edit(patch: Partial<FocuserBacklashConfig>) {
		setDraft(editFocuserBacklash(draft, backlash, patch))
		if (apply.status !== 'saving') setApply({ status: 'idle' })
	}

	async function save() {
		setApply({ status: 'saving' })
		const result = await saveFocuserBacklash(focuserBacklashRuntime, connectionId, id, edited, draft?.revision ?? backlash.revision)
		if (result.status !== 'error') setDraft(undefined)
		setApply(result.status === 'saved' ? { status: 'idle' } : result)
	}

	return (
		<CollapsedSection title="Backlash Compensation" summary={driverConflict ? 'Conflicts with the driver' : status} open={driverConflict || undefined}>
			<DataRow label="Status">{status}</DataRow>
			{saved.enabled && saved.mode === 'ABSOLUTE' && backlash.offset !== 0 && <DataRow label="Offset">{`${backlash.offset} steps`}</DataRow>}
			{!supported && <Notice>This focuser cannot move to a position, so its moves cannot be compensated.</Notice>}
			<Checkbox label="Enabled" checked={edited.enabled} disabled={apply.status === 'saving'} onChange={(enabled) => edit({ enabled })} />
			<Select label="Mode" options={MODES} value={edited.mode} format={(mode) => MODE_LABELS[mode]} disabled={apply.status === 'saving'} onChange={(mode) => edit({ mode })} />
			<div className="flex gap-2">
				<NumberInput className="min-w-0 flex-1" label="Backlash IN" value={edited.backlashIn} min={0} step={1} suffix="steps" disabled={apply.status === 'saving'} onChange={(backlashIn) => edit({ backlashIn })} />
				<NumberInput className="min-w-0 flex-1" label="Backlash OUT" value={edited.backlashOut} min={0} step={1} suffix="steps" disabled={apply.status === 'saving'} onChange={(backlashOut) => edit({ backlashOut })} />
			</div>
			<Actions>
				<Button disabled={!dirty || apply.status === 'saving'} title={apply.status === 'saving' ? 'Saving the compensation' : dirty ? undefined : 'Change a setting first'} onClick={() => void save()}>
					Apply Configuration
				</Button>
				{dirty && (
					<Button variant="secondary" disabled={apply.status === 'saving'} onClick={() => setDraft(undefined)}>
						Discard
					</Button>
				)}
			</Actions>
			{dirty && <Notice>{focuser.moving ? 'Unsaved changes. The move in progress keeps the applied settings.' : 'Unsaved changes. Moves use the applied settings.'}</Notice>}
			{apply.status === 'conflict' && <Notice error>Another tab changed these settings; the form shows them now.</Notice>}
			{apply.status === 'error' && <Notice error>{formatSentence(`Save failed: ${apply.error}`)}</Notice>}
			{focuser.backlashEnabled &&
				(driverConflict ? <Notice error>{`The driver compensates the backlash itself (${focuser.backlash.value} steps), so compensated moves are refused. Turn one of them off.`}</Notice> : <Notice>{`The driver compensates the backlash itself (${focuser.backlash.value} steps).`}</Notice>)}
			<Notice>Backlash compensation is applied automatically to supported focuser positioning commands across Nebulosa.</Notice>
		</CollapsedSection>
	)
}
