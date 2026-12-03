import type { PlateSolution } from 'nebulosa/src/astrometry/solvers/platesolver'
import { useMemo, useState } from 'react'
import { useSnapshot } from 'valtio'
import { formatAngularSize, formatFixed, formatPixelPosition, formatSignedAngle, formatSignedDegrees, MISSING } from '../format'
import { isFraming } from '../framing/geometry'
import { isSetupFraming, type ResolvedFraming, useResolvedFramings } from '../framing/resolve'
import { type CoordinateStyle, formatDeclinationAs, formatPositionAngle, formatRightAscensionAs } from '../platesolving/coordinates'
import { type AstrometricMarker, type AstrometryTarget, catalogTarget, targetOffset, targetPosition } from '../platesolving/measurement'
import { imageCenter, plannedFrame } from '../platesolving/planned'
import { AngleField } from '../platesolving/PlateSolveControls'
import { wcsFrame } from '../platesolving/wcs'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { skyState } from '../sky/sky'
import { Actions } from '../ui/Actions'
import { Button } from '../ui/Button'
import { DataRow } from '../ui/DataRow'
import { Notice } from '../ui/Notice'
import { SegmentedControl } from '../ui/SegmentedControl'
import { Select } from '../ui/Select'
import { type ImageAstrometryState, imagesState, setAstrometryTarget, setPlannedFraming } from './images'

// Target Offset section of the Plate Solver panel: the offset of a target from the solved centre of the image shown,
// read only. The target is a marker of the image (located with the selected solution), a position typed in the frame
// of the solution, or the catalog object selected in Sky (its J2000 catalog position at epoch J2000.0, without proper
// motion). Solar-system bodies, minor bodies, constellations, and the mount cannot be targets: their position depends
// on the time and place of the observation, or is not a catalog position. The offset is computed again from whichever
// solution is selected; nothing is sent to a mount and the Sky selection is never changed. A saved framing can be planned
// over the image: its outline is drawn at the target, or at the solved centre without one, and its rotation compared
// with the position angle of the image top at the centre, wrapped to a half turn (the footprint) and to a whole turn (the
// camera); whether it fits in the image is said with its smallest margin. The framing is read by id from the catalog of
// framings, never copied, so one deleted or without a field reads as none.

// Sources of a target, in display order.
const SOURCES: readonly AstrometryTarget['source'][] = ['marker', 'manual', 'sky']

// Names of the sources of a target.
const SOURCE_LABELS: Readonly<Record<AstrometryTarget['source'], string>> = { marker: 'Marker', manual: 'Coordinates', sky: 'Sky' }

export interface TargetOffsetSectionProps {
	// Key of the document.
	readonly documentKey: string
	// Selected solution of its image; absent when it has none.
	readonly solution?: PlateSolution
	// Size of its image, in pixels.
	readonly image?: { readonly width: number; readonly height: number }
	// Measurements, markers, selection, and target of the document.
	readonly astrometry: ImageAstrometryState
	// How coordinates are written.
	readonly style: CoordinateStyle
}

