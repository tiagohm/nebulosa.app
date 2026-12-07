import { describe, expect, test } from 'bun:test'
import { deg } from 'nebulosa/src/math/units/angle'
import { hasMountLimits, mountHorizon, mountLimitViolation, needsAltitude, siteAt } from './mountlimits.policy'

// A 30° wall over the east, open to the west, at Home.
const HORIZON = mountHorizon('Home', [
	{ azimuth: 10, altitude: 30 },
	{ azimuth: 170, altitude: 30 },
	{ azimuth: 190, altitude: 0 },
	{ azimuth: 350, altitude: 0 },
])

function at(altitude: number, azimuth: number, declination = 0) {
	return { altitude: deg(altitude), azimuth: deg(azimuth), declination: deg(declination) }
}

describe('position', () => {
	test('the horizon wins over a lower floor, and a higher floor over the horizon', () => {
		expect(mountLimitViolation(at(20, 90), { horizon: HORIZON })).toEqual({ kind: 'horizon', message: 'below the horizon of Home (30.0° at azimuth 90.0°)' })
		expect(mountLimitViolation(at(35, 90), { horizon: HORIZON })).toBeUndefined()
		expect(mountLimitViolation(at(5, 270), { horizon: HORIZON })).toBeUndefined()
		expect(mountLimitViolation(at(5, 270), { horizon: HORIZON, declaration: { minimumAltitude: 10 } })).toEqual({ kind: 'minimumAltitude', message: 'below the minimum altitude of 10.0°' })
		expect(mountLimitViolation(at(-1, 270), {})).toMatchObject({ kind: 'minimumAltitude' })
	})

	test('the maximum altitude and the declination range are the declared ones', () => {
		const declaration = { maximumAltitude: 80, minimumDeclination: -30, maximumDeclination: 85 }
		expect(mountLimitViolation(at(85, 270), { declaration })).toEqual({ kind: 'maximumAltitude', message: 'above the maximum altitude of 80.0°' })
		expect(mountLimitViolation(at(40, 270, 88), { declaration })).toEqual({ kind: 'maximumDeclination', message: 'above the maximum declination of 85.0°' })
		expect(mountLimitViolation(at(40, 180, -40), { declaration })).toEqual({ kind: 'minimumDeclination', message: 'below the minimum declination of -30.0°' })
		expect(mountLimitViolation(at(40, 180, 10), { declaration })).toBeUndefined()
	})

	test('without a site only the declination is judged', () => {
		const declaration = { minimumAltitude: 30, maximumDeclination: 85 }
		expect(mountLimitViolation(at(-60, 0, 10), { declaration }, false)).toBeUndefined()
		expect(mountLimitViolation(at(-60, 0, 88), { declaration }, false)).toMatchObject({ kind: 'maximumDeclination' })
		expect(needsAltitude({ declaration })).toBeTrue()
		expect(needsAltitude({ declaration: { maximumDeclination: 85 } })).toBeFalse()
		expect(hasMountLimits({ declaration: {} })).toBeFalse()
		expect(hasMountLimits({ horizon: HORIZON })).toBeTrue()
	})

	test('the horizon wraps through north', () => {
		const north = mountHorizon('Home', [
			{ azimuth: 350, altitude: 40 },
			{ azimuth: 10, altitude: 40 },
			{ azimuth: 180, altitude: 0 },
		])
		expect(mountLimitViolation(at(35, 0), { horizon: north })).toMatchObject({ kind: 'horizon' })
		expect(mountLimitViolation(at(35, 180), { horizon: north })).toBeUndefined()
		expect(mountHorizon('Empty', [])).toBeUndefined()
	})
})

describe('past the meridian', () => {
	// Where a German mount points: the hour angle in minutes of time and the side of the pier it stands on.
	function pointed(minutes: number, pierSide: 'EAST' | 'WEST' | 'NEITHER' | undefined) {
		return { ...at(40, 180), hourAngle: deg(minutes / 4), ...(pierSide && { pierSide }) }
	}

	const declaration = { pastMeridianMinutes: 10 }

	test('on the west side the hour angle past the meridian is the hour angle, and on the east side its opposite', () => {
		expect(mountLimitViolation(pointed(10.5, 'WEST'), { declaration })).toEqual({ kind: 'pastMeridian', message: '10.5 min past the meridian on the west side of the pier, beyond the limit of 10.0 min' })
		expect(mountLimitViolation(pointed(9.5, 'WEST'), { declaration })).toBeUndefined()
		expect(mountLimitViolation(pointed(-60, 'WEST'), { declaration })).toBeUndefined()
		expect(mountLimitViolation(pointed(-10.5, 'EAST'), { declaration })).toEqual({ kind: 'pastMeridian', message: '10.5 min past the meridian on the east side of the pier, beyond the limit of 10.0 min' })
		expect(mountLimitViolation(pointed(-9.5, 'EAST'), { declaration })).toBeUndefined()
		expect(mountLimitViolation(pointed(60, 'EAST'), { declaration })).toBeUndefined()
	})

	test('a negative limit stops the mount before the meridian on either side', () => {
		const early = { pastMeridianMinutes: -10 }
		expect(mountLimitViolation(pointed(-5, 'WEST'), { declaration: early })).toEqual({ kind: 'pastMeridian', message: '-5.0 min past the meridian on the west side of the pier, beyond the limit of -10.0 min' })
		expect(mountLimitViolation(pointed(-15, 'WEST'), { declaration: early })).toBeUndefined()
		expect(mountLimitViolation(pointed(5, 'EAST'), { declaration: early })).toMatchObject({ kind: 'pastMeridian' })
		expect(mountLimitViolation(pointed(15, 'EAST'), { declaration: early })).toBeUndefined()
	})

	test('a position without an hour angle or a known side of the pier is never judged on it', () => {
		expect(mountLimitViolation(pointed(30, 'NEITHER'), { declaration })).toBeUndefined()
		expect(mountLimitViolation(pointed(30, undefined), { declaration })).toBeUndefined()
		expect(mountLimitViolation(at(40, 180), { declaration })).toBeUndefined()
		expect(hasMountLimits({ declaration })).toBeTrue()
		expect(needsAltitude({ declaration })).toBeFalse()
	})
})

describe('site', () => {
	const sites = [
		{ id: 'home', latitude: -22.5, longitude: -45.5 },
		{ id: 'near', latitude: -22.505, longitude: -45.5 },
		{ id: 'far', latitude: 40, longitude: -3 },
	]

	test('the nearest saved site within a kilometer matches, and none beyond it', () => {
		expect(siteAt(sites, -22.5, -45.5)?.id).toBe('home')
		expect(siteAt(sites, -22.504, -45.5)?.id).toBe('near')
		expect(siteAt(sites, -22.5, -45.509)?.id).toBe('home')
		expect(siteAt(sites, -22.52, -45.5)).toBeUndefined()
		expect(siteAt([], 0, 0)).toBeUndefined()
	})
})
