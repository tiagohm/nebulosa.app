import type { SkyObjectRef, SkySearchResult } from 'api'
import type { CelestialObject, MovingBodyType, SelectionTarget } from './celestial/celestial'
import { rememberedOf, rememberedShapeId } from './remembered'

// Identity of sky objects in the web client: the stable key of an API object reference or of the mount
// marker, the Sky point (fixed coordinates clicked on an empty part of the map), the map ids of moving bodies, and conversions between objects picked on the Celestial map and
// selection references. Pure functions, shared by the store and the workspace.

// Prefix of the map id of a major solar-system body, followed by its Horizons command.
const BODY_ID_PREFIX = 'body:'

// Prefix of the map id of a minor body, followed by its SPK-ID.
const MINOR_ID_PREFIX = 'minor:'

// Prefix of the map id of a natural satellite, followed by its NAIF code.
const NATURAL_SATELLITE_ID_PREFIX = 'naturalSatellite:'

// Prefix of the map id of an artificial satellite, followed by its NORAD catalog number.
export const SATELLITE_ID_PREFIX = 'satellite:'

// Kind of the custom map shape marking the mount.
export const MOUNT_SHAPE_TYPE = 'mount'

// Kind of the custom map shape marking the Sky point.
export const SKY_POINT_SHAPE_TYPE = 'skyPoint'

// Map id of the shape marking the Sky point; there is at most one.
export const SKY_POINT_SHAPE_ID = 'sky-point'

// Name of the Sky point, shown in the Object Inspector and the hover tooltip.
export const SKY_POINT_NAME = 'Sky Point'

// Identity of the Sky point: fixed J2000 coordinates, in radians.
export type SkyPointRef = Extract<SkyObjectRef, { kind: 'coordinates' }>

// Data the Sky point shape carries.
export interface SkyPointData {
	// Identity of the point.
	readonly ref: SkyPointRef
}

// Returns the Sky point data of a picked object; undefined for anything else.
export function skyPointOf(object: CelestialObject): SkyPointData | undefined {
	if (object.type !== 'shape' || object.shape.type !== SKY_POINT_SHAPE_TYPE) return undefined
	const data = object.shape.data as Partial<SkyPointData> | undefined
	return data?.ref?.kind === 'coordinates' ? (data as SkyPointData) : undefined
}

// Kind of the custom map shape of a meteor shower radiant.
export const METEOR_RADIANT_SHAPE_TYPE = 'meteorRadiant'

// Identity of a meteor shower radiant.
export type MeteorShowerRef = Extract<SkyObjectRef, { kind: 'meteorShower' }>

// Data a radiant shape carries.
export interface MeteorRadiantData {
	// Identity of the shower.
	readonly ref: MeteorShowerRef
	// Name shown.
	readonly name: string
	// IAU code; absent when the shower has none.
	readonly code?: string
}

// Map id of the shape of a shower's radiant.
export function meteorRadiantShapeId(id: string) {
	return `meteor-radiant:${id}`
}

// Returns the radiant data of a picked object; undefined for anything else.
export function meteorRadiantOf(object: CelestialObject): MeteorRadiantData | undefined {
	if (object.type !== 'shape' || object.shape.type !== METEOR_RADIANT_SHAPE_TYPE) return undefined
	const data = object.shape.data as Partial<MeteorRadiantData> | undefined
	return data?.ref?.kind === 'meteorShower' ? (data as MeteorRadiantData) : undefined
}

// Identity of the mount marker: one device of one server connection, located by the mount runtime
// rather than by the sky API.
export interface MountRef {
	// Discriminant of a mount.
	readonly kind: 'mount'
	// Id of the open server connection that provides the mount.
	readonly connectionId: string
	// Exact device id of the mount.
	readonly id: string
}

// Identity of anything the Sky workspace can select: an object of the sky API or the mount marker.
export type SkySelectionRef = SkyObjectRef | MountRef

// Data the mount marker shape carries.
export interface MountMarkerData {
	// Identity of the mount.
	readonly ref: MountRef
	// Driver-reported name of the mount.
	readonly name: string
}

