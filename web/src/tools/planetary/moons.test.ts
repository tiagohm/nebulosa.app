import { expect, test } from 'bun:test'
import type { KernelMoonState } from 'api'
import { kernelMoonDetail, kernelMoonName, kernelMoonRequest, kernelOrbitRequest, majorMoonDetail, type MajorMoonState, orbitDisplay, orbitShown, selectedMoon, viewHalfWidth } from './moons'

function kernelMoon(code: number, east: number, north = 0): KernelMoonState {
	return { code, east, north, depth: -1, separation: 1e-4, positionAngle: 0.5, distance: 0.001, elements: { period: 0.498, semiMajorAxis: 0.0012, eccentricity: 0.003, inclination: 0.007 }, kernels: ['jup365'] }
}

test('the widest view reaches the farthest kernel moon in whole 1-2-5 steps', () => {
	expect(viewHalfWidth(30, undefined)).toBe(30)
	expect(viewHalfWidth(30, [kernelMoon(505, 2.5)])).toBe(30)
	// Himalia about 160 radii away: 184 with the margin, so the next step is 200.
	expect(viewHalfWidth(30, [kernelMoon(505, 2.5), kernelMoon(506, 120, -106)])).toBe(200)
	expect(viewHalfWidth(30, [kernelMoon(517, 400)])).toBe(500)
})

test('kernel moons are named by the fixed table or by their kernels', () => {
	expect(kernelMoonName(505)).toBe('Amalthea')
	expect(kernelMoonName(2000001, new Map([[2000001, 'Mystery']]))).toBe('Mystery')
	expect(kernelMoonName(2000002)).toBe('2000002')
	expect(kernelMoonDetail(kernelMoon(505, 2.5))).toMatchObject({ name: 'Amalthea', code: 505, source: 'jup365', elements: { period: 0.498 } })
})

test('a selection finds its moon in the answer, or nothing once it is gone', () => {
	const major = [{ moon: 'io' }, { moon: 'europa' }]
	const kernel = [kernelMoon(505, 2.5)]
	expect(selectedMoon('europa', major, kernel)).toBe(major[1])
	expect(selectedMoon(505, major, kernel)).toBe(kernel[0])
	expect(selectedMoon(506, major, kernel)).toBeUndefined()
	expect(selectedMoon('titan', major, kernel)).toBeUndefined()
	expect(selectedMoon(undefined, major, kernel)).toBeUndefined()
})

test('a major moon names its state and where its position comes from', () => {
	const moon: MajorMoonState = { separation: 1e-4, positionAngle: 1, distance: 0.0028, depth: 3, disk: 'transit', eclipse: 'penumbra', magnitude: 5 }
	expect(majorMoonDetail('io', 'Io', 501, moon, 'Jupiter', { kind: 'analytical' }, 'L1.2 theory')).toMatchObject({ name: 'Io', status: "In transit over Jupiter, in Jupiter's penumbra", source: 'L1.2 theory', magnitude: 5 })
	expect(majorMoonDetail('io', 'Io', 501, { ...moon, disk: 'clear', eclipse: 'umbra' }, 'Jupiter', { kind: 'spk', kernels: { io: ['jup365'] } }, 'L1.2 theory')).toMatchObject({ status: "In Jupiter's shadow", source: 'jup365' })
	expect(majorMoonDetail('io', 'Io', 501, { ...moon, disk: 'clear', eclipse: 'none' }, 'Jupiter', { kind: 'analytical' }, 'L1.2 theory').status).toBeUndefined()
})

test('a view asks for the selected kernel moon orbit, every one, or none, and draws the orbits of the same moons', () => {
	expect(orbitDisplay(true, false)).toBe('selected')
	expect(orbitDisplay(true, true)).toBe('all')
	expect(orbitDisplay(false, true)).toBe('none')
	expect(kernelOrbitRequest(undefined, 'selected', true)).toBeUndefined()
	expect(kernelOrbitRequest('io', 'selected', true)).toBeUndefined()
	expect(kernelOrbitRequest(505, 'selected', true)).toEqual([505])
	expect(kernelOrbitRequest(505, 'all', true)).toBe('all')
	expect(kernelOrbitRequest(505, 'all', false)).toBeUndefined()
	expect(kernelOrbitRequest(505, 'none', true)).toBeUndefined()
	expect(orbitShown('io', 'io', 'selected')).toBeTrue()
	expect(orbitShown('europa', 'io', 'selected')).toBeFalse()
	expect(orbitShown(505, undefined, 'all')).toBeTrue()
	expect(orbitShown('io', 'io', 'none')).toBeFalse()
	expect(kernelMoonRequest(505, 'none', true)).toEqual({ kernelMoon: 505 })
	expect(kernelMoonRequest(505, 'selected', true)).toEqual({ kernelOrbits: [505], kernelMoon: 505 })
	expect(kernelMoonRequest('io', 'all', true)).toEqual({ kernelOrbits: 'all' })
	expect(kernelMoonRequest(505, 'all', false)).toEqual({})
})
