import type { Writable } from 'nebulosa/src/core/types'
import { angleSeparation, ROTATOR_ANGLE_TOLERANCE, wrapDegrees } from './calibrationlibrary.compatibility'
import type { FrameCaptureSettings, LightFrameRecord } from './captureframes'

// Pure rules of the flats matched to the lights: the configurations a night of saved lights used, each a group of the same
// binning, gain, offset, readout mode, rotator, and mechanical angle within a tolerance, with the filters its lights went
// through. A flat must be taken in the same configuration as its lights, the rotator back at their angle, so each
// configuration is one Flat Wizard session. Angles are degrees, instants Unix milliseconds.

// Tolerance of mechanical angle, degrees, the Calibration Library matches flats to lights with, since a flat at half a degree
// from its lights still matches their vignetting and dust. Every light of a configuration lies within half of it of the
// angle of the configuration, which leaves the other half to the flats taken there.
export const ANGLE_TOLERANCE = ROTATOR_ANGLE_TOLERANCE

// A filter of a configuration.
export interface LightConfigurationFilter {
	// Name of the filter in place; absent for the lights taken without a wheel.
	readonly name?: string
	// Lights taken through it.
	readonly lights: number
	// Newest of them, Unix milliseconds.
	readonly newest: number
	// Geometry of its newest decoded light, which a flat master must share; absent when none was decoded.
	readonly geometry?: LightFrameRecord['geometry']
}

// A configuration of the lights.
export interface LightConfiguration {
	// Stable key of the configuration, unique among those of the same lights.
	readonly key: string
	readonly binX: number
	readonly binY: number
	readonly gain: number
	readonly offset: number
	// Readout mode; empty when the camera has none.
	readonly readoutMode: string
	// Rotator the lights were taken with: its equipment (absent when none), and the mean mechanical angle, degrees.
	readonly rotator?: { readonly equipmentId?: string; readonly angle: number }
	// Lights of the configuration.
	readonly lights: number
	// Filters, by name, the lights without a wheel last.
	readonly filters: readonly LightConfigurationFilter[]
}

// Configurations of a set of lights, with the lights that recorded none.
export interface LightConfigurations {
	readonly configurations: readonly LightConfiguration[]
	// Lights saved before what their capture used was recorded, which match no configuration.
	readonly unrecorded: number
}

// Lights of one base whose mechanical angles lie within a radius of their circular mean.
interface AngleRun {
	// Lights of the run.
	readonly lights: readonly LightFrameRecord[]
	// Circular mean of their mechanical angles, degrees in [0°, 360°) to a thousandth; absent for lights without a rotator.
	readonly angle?: number
	// Mechanical angle the run starts at going east, degrees in [0°, 360°), which no other run of its base shares; absent for
	// lights without a rotator.
	readonly start?: number
}

// Returns the configurations of lights, in the order of their first light. Lights of the same settings and rotator are
// grouped by mechanical angle, across north too, so that every light of a configuration lies within half the tolerance of
// the circular mean of their angles, the angle of the configuration: a flat taken there, and a master the library matches
// to it, stays within the tolerance of each light. Lights at the same angle are never split.
export function lightConfigurations(lights: readonly LightFrameRecord[], tolerance: number = ANGLE_TOLERANCE): LightConfigurations {
	const bases = new Map<string, { readonly capture: FrameCaptureSettings; readonly lights: LightFrameRecord[]; readonly first: number }>()
	let unrecorded = 0

	for (const light of lights) {
		const { capture } = light
		if (!capture) {
			unrecorded++
			continue
		}

		const key = baseKey(capture)
		const base = bases.get(key)
		if (base) base.lights.push(light)
		else bases.set(key, { capture, lights: [light], first: light.time })
	}

	const configurations: (LightConfiguration & { readonly first: number })[] = []

	for (const [key, { capture, lights: members }] of bases) {
		for (const { lights: run, angle, start } of angleRuns(members, tolerance / 2)) {
			const rotator = capture.rotator && angle !== undefined ? { ...(capture.rotator.equipmentId !== undefined && { equipmentId: capture.rotator.equipmentId }), angle } : undefined
			const { binX, binY, gain, offset, readoutMode } = capture
			configurations.push({
				key: start === undefined ? key : `${key}@${start}`,
				binX,
				binY,
				gain,
				offset,
				readoutMode,
				...(rotator && { rotator }),
				lights: run.length,
				filters: filtersOf(run),
				first: Math.min(...run.map((light) => light.time)),
			})
		}
	}

	return { configurations: configurations.sort((a, b) => a.first - b.first).map(({ first: _, ...configuration }) => configuration), unrecorded }
}

