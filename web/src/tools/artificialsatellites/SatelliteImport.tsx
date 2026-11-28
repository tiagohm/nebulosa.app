import { cn } from 'cn'
import { useSnapshot } from 'valtio'
import { formatSentence } from '../../format'
import { Button } from '../../ui/Button'
import { inputClassName } from '../../ui/Field'
import { Notice } from '../../ui/Notice'
import { artificialSatellitesState, importSatelliteElements } from './artificialsatellites'

// Import of element sets typed or pasted, the content of the Import Elements popover of the workspace actions. The text
// and the outcome are kept in the tool's state, so closing the popover loses neither.

// Import of element sets.
export function SatelliteImport() {
	const { importText, importing, importResult, importError } = useSnapshot(artificialSatellitesState)

	return (
		<div className="flex w-90 max-w-full flex-col gap-2">
			<span className="m-0 text-xs leading-4 text-ink-200">OMM JSON, or TLE sets:</span>
			<textarea className={cn(inputClassName, 'h-40 resize-y py-2 font-mono text-xs')} placeholder={'ISS (ZARYA)\n1 25544U 98067A …\n2 25544  51.6415 …'} value={importText} onChange={(event) => (artificialSatellitesState.importText = event.target.value)} />
			<Button className="self-start" disabled={importing || !importText.trim()} onClick={() => void importSatelliteElements(artificialSatellitesState)}>
				Import
			</Button>
			{importError && <Notice error>{formatSentence(importError)}</Notice>}
			{importResult && (
				<Notice>
					{importResult.imported.length} imported{importResult.imported.length > 0 ? `: ${importResult.imported.map((entry) => entry.name).join(', ')}` : ''}.
					{importResult.rejected.length > 0 && ` ${importResult.rejected.length} left out (${importResult.rejected.map((entry) => `${entry.noradId ?? `#${entry.index + 1}`}: ${entry.error}`).join(', ')}).`} Imported elements are used for their satellites until you choose GP elements again.
				</Notice>
			)}
		</div>
	)
}
