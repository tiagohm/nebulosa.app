import { altitudeOf, riseTransitSet } from 'nebulosa/src/astronomy/events/horizon'
import { visibilityWindows } from 'nebulosa/src/astronomy/events/visibility'
import { timeToUnixMillis } from 'nebulosa/src/astronomy/time/time'
import type { AstroWeatherNight, AstroWeatherNightRequest } from './astroweather.night'
import { ephemerisUnavailableResponse, EphemerisUnavailableError } from './ephemeris.chain'
import { LruCache } from './lrucache'
import { OBSERVING_PRESETS, type PlanningSite, SEARCH_STEP_DAYS } from './observingplanner.astronomy'
import type { PlanetarySourceErrorCode } from './planetary.source'
import { SiteNightCache, siteNights } from './planetary.visibility'
import {
	DEFAULT_SUN_SEPARATION,
	MINIMUM_SUN_SEPARATION,
	PLANET_ENTRIES,
	PLANET_MODEL_VERSION,
	type PlanetApparition,
	type PlanetApparitionRequest,
	type PlanetCentralMeridian,
	type PlanetElongations,
	type PlanetElongationsRequest,
	type PlanetKernels,
	type PlanetSignature,
	type PlanetSiteNight,
	type PlanetSourceReport,
	type PlanetSourceRequest,
	type PlanetSpan,
	type PlanetState,
	type PlanetStateRequest,
	type PlanetTrack,
	type PlanetTrackRequest,
	type PlanetWindows,
	type PlanetWindowsRequest,
} from './planets.astronomy'
import type { SpiceKernelSnapshot } from './spicekernels.runtime'

// Planet Observing Planner service: read-only predictions of Mercury, Venus, Mars, Uranus, Neptune and Pluto (the disk,
// the information and the moons at an instant, the moons' tracks and greatest elongations over a period, the apparition
// curves over months, and the site's observing windows of a period, with a daylight window for Mercury and Venus
// bounded by a Sun separation). Each answer is computed on request from one ephemeris source per scope (see
// planets.astronomy.ts) and the range answers are kept in bounded in-memory caches whose keys hold every input that
// changes them, the planet, the kernel generation and the offline switch included. Nothing is stored; nothing here
// moves a device, changes the Sky clock or a site, starts an operation, or asks a remote service.

// Stable codes of the planner's error responses: 503 when the kernel set kept changing during a computation
// (generationChanged).
export type PlanetErrorCode = PlanetarySourceErrorCode

// Dependencies of the planner.
export interface PlanetPlannerOptions {
	// Kernels of the SPICE Kernel Library and the offline switch.
	readonly kernels: PlanetKernels
	// Night of a site containing an instant (Astro Weather's local night).
	readonly night: (request: AstroWeatherNightRequest) => AstroWeatherNight
}

// Track answers kept: a few tabs, each with a planet and a period.
const TRACK_CACHE_LIMIT = 12

// Elongation answers kept.
const ELONGATIONS_CACHE_LIMIT = 12

// Apparition answers kept: a few tabs, each with a planet, a span and a site.
const APPARITION_CACHE_LIMIT = 8

// Window answers kept.
const WINDOWS_CACHE_LIMIT = 12

// Default step of the Mars central meridian table, minutes.
const DEFAULT_MERIDIAN_STEP = 30

// Read-only predictions of the planner's planets.
export class PlanetPlannerService {
	readonly #tracks = new LruCache<PlanetTrack>(TRACK_CACHE_LIMIT)
	readonly #elongations = new LruCache<PlanetElongations>(ELONGATIONS_CACHE_LIMIT)
	readonly #apparitions = new LruCache<PlanetApparition>(APPARITION_CACHE_LIMIT)
	readonly #windows = new LruCache<PlanetWindows>(WINDOWS_CACHE_LIMIT)
	// Nights of the sites, which hold a whole range of nights where the provider keeps fewer.
	readonly #nights: SiteNightCache

	constructor(readonly options: PlanetPlannerOptions) {
		this.#nights = new SiteNightCache(options.night, options.kernels)
	}

	// The disk and information (planet scope), the moons (moons scope) and the kernel moons at an instant, with the
	// apparent orbits of the kernel moons asked for; never cached.
	state({ planet, time, kernelOrbits, kernelMoon }: PlanetStateRequest, signal?: AbortSignal): Promise<PlanetState> {
		return PLANET_ENTRIES[planet].state(this.options.kernels, time, signal, kernelOrbits, kernelMoon)
	}