// Target Offset of a document.
export function TargetOffsetSection({ documentKey, solution, image, astrometry, style }: TargetOffsetSectionProps) {
	const sky = useSnapshot(skyState)
	const { target, markers } = astrometry
	const [source, setSource] = useState<AstrometryTarget['source']>(target?.source ?? 'marker')
	const position = targetPosition(target, markers, solution)
	const values = solution && image && position && targetOffset(solution, image, position)
	const frame = solution ? wcsFrame(solution) : 'ICRS'
	const choose = (next?: AstrometryTarget) => setAstrometryTarget(imagesState, documentKey, next)
	const manual = target?.source === 'manual' ? target : undefined
	// Coordinates typed for a manual target, kept while only one of them is; the target is set once both are.
	const [typed, setTyped] = useState<{ readonly rightAscension?: number; readonly declination?: number }>(() => manual ?? {})

	function type(patch: { readonly rightAscension?: number; readonly declination?: number }) {
		const next = { ...typed, ...patch }
		setTyped(next)
		choose(next.rightAscension !== undefined && next.declination !== undefined ? { source: 'manual', rightAscension: next.rightAscension, declination: next.declination } : undefined)
	}
	const catalog = catalogTarget(sky.selection)

	return (
		<CollapsibleSection id="images.plate-solver.target-offset" title="Target Offset" summary={values ? formatAngularSize(values.offset.separation) : undefined}>
			<SegmentedControl label="Target" options={SOURCES} value={source} format={(option) => SOURCE_LABELS[option]} onChange={setSource} />
			{source === 'marker' &&
				(markers.length > 0 ? (
					<Select label="Marker" options={['', ...markers.map((marker) => marker.id)]} value={target?.source === 'marker' ? target.markerId : ''} format={(id) => (id ? markerName(markers, id) : 'None')} onChange={(id) => choose(id ? { source: 'marker', markerId: id } : undefined)} />
				) : (
					<Notice>No marker. Place one with the Marker mode or the context menu of the image.</Notice>
				))}
			{source === 'manual' && (
				<>
					<AngleField label={`RA (${frame})`} hour value={typed.rightAscension} placeholder="Such as 10h 45m 03s" onChange={(rightAscension) => type({ rightAscension })} />
					<AngleField label={`Dec (${frame})`} value={typed.declination} placeholder="Such as -59° 41′ 04″" onChange={(declination) => type({ declination })} />
				</>
			)}
			{source === 'sky' && (
				<>
					<Actions>
						<Button variant="secondary" disabled={typeof catalog === 'string'} title={typeof catalog === 'string' ? catalog : undefined} onClick={() => typeof catalog !== 'string' && choose(catalog)}>
							Use Sky Selection
						</Button>
					</Actions>
					{target?.source === 'sky' && <DataRow label="Object">{target.name}</DataRow>}
					<Notice>Catalog position at J2000, epoch J2000.0; proper motion is not applied.</Notice>
				</>
			)}
			{target && (
				<div className="flex flex-col gap-2 border-t border-line-100 pt-2">
					<DataRow label={`Target RA (${frame})`}>{position ? formatRightAscensionAs(position[0], style) : MISSING}</DataRow>
					<DataRow label={`Target Dec (${frame})`}>{position ? formatDeclinationAs(position[1], style) : MISSING}</DataRow>
					<DataRow label="Separation">{values ? formatAngularSize(values.offset.separation) : MISSING}</DataRow>
					<DataRow label="Position angle">{formatPositionAngle(values?.offset.positionAngle)}</DataRow>
					<DataRow label="East offset">{values?.offset.east === undefined ? MISSING : formatSignedAngle(values.offset.east)}</DataRow>
					<DataRow label="North offset">{values?.offset.north === undefined ? MISSING : formatSignedAngle(values.offset.north)}</DataRow>
					<DataRow label="In the image">{values ? (values.pixel ? formatPixelPosition(values.pixel.x, values.pixel.y) : 'Outside the image') : MISSING}</DataRow>
					{!values && <Notice>{solution ? 'The target or the centre of the image cannot be located with the solution shown.' : 'Target Offset needs a solution of this image.'}</Notice>}
					<Actions>
						<Button variant="secondary" onClick={() => choose(undefined)}>
							Clear
						</Button>
					</Actions>
				</div>
			)}
			<Notice>Measured from the solved centre of the image, from north through east; east and north are offsets on the plane tangent at the centre. Read only: nothing is sent to the mount.</Notice>
			{solution && image && <PlannedFraming documentKey={documentKey} solution={solution} image={image} plannedFramingId={astrometry.plannedFramingId} position={position} />}
		</CollapsibleSection>
	)
}

// Props of the planned framing.
interface PlannedFramingProps {
	// Key of the document.
	readonly documentKey: string
	// Selected solution of its image.
	readonly solution: PlateSolution
	// Size of its image, in pixels.
	readonly image: { readonly width: number; readonly height: number }
	// Id of the framing planned; absent for none.
	readonly plannedFramingId?: string
	// Position of the target, [right ascension, declination] in radians, in the frame of the solution; absent without one.
	readonly position?: readonly [number, number]
}

