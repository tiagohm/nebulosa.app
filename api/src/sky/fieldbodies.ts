import { NAIF_NAMES } from 'nebulosa/src/astronomy/ephemeris/kernels/naif'
import type { SpkKernelSet } from 'nebulosa/src/astronomy/ephemeris/kernels/spk.kernelset'
import { analyticalEphemerisSource, type EphemerisSource, spkEphemerisSource } from 'nebulosa/src/astronomy/ephemeris/source'
import type { GeographicPosition } from 'nebulosa/src/astronomy/observer/location'
import { type Time, timeUnix } from 'nebulosa/src/astronomy/time/time'
import { computeEphemerisSync, type EphemerisBody, EphemerisUnavailableError, type EphemerisSourceKind, snapshotKernels } from '../ephemeris.chain'
import type { SpiceKernelSnapshot } from '../spicekernels.runtime'
import { yieldToEventLoop } from '../util'
import { SOLAR_SYSTEM_BODIES } from './bodies'
import { type AstrometricPlace, astrometricReduction, type MagnitudeModel, magnitudeModel } from './ephemeris'

// Solar-system bodies of an image field computed locally, for the offline search of the image annotation: the Sun, the
// Moon, and the planets; the natural satellites the SPK kernels of the SPICE Kernel Library hold or the analytical
// theories give; and the asteroids and comets of the kernels. Every body is one computation of the fast ephemeris chain
// without Horizons, so it never reaches the network: the kernels when they resolve it, the Earth, and the Sun at every
// instant asked, else its theory; an asteroid or a comet has no theory, so a body its kernels do not cover at the
// instant is left out. Places are astrometric ICRS (J2000), light-time corrected from the Earth's center or the site,
// never apparent of date. Angles are radians, times Unix milliseconds (UTC), distances AU.

// Group of a body: the Sun, the Moon, or a planet (solarSystem), another natural satellite, or an asteroid or comet.
export type FieldBodyLayer = 'solarSystem' | 'satellite' | 'minorBody'

// What a field search asks for.
export interface FieldBodyQuery {
	// Groups listed, each true to list it.
	readonly layers: Readonly<Record<FieldBodyLayer, boolean>>
	// Instant of the places, the middle of the exposure, Unix milliseconds (UTC).
	readonly time: number
	// Start of the exposure, Unix milliseconds (UTC), when its duration is known.
	readonly start?: number
	// End of the exposure, Unix milliseconds (UTC), when its duration is known.
	readonly end?: number
	// Site the bodies are seen from; the Earth's center when absent.
	readonly location?: GeographicPosition
	// Whether an astrometric place in radians is on the image; only the bodies it accepts are kept.
	readonly onImage: (rightAscension: number, declination: number) => boolean
}

// A body on the image.
export interface FieldBody {
	// NAIF code: the body code, such as 599 or 501, or the SPK-ID of a minor body.
	readonly naif: number
	// Group of the body.
	readonly layer: FieldBodyLayer
	// Display name: the name of the body, the name its kernel gives a minor body, or else its code.
	readonly name: string
	// Object type, such as "Planet", "Natural Satellite", "Asteroid", or "Comet".
	readonly typeName: string
	// Place at the instant of the query.
	readonly place: AstrometricPlace
	// Places at the start and the end of the exposure, when the query gives both.
	readonly motion?: readonly [AstrometricPlace, AstrometricPlace]
	// Source of the chain that placed it.
	readonly source: EphemerisSourceKind
}

// Outcome of a field search.
export interface FieldBodies {
	// Bodies on the image, in no particular order.
	readonly bodies: readonly FieldBody[]
	// Bodies of the groups asked for that no source could place at the instant, such as an asteroid of a kernel that
	// does not cover it.
	readonly missed: number
	// Whether the kernels were still being opened at the start of the server, so only the theories were used.
	readonly loading: boolean
}

// Bodies computed between two turns of the event loop, so a kernel of thousands of asteroids never holds it for long.
const CHUNK = 500

// First NAIF code of the small bodies: comets from 1000001, asteroids from 2000001.
const FIRST_SMALL_BODY = 1_000_001

// Last NAIF code of the comets of the JPL Small-Body Database.
const LAST_COMET = 1_999_999

// A body to place.
interface Candidate {
	// NAIF code.
	readonly naif: number
	// Group of the body.
	readonly layer: FieldBodyLayer
	// Display name.
	readonly name: string
	// Object type.
	readonly typeName: string
	// Magnitude model; none for the satellites, and for a minor body without photometry.
	readonly magnitude?: MagnitudeModel
	// Whether the theories may place it when the kernels do not.
	readonly analytical: boolean
}

// Whether a NAIF code is a planet's center (x99) or a planet's system barycenter (1 to 9).
function isPlanetCenter(code: number) {
	return (code >= 1 && code <= 9) || (code > 100 && code < 1000 && code % 100 === 99)
}

// Whether a NAIF code is a natural satellite of a planet other than the Moon by its number (x01 to x98).
function isSatelliteCode(code: number) {
	return code > 100 && code < 1000 && code % 100 !== 99 && code !== 301
}

// Codes of the natural satellites the kernels of a set hold: bodies other than the planets, the Earth, and the Moon
// whose highest-precedence segment is centred on a planet or its system barycenter, provisional codes (55501…)
// included. A small body orbiting an asteroid is not one.
export function kernelSatellites(set: Pick<SpkKernelSet, 'bodies' | 'candidates'>): number[] {
	const codes: number[] = []

	for (const code of set.bodies) {
		if (code <= 10 || code === 301 || isPlanetCenter(code)) continue
		const [first] = set.candidates(code)
		if (first && isPlanetCenter(first.descriptor.center)) codes.push(code)
	}

	return codes
}

