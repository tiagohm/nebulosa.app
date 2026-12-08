import { expect, test } from 'bun:test'
import { angleSeparation } from './calibrationlibrary.compatibility'
import type { FrameCaptureSettings, LightFrameRecord } from './captureframes'
import { ANGLE_TOLERANCE, lightConfigurations } from './matchedflats.policy'

const GEOMETRY = { width: 1280, height: 1024, channels: 1 }

function light(frameId: string, time: number, capture?: Partial<FrameCaptureSettings>): LightFrameRecord {
	return { frameId, time, ...(capture && { capture: { binX: 1, binY: 1, gain: 0, offset: 0, readoutMode: '', ...capture } }), geometry: GEOMETRY }
}

test('lights of the same settings, rotator, and angle within the tolerance are one configuration, with their filters', () => {
	const rotator = (angle: number) => ({ rotator: { equipmentId: 'rotator', angle } })
	const { configurations, unrecorded } = lightConfigurations([
		light('a', 1, { filter: 'L', ...rotator(10) }),
		light('b', 2, { filter: 'R', ...rotator(10.3) }),
		light('c', 3, { filter: 'L', ...rotator(10.4) }),
		light('d', 4, { filter: 'L', ...rotator(40) }),
		light('e', 5, { filter: 'L', binX: 2, binY: 2, ...rotator(10) }),
		light('f', 6),
		light('g', 7, { filter: 'Ha', readoutMode: 'RAW16', ...rotator(40.2) }),
	])

	expect(unrecorded).toBe(1)
	expect(configurations.map((configuration) => [configuration.binX, configuration.readoutMode, configuration.rotator?.angle, configuration.lights])).toEqual([
		[1, '', expect.closeTo(10.233, 2), 3],
		[1, '', 40, 1],
		[2, '', 10, 1],
		[1, 'RAW16', 40.2, 1],
	])
	expect(configurations[0].filters).toEqual([
		{ name: 'L', lights: 2, newest: 3, geometry: GEOMETRY },
		{ name: 'R', lights: 1, newest: 2, geometry: GEOMETRY },
	])
	expect(configurations[0].rotator?.equipmentId).toBe('rotator')
	expect(new Set(configurations.map((configuration) => configuration.key)).size).toBe(4)
})

test('lights without a rotator or a wheel are one configuration, the filter in place last', () => {
	const { configurations } = lightConfigurations([light('a', 1, { filter: 'L' }), light('b', 2, {}), light('c', 3, { filter: 'L' })])
	expect(configurations).toHaveLength(1)
	expect(configurations[0]).not.toHaveProperty('rotator')
	expect(configurations[0].filters.map((filter) => [filter.name, filter.lights])).toEqual([
		['L', 2],
		[undefined, 1],
	])
})

test('every light lies within half the tolerance of the angle of its configuration, whose keys never collide', () => {
	const rotator = (angle: number) => ({ rotator: { equipmentId: 'rotator', angle } })
	const angles = [10, ...Array.from({ length: 19 }, () => 10.5), 10.51, 359.8, 0.2, 0.45]
	// Each light goes through a filter of its own, which tells the configuration it joined.
	const lights = angles.map((angle, i) => light(`${i}`, i, { filter: `${i}`, ...rotator(angle) }))
	const { configurations } = lightConfigurations(lights)

	expect(new Set(configurations.map((configuration) => configuration.key)).size).toBe(configurations.length)
	// The lights at 10.5° are never split, the one at 10° is too far from their mean to join them, and of those across north
	// the one at 0.45° is too far from the mean of the others.
	expect(configurations.map((configuration) => [configuration.rotator?.angle, configuration.lights])).toEqual([
		[10, 1],
		[expect.closeTo(10.5, 2), 20],
		[0, 2],
		[0.45, 1],
	])

	for (const configuration of configurations) {
		for (const filter of configuration.filters) expect(angleSeparation(angles[Number(filter.name)], configuration.rotator!.angle)).toBeLessThanOrEqual(ANGLE_TOLERANCE / 2)
	}

	expect(lightConfigurations(lights).configurations.map((configuration) => configuration.key)).toEqual(configurations.map((configuration) => configuration.key))
})

test('lights either side of north are one configuration at the circular mean of their angles', () => {
	const rotator = (angle: number) => ({ rotator: { equipmentId: 'rotator', angle } })
	const { configurations } = lightConfigurations([light('a', 1, { filter: 'L', ...rotator(359.9) }), light('b', 2, { filter: 'L', ...rotator(0.1) }), light('c', 3, { filter: 'L', ...rotator(180) })])
	expect(configurations.map((configuration) => [configuration.rotator?.angle, configuration.lights])).toEqual([
		[0, 2],
		[180, 1],
	])
})
