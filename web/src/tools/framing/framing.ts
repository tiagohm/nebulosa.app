import type { FramingDocument } from 'api'
import type { Parity, PlateSolution } from 'nebulosa/src/astrometry/solvers/platesolver'
import { imageTopPositionAngle } from 'nebulosa/src/astrometry/wcs/orientation'
import type { FitsHeader } from 'nebulosa/src/io/formats/fits/fits'
import { toDeg } from 'nebulosa/src/math/units/angle'
import { proxy } from 'valtio'
import { DEFAULT_OPTICS, type FramePoint, type OpticalConfiguration } from '../../framing/geometry'
import { EQUIPMENT_FRAMING_ID } from '../../framing/resolve'
import { DEFAULT_SURVEY } from '../../framing/surveys'
import type { ViewEntry } from '../../profile/view'
import { navigate, type RouteState, routeState } from '../../shell/route'
import { fromDate, ofDateMatrix } from '../../sky/footprint'
import { type MountPoint, type MountView, selectionPoint } from '../../sky/mount'
import type { SkySelection } from '../../sky/sky'

// State of the Framing tool: the framing shown, chosen by the URL (/tools/framing/<id>), and the preview every framing is
// compared in: its J2000 center, which no framing holds (typed, an object of the catalog searched, the catalog object
// selected in Sky, a point of the preview clicked, where the profile's mount points, or the Sky selection sent by Open in
// Framing), its background, the Mini-Sky of
// the catalog or a survey cutout of hips2fits drawn over it, and what it is scaled to fit, every framing or the one
// shown, leaving out the framings hidden from it. Beside it, the orientation measured on a solved frame (a solved image
// sent by Open in Framing of the Plate Solver, or the Main Camera's latest solved frame), which only the operator
// applies to a framing. The center, measured orientation, background, survey, fit, and hidden framings are kept in this
// browser only (framingPreviewEntry).

// Background of the preview: the stars and deep-sky objects of the catalog, drawn offline, or a survey image.
export type PreviewSource = 'sky' | 'survey'

// What the preview is scaled to fit: every framing that has a field, or the one shown in the panel.
export type PreviewFit = 'all' | 'selected'

// Orientation measured on a solved frame: the position angle of its image top at its center, the quantity a framing's
// rotation plans (§ the module of geometry.ts), with what tells whether it still holds for the camera.
export interface MeasuredOrientation {
	// Position angle of the image top at the image center, ICRS, degrees from north through east, [0, 360), unsnapped.
	readonly positionAngle: number
	// Parity of the solution; a mirrored frame covers the same footprint at the same position angle.
	readonly parity?: Parity
	// What it was measured on, such as "image M31_0001.fits".
	readonly source: string
	// Start of the exposure (DATE-OBS), Unix milliseconds (UTC); absent when the header does not say.
	readonly observedAt?: number
	// Mechanical angle of the rotator during the exposure (ROTATANG), degrees; absent when the header does not say.
	readonly rotatorAngle?: number
	// Pier side of the mount during the exposure (PIERSIDE); absent when the header does not say. A meridian flip turns
	// the orientation by 180°.
	readonly pierSide?: 'EAST' | 'WEST'
}

// Preview of the tool.
export interface FramingPreviewState {
	// J2000 center of the preview, in radians; absent until one is entered.
	center?: FramePoint
	// Name of the object the center was taken from; absent for typed or clicked coordinates.
	centerName?: string
	// Orientation measured on a solved frame, offered to the framing shown; absent until one is taken or once dismissed.
	reference?: MeasuredOrientation
	// Background.
	source: PreviewSource
	// Survey id of the survey background, of the bundled survey catalog.
	survey: string
	// What the scale fits.
	fit: PreviewFit
	// Ids of the framings left out of the preview, the Equipment Setup's included; the Sky hides its own.
	hidden: string[]
}

// Preview of the tab.
export const framingPreviewState = proxy<FramingPreviewState>({ source: 'sky', survey: DEFAULT_SURVEY, fit: 'all', hidden: [] })

// Shape kept in browser storage.
interface StoredPreview {
	readonly center?: FramePoint
	readonly centerName?: string
	readonly reference?: Partial<MeasuredOrientation>
	readonly source?: PreviewSource
	readonly survey?: string
	readonly fit?: PreviewFit
	readonly hidden?: readonly string[]
}

// Returns an angle in degrees within [0, 360), unchanged when it already is.
function wrapDegrees(angle: number) {
	if (angle >= 0 && angle < 360) return angle
	const wrapped = ((angle % 360) + 360) % 360
	return wrapped === 360 ? 0 : wrapped
}