// Returns the key of the settings and rotator of a capture, the angle aside.
function baseKey({ binX, binY, gain, offset, readoutMode, rotator }: FrameCaptureSettings) {
	return JSON.stringify([binX, binY, gain, offset, readoutMode, rotator ? (rotator.equipmentId ?? '') : null])
}

// Splits lights of one base into runs whose mechanical angles all lie within radius (degrees) of the circular mean of the
// run. The angles, wrapped to [0°, 360°) and grouped by value, are walked east from the widest gap between them, so a run
// never straddles that gap and a rotator standing at 0° makes one run across north; each value joins the run before it when
// the first and the newest value of the run, its extremes, stay within radius of the mean with it, and starts a new run
// otherwise. Lights without a rotator are one run.
function angleRuns(lights: readonly LightFrameRecord[], radius: number): AngleRun[] {
	const values = new Map<number, LightFrameRecord[]>()

	for (const light of lights) {
		const angle = light.capture?.rotator?.angle
		// A base has a rotator for all of its lights or for none.
		if (angle === undefined) return [{ lights }]
		const value = wrapDegrees(angle)
		const group = values.get(value)
		if (group) group.push(light)
		else values.set(value, [light])
	}

	const angles = values
		.keys()
		.toArray()
		.sort((a, b) => a - b)
	let start = 0
	let widest = -1

	for (let i = 0; i < angles.length; i++) {
		const gap = i + 1 < angles.length ? angles[i + 1] - angles[i] : angles[0] + 360 - angles[i]

		if (gap > widest) {
			widest = gap
			start = (i + 1) % angles.length
		}
	}

	const runs: { lights: LightFrameRecord[]; x: number; y: number; readonly start: number }[] = []

	for (let i = 0; i < angles.length; i++) {
		const angle = angles[(start + i) % angles.length]
		const group = values.get(angle) ?? []
		const radians = (angle * Math.PI) / 180
		const x = group.length * Math.cos(radians)
		const y = group.length * Math.sin(radians)
		const run = runs.at(-1)
		const mean = run && circularMean(run.x + x, run.y + y)

		if (run && mean !== undefined && angleSeparation(run.start, mean) <= radius && angleSeparation(angle, mean) <= radius) {
			for (const light of group) run.lights.push(light)
			run.x += x
			run.y += y
		} else {
			runs.push({ lights: group.slice(), x, y, start: angle })
		}
	}

	return runs.map((run) => ({ lights: run.lights, angle: circularMean(run.x, run.y), start: run.start }))
}

// Returns the circular mean of mechanical angles from the sums of their unit vectors (x the cosines, y the sines), degrees
// in [0°, 360°) to a thousandth of a degree, so angles either side of north average near 0° rather than near 180°; the sums
// must not both be zero.
function circularMean(x: number, y: number) {
	const mean = Math.round(wrapDegrees((Math.atan2(y, x) * 180) / Math.PI) * 1000) / 1000
	return mean === 360 ? 0 : mean
}

// Returns the filters of lights, by name in order of first use, the lights without a wheel last.
function filtersOf(lights: readonly LightFrameRecord[]): LightConfigurationFilter[] {
	const filters = new Map<string | undefined, { lights: number; newest: number; geometry?: LightFrameRecord['geometry'] }>()

	for (const light of lights.toSorted((a, b) => a.time - b.time)) {
		const name = light.capture?.filter
		const filter = filters.get(name) ?? { lights: 0, newest: light.time }
		filter.lights++
		filter.newest = Math.max(filter.newest, light.time)
		if (light.geometry) filter.geometry = light.geometry
		filters.set(name, filter)
	}

	return Array.from(filters)
		.sort(([a], [b]) => Number(a === undefined) - Number(b === undefined))
		.map(([name, { lights, newest, geometry }]) => {
			const filter: Writable<LightConfigurationFilter> = { lights, newest }
			if (name !== undefined) filter.name = name
			if (geometry) filter.geometry = geometry
			return filter
		})
}