// Codes of the small bodies the kernels of a set hold, comets and asteroids, other than the satellites.
export function kernelMinorBodies(set: Pick<SpkKernelSet, 'bodies' | 'candidates'>, satellites: ReadonlySet<number>): number[] {
	const codes: number[] = []
	for (const code of set.bodies) if (code >= FIRST_SMALL_BODY && !satellites.has(code)) codes.push(code)
	return codes
}

// Codes of the natural satellites the analytical theories give.
const ANALYTICAL_SATELLITES = Object.keys(NAIF_NAMES)
	.map(Number)
	.filter((code) => isSatelliteCode(code) && analyticalEphemerisSource.has(code))

// Bodies of the groups asked for, from the kernels of a snapshot and the theories; `names` names the small bodies.
function candidates(snapshot: SpiceKernelSnapshot, names: ReadonlyMap<number, string>, layers: FieldBodyQuery['layers']): Candidate[] {
	const result: Candidate[] = []
	const set = snapshot.loading ? undefined : snapshot.set

	if (layers.solarSystem) {
		for (const body of SOLAR_SYSTEM_BODIES) result.push({ naif: Number(body.code), layer: 'solarSystem', name: body.name, typeName: body.typeName, magnitude: magnitudeModel({ type: 'body', code: body.code }), analytical: true })
	}

	const satellites = new Set(set ? kernelSatellites(set) : [])

	if (layers.satellite) {
		for (const code of ANALYTICAL_SATELLITES) satellites.add(code)
		for (const code of satellites) result.push({ naif: code, layer: 'satellite', name: NAIF_NAMES[code] ?? `NAIF ${code}`, typeName: 'Natural Satellite', analytical: analyticalEphemerisSource.has(code) })
	}

	if (layers.minorBody && set) {
		for (const code of kernelMinorBodies(set, satellites)) {
			const photometry = snapshot.photometry?.get(code)
			const comet = code <= LAST_COMET
			result.push({ naif: code, layer: 'minorBody', name: names.get(code) ?? String(code), typeName: comet ? 'Comet' : 'Asteroid', magnitude: photometry && magnitudeModel({ type: 'minorBody', spkId: String(code) }, photometry), analytical: false })
		}
	}

	return result
}

// Toolkit time of a Unix instant in milliseconds, at a site when there is one.
function timeAt(time: number, location?: GeographicPosition): Time {
	const result = timeUnix(time / 1000, true)
	if (location) result.location = location
	return result
}

// One source with its reductions at the instants of a query, built on first use and shared by every body placed on it.
interface SourceReductions {
	readonly source: EphemerisSource
	// Reduction at the instant of index i of the query's instants (middle, start, end).
	readonly at: (index: number) => ReturnType<typeof astrometricReduction>
}

// Reductions over a source at instants; a reduction that throws (an Earth the kernels miss) is tried again by the next
// body, so the chain records each miss.
function sourceReductions(source: EphemerisSource, times: readonly Time[]): SourceReductions {
	const reductions: ReturnType<typeof astrometricReduction>[] = []
	return { source, at: (index) => (reductions[index] ??= astrometricReduction(source, times[index])) }
}

// Places the bodies of the groups a query asks for and keeps those on the image, with their places at the start and
// end of the exposure when the query gives both. Reads `snapshot` once, so every body uses the same kernels; `names`
// gives the names of the small bodies of the kernels. Yields to the event loop every CHUNK bodies and rejects when
// `signal` aborts.
export async function fieldBodies(snapshot: SpiceKernelSnapshot, names: ReadonlyMap<number, string>, query: FieldBodyQuery, signal?: AbortSignal): Promise<FieldBodies> {
	const list = candidates(snapshot, names, query.layers)
	const exposure = query.start !== undefined && query.end !== undefined
	const times = [query.time, ...(exposure ? [query.start, query.end] : [])].map((time) => timeAt(time, query.location))
	const kernels = snapshotKernels(snapshot)
	let spk: SourceReductions | undefined
	const analytical = sourceReductions(analyticalEphemerisSource, times)
	const bodies: FieldBody[] = []
	let missed = 0

	for (let i = 0; i < list.length; i++) {
		if (i > 0 && i % CHUNK === 0) {
			await yieldToEventLoop()
			signal?.throwIfAborted()
		}

		const candidate = list[i]
		const naif = candidate.naif
		const required: EphemerisBody[] = [
			{ name: candidate.name, naif },
			{ name: '399', naif: 399, dependency: true },
			{ name: '10', naif: 10, dependency: true },
		]

		try {
			const { result, provenance } = computeEphemerisSync({
				kernels,
				mode: 'fast',
				sources: {
					bodies: naif === 10 ? required.slice(1) : required,
					spk: (set: SpkKernelSet) => (spk ??= sourceReductions(spkEphemerisSource(set), times)),
					...(candidate.analytical && { analytical: () => analytical }),
				},
				compute: ({ source, at }) => {
					const state = (t: Time) => source.state(naif, t)
					const place = at(0)(state, candidate.magnitude)
					if (!query.onImage(place.rightAscension, place.declination)) return undefined
					const motion = exposure ? ([at(1)(state), at(2)(state)] as const) : undefined
					return { place, motion }
				},
			})

			if (result) bodies.push({ naif, layer: candidate.layer, name: candidate.name, typeName: candidate.typeName, place: result.place, source: provenance.source, ...(result.motion && { motion: result.motion }) })
		} catch (error) {
			if (!(error instanceof EphemerisUnavailableError)) throw error
			missed++
		}
	}

	return { bodies, missed, loading: snapshot.loading }
}