// Returns a measured orientation read from browser storage, or undefined when it is malformed.
function storedReference(value: Partial<MeasuredOrientation> | undefined): MeasuredOrientation | undefined {
	if (!value) return undefined
	const { positionAngle, source, parity, observedAt, rotatorAngle, pierSide } = value
	if (typeof positionAngle !== 'number' || !Number.isFinite(positionAngle) || typeof source !== 'string') return undefined
	return {
		positionAngle: wrapDegrees(positionAngle),
		source,
		...((parity === 'NORMAL' || parity === 'FLIPPED') && { parity }),
		...(Number.isFinite(observedAt) && { observedAt }),
		...(Number.isFinite(rotatorAngle) && { rotatorAngle }),
		...((pierSide === 'EAST' || pierSide === 'WEST') && { pierSide }),
	}
}

// Keeps the center, measured orientation, background, survey, fit, and hidden framings of the preview in browser storage.
export function framingPreviewEntry(state: FramingPreviewState): ViewEntry {
	return {
		name: 'framingPreview',
		store: state,
		restore: (value) => {
			const stored = value as StoredPreview
			if (stored.center && Number.isFinite(stored.center.rightAscension) && Number.isFinite(stored.center.declination)) state.center = { rightAscension: stored.center.rightAscension, declination: stored.center.declination }
			if (typeof stored.centerName === 'string') state.centerName = stored.centerName
			const reference = storedReference(stored.reference)
			if (reference) state.reference = reference
			if (stored.source === 'sky' || stored.source === 'survey') state.source = stored.source
			if (typeof stored.survey === 'string' && stored.survey) state.survey = stored.survey
			if (stored.fit === 'all' || stored.fit === 'selected') state.fit = stored.fit
			if (Array.isArray(stored.hidden)) state.hidden = stored.hidden.filter((id) => typeof id === 'string')
		},
		value: () => ({ center: state.center && { ...state.center }, centerName: state.centerName, reference: state.reference && { ...state.reference }, source: state.source, survey: state.survey, fit: state.fit, hidden: [...state.hidden] }) satisfies StoredPreview,
	}
}

// Sets the center of the preview, with the name of the object it was taken from; undefined clears it.
export function setPreviewCenter(state: FramingPreviewState, center: FramePoint | undefined, name?: string) {
	state.center = center && { rightAscension: center.rightAscension, declination: center.declination }
	state.centerName = center ? name : undefined
}

// Offers a measured orientation to the framing shown, replacing the one offered; undefined dismisses it.
export function setPreviewReference(state: FramingPreviewState, reference: MeasuredOrientation | undefined) {
	state.reference = reference && { ...reference }
}

// Returns the orientation measured on a solved frame at its center, as the Plate Solver shows it and Target Centering
// takes it, named by source: the position angle of the image top in degrees, unsnapped, and its parity, with the start
// of the exposure (date, ISO 8601 UTC), the rotator angle (ROTATANG), and the pier side (PIERSIDE) of the frame's header
// when it gives them. Undefined when the solution has no position angle at its center.
export function solvedOrientation(solution: PlateSolution, source: string, header?: Readonly<FitsHeader>, date?: string): MeasuredOrientation | undefined {
	const angle = imageTopPositionAngle(solution, (solution.widthInPixels + 1) / 2, (solution.heightInPixels + 1) / 2)
	if (angle === undefined) return undefined
	const observedAt = date === undefined ? Number.NaN : Date.parse(date)
	const rotatorAngle = header?.ROTATANG
	const pierSide = header?.PIERSIDE
	return {
		positionAngle: wrapDegrees(toDeg(angle)),
		parity: solution.parity,
		source,
		...(Number.isFinite(observedAt) && { observedAt }),
		...(typeof rotatorAngle === 'number' && Number.isFinite(rotatorAngle) && { rotatorAngle }),
		...((pierSide === 'EAST' || pierSide === 'WEST') && { pierSide }),
	}
}

// Smallest turn of a rotator, in degrees, that says it moved since a frame, whatever step its driver advertises.
const ROTATOR_TURN_TOLERANCE = 0.1

// Returns whether a rotator turned since the frame an orientation was measured on: the frame's rotator angle (ROTATANG)
// and the rotator's angle now (degrees) differ, across the wrap, by more than half the step its driver advertises
// (degrees; 0 for none) or ROTATOR_TURN_TOLERANCE, whichever is larger. False when either angle is unknown. Advisory
// only: a sync of the rotator changes its angle without turning the camera.
export function rotatorTurned(reference: Pick<MeasuredOrientation, 'rotatorAngle'>, angle: number | undefined, step: number = 0): boolean {
	if (reference.rotatorAngle === undefined || angle === undefined) return false
	const difference = Math.abs(wrapDegrees(angle - reference.rotatorAngle + 180) - 180)
	return difference > Math.max(ROTATOR_TURN_TOLERANCE, step / 2)
}