// Whether a shape's data is the mount marker's.
function isMountMarkerData(value: unknown): value is MountMarkerData {
	return typeof value === 'object' && value !== null && (value as Partial<MountMarkerData>).ref?.kind === 'mount'
}

// Returns the mount marker data of a picked object; undefined for anything else.
export function mountMarkerOf(object: CelestialObject): MountMarkerData | undefined {
	return object.type === 'shape' && object.shape.type === MOUNT_SHAPE_TYPE && isMountMarkerData(object.shape.data) ? object.shape.data : undefined
}

// Map data that names the objects the map draws.
export interface MapNames {
	// Deep-sky type names by Stellarium type, sent with the deep-sky data.
	readonly typeNames: readonly string[]
	// Catalog designation of each star by its index in the star data.
	readonly starDesignations: readonly string[]
	// Upper-case IAU constellation code of each constellation label, by label name.
	readonly constellationCodes: ReadonlyMap<string, string>
}

// Returns the stable key of a selection reference: "catalog:32263", "body:499", "naturalSatellite:501",
// "minor:20000001", "constellation:ORI", "satellite:25544", "meteor:iau:4", "coordinates:<J2000 RA>:<J2000 Dec>" (radians), or
// "mount:<connection id>:<device id>".
export function refKey(ref: SkySelectionRef): string {
	if (ref.kind === 'mount') return `mount:${ref.connectionId}:${ref.id}`
	if (ref.kind === 'catalog') return `catalog:${ref.id}`
	if (ref.kind === 'body') return `${BODY_ID_PREFIX}${ref.code}`
	if (ref.kind === 'naturalSatellite') return `${NATURAL_SATELLITE_ID_PREFIX}${ref.naif}`
	if (ref.kind === 'constellation') return `constellation:${ref.code}`
	if (ref.kind === 'satellite') return `${SATELLITE_ID_PREFIX}${ref.noradId}`
	if (ref.kind === 'meteorShower') return `meteor:${ref.id}`
	if (ref.kind === 'coordinates') return `coordinates:${ref.rightAscension}:${ref.declination}`
	return `${MINOR_ID_PREFIX}${ref.spkId}`
}

// Returns the map id of the moving body of a solar-system reference; undefined for other objects.
export function movingBodyId(ref: SkySelectionRef): string | undefined {
	return ref.kind === 'body' || ref.kind === 'naturalSatellite' || ref.kind === 'minorBody' ? refKey(ref) : undefined
}

// Returns the selection reference of an object picked on the map: an API reference, the remembered
// object's for its shape, the mount's for the mount marker, or the Sky point's for its marker; undefined for other custom shapes and
// labels of unknown constellations.
export function refOfCelestialObject(object: CelestialObject, names: MapNames): SkySelectionRef | undefined {
	switch (object.type) {
		case 'star':
			return { kind: 'catalog', id: +object.id }
		case 'deepSky':
			return { kind: 'catalog', id: +object.object.id }
		case 'movingBody': {
			const id = object.object.id
			if (id.startsWith(BODY_ID_PREFIX)) return { kind: 'body', code: id.slice(BODY_ID_PREFIX.length) as Extract<SkyObjectRef, { kind: 'body' }>['code'] }
			if (id.startsWith(NATURAL_SATELLITE_ID_PREFIX)) return { kind: 'naturalSatellite', naif: +id.slice(NATURAL_SATELLITE_ID_PREFIX.length) }
			if (id.startsWith(MINOR_ID_PREFIX)) return { kind: 'minorBody', spkId: id.slice(MINOR_ID_PREFIX.length), designation: object.object.name ?? id }
			if (id.startsWith(SATELLITE_ID_PREFIX)) return { kind: 'satellite', noradId: id.slice(SATELLITE_ID_PREFIX.length) }
			return undefined
		}
		case 'constellationLabel': {
			const code = names.constellationCodes.get(object.label.name)
			return code ? { kind: 'constellation', code } : undefined
		}
		case 'shape':
			return mountMarkerOf(object)?.ref ?? skyPointOf(object)?.ref ?? meteorRadiantOf(object)?.ref ?? rememberedOf(object)?.ref
		default:
			return undefined
	}
}