// Planned framing of a document: the choice of a saved framing and how the image compares with it.
function PlannedFraming({ documentKey, solution, image, plannedFramingId, position }: PlannedFramingProps) {
	const saved = useResolvedFramings().filter((each) => !isSetupFraming(each.id))
	const framing = saved.find((each) => each.id === plannedFramingId)
	const ids = saved.map((each) => each.id)

	return (
		<div className="flex flex-col gap-2 border-t border-line-100 pt-2">
			<Select label="Planned framing" options={['', ...ids]} value={framing ? framing.id : ''} format={(id) => saved.find((each) => each.id === id)?.name ?? 'None'} onChange={(id) => setPlannedFraming(imagesState, documentKey, id || undefined)} />
			{plannedFramingId !== undefined && !framing && <Notice>The framing planned was deleted; choose another one.</Notice>}
			{saved.length === 0 && <Notice>No framing is saved yet. Framings are created in the Framing tool.</Notice>}
			{framing && <PlannedValues solution={solution} image={image} framing={framing} position={position} />}
		</div>
	)
}

// Props of the values of a planned framing.
interface PlannedValuesProps extends Omit<PlannedFramingProps, 'documentKey' | 'plannedFramingId'> {
	// Framing planned.
	readonly framing: ResolvedFraming
}

// Planned and measured position angles of the image top, their difference, and whether the framing fits in the image.
function PlannedValues({ solution, image, framing, position }: PlannedValuesProps) {
	const { field } = framing
	const rotation = framing.optics.rotation
	const center = position ?? imageCenter(solution, image)
	const width = isFraming(field) ? field.width : undefined
	const height = isFraming(field) ? field.height : undefined
	const [rightAscension, declination] = center ?? []
	const { width: imageWidth, height: imageHeight } = image
	const planned = useMemo(
		() => (width !== undefined && height !== undefined && rightAscension !== undefined && declination !== undefined ? plannedFrame(solution, { width: imageWidth, height: imageHeight }, { width, height, rotation }, [rightAscension, declination]) : undefined),
		[solution, imageWidth, imageHeight, width, height, rotation, rightAscension, declination],
	)

	if (!isFraming(field)) return <Notice>{framing.name} has no field of view: complete it in the Framing tool.</Notice>
	if (!planned) return <Notice>The centre of the image cannot be located with the solution shown.</Notice>
	const { halfTurnError, fullTurnError, margin } = planned

	return (
		<>
			{!position && <Notice>No target: the framing is drawn at the solved centre.</Notice>}
			<div className="flex flex-col">
				<DataRow label="Planned PA">{formatFixed(rotation, 2)}°</DataRow>
				<DataRow label="PA of image top">{formatPositionAngle(planned.measured)}</DataRow>
				<DataRow label="ΔPA" title="Planned minus measured position angle of the image top: on a half turn, where the footprint is the same, then on a whole turn. Positive turns the field from north through east.">
					{halfTurnError === undefined || fullTurnError === undefined ? MISSING : `${formatSignedDegrees(halfTurnError)} (${formatSignedDegrees(fullTurnError)} full turn)`}
				</DataRow>
				<DataRow label="Fits in the image" tone={planned.fits ? 'success' : 'warning'}>
					{planned.fits ? 'Yes' : 'No'}
				</DataRow>
				<DataRow label="Smallest margin">{margin === undefined ? MISSING : `${formatFixed(margin, 0)} px · ${formatSignedAngle(margin * solution.scale)}`}</DataRow>
			</div>
			<Notice>The position angle of the image top is read at its centre, where it holds for any target on the same pier side; a negative margin is outside the image.</Notice>
		</>
	)
}

// Returns the name of a marker of a list by id: its label, or M and its number.
function markerName(markers: readonly AstrometricMarker[], id: string): string {
	const index = markers.findIndex((marker) => marker.id === id)
	return markers[index]?.label ?? `M${index + 1}`
}