	// The sampled tracks of the moons over a range, cached by planet, range and kernel identity.
	async track(request: PlanetTrackRequest, signal?: AbortSignal): Promise<PlanetTrack> {
		const cached = this.#tracks.get(rangeKey('track', request, this.options.kernels.current()))
		if (cached) return cached

		const { sourced, ...track } = await PLANET_ENTRIES[request.planet].track(this.options.kernels, request, signal)
		const answer: PlanetTrack = { ...track, signature: signatureOf(request.planet, 'moons', sourced) }
		this.#tracks.set(rangeKey('track', request, sourced.snapshot), answer)
		return answer
	}

	// The greatest elongations of the moons over a range, cached by planet, range and kernel identity.
	async elongations(request: PlanetElongationsRequest, signal?: AbortSignal): Promise<PlanetElongations> {
		const cached = this.#elongations.get(rangeKey('elongations', request, this.options.kernels.current()))
		if (cached) return cached

		const { sourced, ...elongations } = await PLANET_ENTRIES[request.planet].elongations(this.options.kernels, request, signal)
		const answer: PlanetElongations = { ...elongations, signature: signatureOf(request.planet, 'moons', sourced) }
		this.#elongations.set(rangeKey('elongations', request, sourced.snapshot), answer)
		return answer
	}

	// The apparition curves over a range, cached by planet, range, site and kernel identity.
	async apparition(request: PlanetApparitionRequest, signal?: AbortSignal): Promise<PlanetApparition> {
		const key = (snapshot: SpiceKernelSnapshot) => JSON.stringify([rangeKey('apparition', request, snapshot), placeOf(request.site)])
		const cached = this.#apparitions.get(key(this.options.kernels.current()))
		if (cached) return cached

		const { sourced, ...apparition } = await PLANET_ENTRIES[request.planet].apparition(this.options.kernels, request, signal)
		const answer: PlanetApparition = { ...apparition, signature: signatureOf(request.planet, 'planet', sourced) }
		this.#apparitions.set(key(sourced.snapshot), answer)
		return answer
	}