// Returns the map objects a reference may select, in the order to try: a catalog id may be a star or a
// deep-sky object of the map data, or else the shape of the remembered object; solar-system objects are
// moving bodies; a constellation is any of its labels; the Sky point is its marker. The mount marker is a custom shape
// of the map, which only it knows the mount of (./planetarium), so it has none here.
export function selectionTargets(ref: SkySelectionRef, category: SkySearchResult['category'] | undefined, names: MapNames): SelectionTarget[] {
	if (ref.kind === 'mount') return []
	if (ref.kind === 'meteorShower') return [{ type: 'shape', id: meteorRadiantShapeId(ref.id) }]
	if (ref.kind === 'coordinates') return [{ type: 'shape', id: SKY_POINT_SHAPE_ID }]

	if (ref.kind === 'constellation') {
		return [...names.constellationCodes].filter(([, code]) => code === ref.code).map(([name]) => ({ type: 'constellationLabel', id: name }))
	}

	if (ref.kind !== 'catalog') return [{ type: 'movingBody', id: refKey(ref) }]
	const remembered: SelectionTarget = { type: 'shape', id: rememberedShapeId(refKey(ref)) }
	if (category === 'star') return [{ type: 'star', id: ref.id }, remembered]
	if (category === 'deepSky') return [{ type: 'deepSky', id: ref.id }, remembered]
	return [{ type: 'star', id: ref.id }, { type: 'deepSky', id: ref.id }, remembered]
}

// Short description of a hovered object, from the data the map already holds.
export interface HoverLabel {
	// Name, or a generic name when the object has none.
	readonly name: string
	// Object type, such as "Star" or "Open Star Cluster".
	readonly typeName: string
	// Visual magnitude, when known.
	readonly magnitude?: number
}

// Name of each moving body type.
const MOVING_BODY_TYPE_NAMES: Readonly<Record<MovingBodyType, string>> = {
	sun: 'Star',
	moon: 'Natural Satellite',
	mercury: 'Planet',
	venus: 'Planet',
	mars: 'Planet',
	jupiter: 'Planet',
	saturn: 'Planet',
	uranus: 'Planet',
	neptune: 'Planet',
	asteroid: 'Minor Body',
	comet: 'Comet',
	naturalSatellite: 'Natural Satellite',
	satellite: 'Artificial Satellite',
}

// Returns the hover label of a picked object; undefined for objects without one (custom shapes other than
// the mount marker, the Sky point, and remembered objects). A star without a proper name is named by its catalog
// designation.
export function hoverLabel(object: CelestialObject, names: MapNames): HoverLabel | undefined {
	switch (object.type) {
		case 'star': {
			const designation = names.starDesignations[object.index]
			return { name: object.name || designation || `Star ${object.id}`, typeName: object.name && designation ? `Star · ${designation}` : 'Star', magnitude: object.mag }
		}
		case 'deepSky':
			return { name: object.object.name, typeName: names.typeNames[object.object.type] ?? 'Deep-Sky Object', magnitude: object.object.magnitude }
		case 'movingBody':
			return { name: object.object.name ?? object.object.id, typeName: object.object.id === 'body:999' ? 'Dwarf Planet' : MOVING_BODY_TYPE_NAMES[object.object.type], magnitude: object.object.magnitude }
		case 'constellationLabel':
			return { name: object.label.name, typeName: 'Constellation' }
		case 'shape': {
			const mount = mountMarkerOf(object)
			if (mount) return { name: mount.name || 'Mount', typeName: 'Mount position' }
			if (skyPointOf(object)) return { name: SKY_POINT_NAME, typeName: 'Point of the sky' }
			const radiant = meteorRadiantOf(object)
			if (radiant) return { name: radiant.name, typeName: 'Meteor shower radiant' }
			const remembered = rememberedOf(object)
			return remembered && { name: remembered.name, typeName: remembered.typeName, magnitude: remembered.magnitude }
		}
		default:
			return undefined
	}
}
