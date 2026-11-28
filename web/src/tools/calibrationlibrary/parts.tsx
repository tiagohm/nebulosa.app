import type { Evidenced } from 'api'
import { imagesState, openImage } from '../../images/images'
import { navigate, routeState } from '../../shell/route'
import { DataRow } from '../../ui/DataRow'
import { EVIDENCE_LABELS } from './library'

// Parts shared by the Calibration Library and Image Stacking, which read the same evidenced metadata and open the same
// files of the server: a row of a value with how it is known, and the opening of a file in Images.

export interface EvidencedReadoutProps<T extends string | number> {
	// Name of the value.
	readonly label: string
	// The value and how it is known.
	readonly value: Evidenced<T>
	// Text of the value; String by default.
	readonly format?: (value: T) => string
}

// Row of a value with how it is known, or Unknown when no source gives it.
export function EvidencedReadout<T extends string | number>({ label, value, format = String }: EvidencedReadoutProps<T>) {
	return <DataRow label={label}>{value.value === undefined ? 'Unknown' : `${format(value.value)} · ${EVIDENCE_LABELS[value.evidence]}`}</DataRow>
}

// Opens a file of the server in Images and shows the workspace.
export function openInImages(path: string) {
	void openImage(imagesState, path)
	navigate(routeState, { workspace: 'images' })
}