	// The site's observing windows over a period, cached by every input and the kernel identity: the twilight windows
	// of the planetary preset, the daylight windows of Mercury and Venus outside the Sun limit (never below
	// MINIMUM_SUN_SEPARATION), the transits, and the Mars central meridian over the twilight windows.
	async windows(request: PlanetWindowsRequest, signal?: AbortSignal): Promise<PlanetWindows> {
		const entry = PLANET_ENTRIES[request.planet]
		const { features } = entry
		const sunLimit = features.daylight ? Math.max(MINIMUM_SUN_SEPARATION, request.sunLimit ?? DEFAULT_SUN_SEPARATION) : undefined
		const meridianStep = (request.meridianStep ?? DEFAULT_MERIDIAN_STEP) * 60_000
		const key = (snapshot: SpiceKernelSnapshot) => JSON.stringify([rangeKey('windows', request, snapshot), placeOf(request.site), sunLimit ?? null, features.centralMeridian ? meridianStep : null])
		const cached = this.#windows.get(key(this.options.kernels.current()))
		if (cached) return cached

		const snapshot = this.options.kernels.current()
		const { minimumAltitude } = OBSERVING_PRESETS.planetary
		const nights = await siteNights(this.#nights.night, request.site, features.code, request.start, request.end, snapshot, signal)

		const prepared = nights.map(({ planning, night }): Omit<PlanetSiteNight, 'centralMeridians'> => {
			const bodyAt = planning.bodyAt(features.code)
			const passage = riseTransitSet(bodyAt, planning.location, planning.start)
			const transit = passage.transit && { time: timeToUnixMillis(passage.transit), altitude: altitudeOf(bodyAt(passage.transit), passage.transit, planning.location) }
			let daylight: PlanetSpan[] | undefined

			if (sunLimit !== undefined) {
				const found = visibilityWindows(bodyAt, planning.location, planning.start, planning.end, { minimumAltitude, minimumSunSeparation: sunLimit }, { sunAt: planning.sunAt, step: SEARCH_STEP_DAYS })
				daylight = found.map((e) => ({ start: timeToUnixMillis(e.start), end: timeToUnixMillis(e.end) }))
			}

			return { eveningDate: night.eveningDate, start: night.start, end: night.end, sunset: night.sunset, sunrise: night.sunrise, twilight: night.windows, daylight, transit }
		})

		let result: PlanetSiteNight[] = prepared
		let signature: PlanetSignature | undefined

		if (features.centralMeridian) {
			const times = prepared.map((night) => night.twilight.flatMap((window) => meridianTimes(window, meridianStep)))
			const meridians = await entry.meridians(this.options.kernels, times.flat(), signal)
			let index = 0
			result = prepared.map((night, i) => Object.assign(night, { centralMeridians: times[i].map((time): PlanetCentralMeridian => ({ time, value: meridians.values[index++] })) }))
			signature = meridians.signature
		}

		const answer: PlanetWindows = { planet: request.planet, start: request.start, end: request.end, ...(sunLimit !== undefined && { sunLimit }), nights: result, ...(signature && { signature }) }
		this.#windows.set(key(snapshot), answer)
		return answer
	}

	// Readiness of the kernels over a range for the planet and for the moons; never cached.
	source(request: PlanetSourceRequest): PlanetSourceReport {
		return PLANET_ENTRIES[request.planet].source(this.options.kernels.current(), request)
	}
}

// The instants of a window at a step from its start, its end included.
function meridianTimes({ start, end }: PlanetSpan, step: number) {
	const times: number[] = []
	for (let time = start; time < end; time += step) times.push(time)
	times.push(end)
	return times
}

// The signature of a sourced answer.
function signatureOf(planet: PlanetStateRequest['planet'], scope: PlanetSignature['scope'], { source, snapshot }: { readonly source: PlanetSignature['source']; readonly snapshot: SpiceKernelSnapshot }): PlanetSignature {
	return { modelVersion: PLANET_MODEL_VERSION, planet, scope, source, offline: snapshot.offline, generation: snapshot.generation }
}

// The place and zone of a site in a cache key, or null.
function placeOf(site: PlanningSite | undefined) {
	return site ? [site.latitude, site.longitude, site.elevation, site.timeZone] : null
}

// Cache key of a range answer: what it is, the model version, the planet, the range, and the kernel identity.
function rangeKey(kind: string, { planet, start, end }: { readonly planet: string; readonly start: number; readonly end: number }, snapshot: SpiceKernelSnapshot) {
	return JSON.stringify([kind, PLANET_MODEL_VERSION, planet, start, end, snapshot.offline, snapshot.generation])
}

// Answers a computation, turning an unavailable kernel source into 503 with its reason and the state it lacked.
async function answer(compute: () => Promise<unknown>): Promise<Response> {
	try {
		return Response.json(await compute())
	} catch (error) {
		if (!(error instanceof EphemerisUnavailableError)) throw error
		return ephemerisUnavailableResponse(error)
	}
}

// Routes of the Planet Observing Planner. A request that left stops between chunks and is not answered; a computation
// answers 503 generationChanged when the kernels kept changing during it.
export function createPlanetRoutes(service: PlanetPlannerService) {
	return {
		'/api/planets/state': {
			// The disk, the information and the moons at the instant of the body (PlanetStateRequest → PlanetState).
			POST: async (req) => {
				const request = (await req.json()) as PlanetStateRequest
				return answer(() => service.state(request, req.signal))
			},
		},
		'/api/planets/track': {
			// The moon tracks over the range of the body (PlanetTrackRequest → PlanetTrack).
			POST: async (req) => {
				const request = (await req.json()) as PlanetTrackRequest
				return answer(() => service.track(request, req.signal))
			},
		},
		'/api/planets/elongations': {
			// The greatest elongations over the range of the body (PlanetElongationsRequest → PlanetElongations).
			POST: async (req) => {
				const request = (await req.json()) as PlanetElongationsRequest
				return answer(() => service.elongations(request, req.signal))
			},
		},
		'/api/planets/apparition': {
			// The apparition curves over the range of the body (PlanetApparitionRequest → PlanetApparition).
			POST: async (req) => {
				const request = (await req.json()) as PlanetApparitionRequest
				return answer(() => service.apparition(request, req.signal))
			},
		},
		'/api/planets/windows': {
			// The site's observing windows over the period of the body (PlanetWindowsRequest → PlanetWindows).
			POST: async (req) => {
				const request = (await req.json()) as PlanetWindowsRequest
				return answer(() => service.windows(request, req.signal))
			},
		},
		'/api/planets/source': {
			// Readiness of the kernels over the range of the body for each scope (PlanetSourceRequest → PlanetSourceReport).
			POST: async (req) => Response.json(service.source((await req.json()) as PlanetSourceRequest)),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