// Hides a framing from the preview, or shows it again.
export function setFramingHidden(state: FramingPreviewState, id: string, hidden: boolean) {
	const others = state.hidden.filter((each) => each !== id)
	state.hidden = hidden ? [...others, id] : others
}

// Returns the J2000 position (radians) of where a mount points, which it reports on the true equator and equinox of date
// (JNOW), at an instant in Unix milliseconds (UTC).
export function mountCenter(point: MountPoint, time: number): FramePoint {
	const [rightAscension, declination] = fromDate(ofDateMatrix(time), [point.rightAscension, point.declination])
	return { rightAscension, declination }
}

// Center another workspace sends to the tool: a J2000 position with the name it is shown under, and the orientation of
// the solved image it comes from, if any.
export interface FramingCenter {
	// J2000 position, in radians.
	readonly center: FramePoint
	// Name of what the center was taken from.
	readonly name: string
	// Orientation measured on the solved image the center comes from; absent from the Sky, which keeps the one offered.
	readonly reference?: MeasuredOrientation
}

// Returns the J2000 center of a Sky selection at an instant in Unix milliseconds (UTC), or undefined while it is not known:
// a catalog object's catalog position, where the mount points now (see selectionPoint: only while live and connected),
// or the astrometric J2000 position of anything else, once computed.
export function skySelectionCenter(selection: Pick<SkySelection, 'ref' | 'name' | 'catalog' | 'position'>, mount: Pick<MountView, 'target' | 'state'>, live: boolean, time: number): FramingCenter | undefined {
	if (selection.ref.kind === 'mount') {
		const point = selectionPoint(selection, mount, live)
		return point && { center: mountCenter(point, time), name: mount.target?.name || 'Mount' }
	}

	if (selection.catalog) return { center: { rightAscension: selection.catalog.rightAscension, declination: selection.catalog.declination }, name: selection.name }
	const position = selection.position
	return position && { center: { rightAscension: position.rightAscensionJ2000, declination: position.declinationJ2000 }, name: selection.name }
}

// Opens the tool with the preview centered on a position sent from the Sky or a solved image, offering the orientation
// it carries, on the framing the tool showed last in this tab, else on the Equipment Setup's.
export function openFramingAt({ center, name, reference }: FramingCenter, state: FramingPreviewState = framingPreviewState, route: RouteState = routeState, history: Pick<History, 'pushState'> = window.history) {
	setPreviewCenter(state, center, name)
	if (reference) setPreviewReference(state, reference)
	const framing = route.lastPlaces.planner?.tool === 'framing' ? route.lastPlaces.planner.framing : undefined
	navigate(route, { workspace: 'planner', tool: 'framing', ...(framing && { framing }) }, history)
}

// Returns the document of a new framing named name in a colour, without rotation: the Main Telescope and Main Camera of the
// Equipment Setup, with the optics they resolve to (setup) kept as the copy it falls back to, when the setup gives a
// field; otherwise a 600 mm telescope and an APS-C camera of 3.76 µm pixels, typed by hand.
export function newFramingDocument(name: string, color: number, setup?: OpticalConfiguration): FramingDocument {
	if (setup) {
		const { focalLength, focalMultiplier, aperture, sensor } = setup
		return { name, color, optics: { telescope: { source: 'setup', setupOptics: 'mainTelescope', focalLength, aperture, focalMultiplier }, camera: { source: 'setup', role: 'MAIN_CAMERA', sensor } }, rotation: 0 }
	}

	const { focalLength, focalMultiplier, aperture, sensor } = DEFAULT_OPTICS
	return { name, color, optics: { telescope: { source: 'manual', focalLength, aperture, focalMultiplier }, camera: { source: 'manual', sensor } }, rotation: 0 }
}

// Returns a name no framing has yet: "Framing n" for the first free n from the count of framings plus one.
export function newFramingName(names: readonly string[]) {
	const taken = new Set(names.map((name) => name.toLowerCase()))
	let n = names.length + 1
	while (taken.has(`framing ${n}`)) n++
	return `Framing ${n}`
}

// Shows a framing in the tool, or the Equipment Setup's.
export function showFraming(id: string, route: RouteState = routeState, history: Pick<History, 'pushState'> = window.history) {
	navigate(route, { workspace: 'planner', tool: 'framing', framing: id === EQUIPMENT_FRAMING_ID ? undefined : id }, history)
}
