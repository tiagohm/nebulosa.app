import type { TrainedFlat } from 'api'
import { useEffect } from 'react'
import { useSnapshot } from 'valtio'
import { formatExposureTime, formatSentence } from '../format'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { Button } from '../ui/Button'
import { Notice } from '../ui/Notice'
import { Cell, Row, Table } from '../ui/Table'
import { forgetTrainedFlat, loadTrainedFlats, trainedFlatState } from './trainedflats'

// Trained values section of the Flat Wizard panel: what the wizard found for each configuration of the camera (filter,
// binning, gain, offset, readout mode, and the brightness or exposure that stayed fixed), which the next session through it
// starts its search at, with a way to forget one so its configuration searches from the form again. The values are kept by
// the equipment of the camera on the server; this section reads them when shown and follows their changes.

export interface TrainedFlatsSectionProps {
	// Equipment of the camera; undefined while it resolves to none.
	readonly cameraId?: string
	// Whether the next session starts at the trained values.
	readonly used: boolean
}

// Words of what stayed fixed and what was found by a trained value.
function valueText({ search, fixed, found }: TrainedFlat) {
	return search === 'brightness' ? `brightness ${found} at ${fixed === undefined ? '?' : formatExposureTime(fixed)}` : `${formatExposureTime(found)}${fixed === undefined ? '' : ` at brightness ${fixed}`}`
}

// Trained flat values of a camera.
export function TrainedFlatsSection({ cameraId, used }: TrainedFlatsSectionProps) {
	const state = useSnapshot(trainedFlatState)
	const values = cameraId === undefined ? undefined : state.values[cameraId]
	const error = cameraId === undefined ? undefined : state.errors[cameraId]

	useEffect(() => {
		if (cameraId !== undefined) void loadTrainedFlats(trainedFlatState, cameraId)
	}, [cameraId])

	return (
		<CollapsibleSection id="images.flat-wizard.trained" title="Trained Values" summary={values ? `${values.length} ${values.length === 1 ? 'value' : 'values'}` : undefined} defaultOpen={false}>
			{values && values.length > 0 ? (
				<Table columns={['Filter', 'Bin', 'Gain', 'Found', '']} className="max-h-72">
					{values.map((value) => (
						<Row key={value.trainedId} title={`Offset ${value.offset}${value.readoutMode ? ` · ${value.readoutMode}` : ''} · ${Math.round(value.level)} ADU`}>
							<Cell>{value.filterName}</Cell>
							<Cell>{`${value.binX}×${value.binY}`}</Cell>
							<Cell>{value.gain}</Cell>
							<Cell>{valueText(value)}</Cell>
							<Cell>
								<Button variant="secondary" disabled={state.pending[value.trainedId]} onClick={() => void forgetTrainedFlat(trainedFlatState, value)}>
									Forget
								</Button>
							</Cell>
						</Row>
					))}
				</Table>
			) : (
				values && <Notice>No configuration of this camera was trained yet: each filter that completes trains its own.</Notice>
			)}
			<Notice>{used ? 'A filter starts its search at the value trained for its configuration; when that first frame lands in the target, no search is needed.' : 'The next session searches every filter from the form, and trains its configurations again.'}</Notice>
			{error && <Notice error>{formatSentence(error)}</Notice>}
		</CollapsibleSection>
	)
}
