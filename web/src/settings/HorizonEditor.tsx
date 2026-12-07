import { useRef, useState } from 'react'
import { parseHorizon } from '../location/horizon'
import { Actions } from '../ui/Actions'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { Notice } from '../ui/Notice'
import { TextInput } from '../ui/TextInput'

// Local horizon of an observing site in its editor: the points of the obstructions seen from it, an azimuth and the
// altitude the sky is open at there, in degrees, typed as rows or imported from a horizon file (one "azimuth altitude"
// per line, the form of the .hrz files of N.I.N.A.). The rows belong to the draft of the site, which only Save writes;
// between points the horizon is interpolated linearly in azimuth, around the circle.

// One point of the horizon as typed.
export interface HorizonRow {
	readonly azimuth: string
	readonly altitude: string
}

export interface HorizonEditorProps {
	// Rows of the draft.
	readonly rows: readonly HorizonRow[]
	// Replaces the rows of the draft.
	readonly onChange: (rows: readonly HorizonRow[]) => void
	// Problem of the rows, shown under them.
	readonly problem?: string
}

// Points of the horizon of a site, with Add Point, Import, and Clear.
export function HorizonEditor({ rows, onChange, problem }: HorizonEditorProps) {
	const input = useRef<HTMLInputElement>(null)
	const [importError, setImportError] = useState<string>()

	// Replaces the rows with the points of a horizon file.
	async function importFile(file: File) {
		const parsed = parseHorizon(await file.text())

		if (!parsed.ok) {
			setImportError(`${file.name}: ${parsed.error}.`)
			return
		}

		setImportError(undefined)
		onChange(parsed.points.map(({ azimuth, altitude }) => ({ azimuth: `${azimuth}`, altitude: `${altitude}` })))
	}

	// Changes one field of a row.
	function edit(index: number, patch: Partial<HorizonRow>) {
		onChange(rows.map((row, at) => (at === index ? { ...row, ...patch } : row)))
	}

	return (
		<div className="flex flex-col gap-2">
			{rows.length > 0 ? (
				<div className="grid max-h-72 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 overflow-y-auto">
					<span className="text-xs leading-4 text-ink-300">Azimuth</span>
					<span className="text-xs leading-4 text-ink-300">Altitude</span>
					<span />
					{rows.map((row, index) => (
						<HorizonPointRow key={index} row={row} index={index} onEdit={edit} onRemove={() => onChange(rows.filter((_, at) => at !== index))} />
					))}
				</div>
			) : (
				<Notice>No horizon: the sky is open down to 0° all around.</Notice>
			)}
			{problem && <Notice error>{problem}</Notice>}
			{importError && <Notice error>{importError}</Notice>}
			<input
				ref={input}
				type="file"
				accept=".hrz,.txt,.csv,text/plain"
				className="hidden"
				onChange={(event) => {
					const file = event.target.files?.[0]
					event.target.value = ''
					if (file) void importFile(file)
				}}
			/>
			<Actions>
				<Button variant="secondary" onClick={() => onChange([...rows, { azimuth: '', altitude: '' }])}>
					Add Point
				</Button>
				<Button variant="secondary" onClick={() => input.current?.click()}>
					Import…
				</Button>
				<Button variant="secondary" disabled={rows.length === 0} onClick={() => onChange([])}>
					Clear
				</Button>
			</Actions>
			<Notice>Azimuths from north through east and the altitude the sky is open at there, in degrees, joined in straight lines around the circle. The mounts at this site keep above it, and the Sky and the Observing Planner draw it.</Notice>
		</div>
	)
}

interface HorizonPointRowProps {
	readonly row: HorizonRow
	readonly index: number
	readonly onEdit: (index: number, patch: Partial<HorizonRow>) => void
	readonly onRemove: () => void
}

// Fields of one point of the horizon, with its removal.
function HorizonPointRow({ row, index, onEdit, onRemove }: HorizonPointRowProps) {
	return (
		<>
			<TextInput suffix="°" inputMode="decimal" value={row.azimuth} onChange={(e) => onEdit(index, { azimuth: e.target.value })} />
			<TextInput suffix="°" inputMode="decimal" value={row.altitude} onChange={(e) => onEdit(index, { altitude: e.target.value })} />
			<IconButton icon="trash" label={`Remove point ${index + 1}`} onClick={onRemove} />
		</>
	)
}
