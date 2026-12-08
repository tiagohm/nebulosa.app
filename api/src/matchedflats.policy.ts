import { angleSeparation, ROTATOR_ANGLE_TOLERANCE, wrapDegrees } from './calibrationlibrary.compatibility'
import type { FrameCaptureSettings, LightFrameRecord } from './captureframes'

// Pure rules of the flats matched to the lights: the configurations a night of saved lights used, each a group of the same
// binning, gain, offset, readout mode, rotator, and mechanical angle within a tolerance, with the filters its lights went
// through. A flat must be taken in the same configuration as its lights, the rotator back at their angle, so each
// configuration is one Flat Wizard session. Angles are degrees, instants Unix milliseconds.

// Largest difference of mechanical angle, degrees, between lights of one configuration: the tolerance the Calibration
// Library matches flats to lights with, since a flat at half a degree from its lights still matches their vignetting and
// dust.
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
	// Stable key of the configuration among those of the same lights.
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

// Returns the configurations of lights, in the order of their first light. Lights of the same settings and rotator whose
// mechanical angles are within tolerance of the first of a run, sorted by angle and across north, are one configuration,
// at the circular mean of their angles.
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
		for (const run of angleRuns(members, tolerance)) {
			const angles = run.flatMap((light) => (light.capture?.rotator ? [light.capture.rotator.angle] : []))
			const angle = angles.length > 0 ? meanAngle(angles) : undefined
			const rotator = capture.rotator && angle !== undefined ? { ...(capture.rotator.equipmentId !== undefined && { equipmentId: capture.rotator.equipmentId }), angle } : undefined
			const { binX, binY, gain, offset, readoutMode } = capture
			configurations.push({
				key: angle === undefined ? key : `${key}@${angle.toFixed(1)}`,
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

// Splits lights of one base into runs of mechanical angles within tolerance of the first of each run, by angle in
// [0°, 360°); the last run joins the first when the first's lights are within tolerance of its first across north, so a
// rotator standing at 0° makes one run. Lights without a rotator are one run.
function angleRuns(lights: readonly LightFrameRecord[], tolerance: number): LightFrameRecord[][] {
	const angleOf = (light: LightFrameRecord) => {
		const angle = light.capture?.rotator?.angle
		return angle === undefined ? undefined : wrapDegrees(angle)
	}
	const sorted = lights.toSorted((a, b) => (angleOf(a) ?? 0) - (angleOf(b) ?? 0))
	const runs: LightFrameRecord[][] = []

	for (const light of sorted) {
		const run = runs.at(-1)
		const angle = angleOf(light)
		const start = run && angleOf(run[0])
		if (run && (angle === undefined || start === undefined || angle - start <= tolerance)) run.push(light)
		else runs.push([light])
	}

	const first = runs[0]
	const last = runs.at(-1)
	const start = last && angleOf(last[0])

	if (
		runs.length > 1 &&
		last &&
		start !== undefined &&
		first.every((light) => {
			const angle = angleOf(light)
			return angle !== undefined && angleSeparation(angle, start) <= tolerance
		})
	) {
		last.push(...first)
		runs.shift()
	}

	return runs
}

// Returns the circular mean of mechanical angles in degrees, in [0°, 360°) to a thousandth of a degree, so angles either
// side of north average near 0° rather than near 180°; angles must not be empty.
function meanAngle(angles: readonly number[]) {
	let x = 0
	let y = 0

	for (const angle of angles) {
		const radians = (angle * Math.PI) / 180
		x += Math.cos(radians)
		y += Math.sin(radians)
	}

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
			const filter: { -readonly [K in keyof LightConfigurationFilter]: LightConfigurationFilter[K] } = { lights, newest }
			if (name !== undefined) filter.name = name
			if (geometry) filter.geometry = geometry
			return filter
		})
}
