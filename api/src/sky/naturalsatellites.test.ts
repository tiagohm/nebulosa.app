import { expect, test } from 'bun:test'
import { isNaturalSatelliteCode, MAJOR_MOONS, NATURAL_SATELLITES, naturalSatellite, planetOf, searchNaturalSatellites } from './naturalsatellites'

test('natural satellites are the moons of the NAIF names, provisional codes included', () => {
	expect([501, 505, 901, 55501, 65067, 401].every(isNaturalSatelliteCode)).toBeTrue()
	expect([0, 5, 10, 301, 399, 599, 999, 2000001, 20000433].some(isNaturalSatelliteCode)).toBeFalse()
	expect(NATURAL_SATELLITES.some((e) => e.naif === 301 || e.naif === 599)).toBeFalse()
	expect(naturalSatellite(606)).toEqual({ naif: 606, name: 'Titan', planet: '699' })
	expect(naturalSatellite(599)).toBeUndefined()
})

test('a satellite orbits the planet of the leading digit of its code', () => {
	expect(planetOf(401)).toBe('499')
	expect(planetOf(55501)).toBe('599')
	expect(planetOf(85051)).toBe('899')
	expect(planetOf(901)).toBe('999')
})

test('the major moons are those of the giant planets with a theory', () => {
	expect(MAJOR_MOONS.map((e) => e.name)).toEqual(['Io', 'Europa', 'Ganymede', 'Callisto', 'Mimas', 'Enceladus', 'Tethys', 'Dione', 'Rhea', 'Titan', 'Hyperion', 'Iapetus', 'Ariel', 'Umbriel', 'Titania', 'Oberon', 'Miranda', 'Triton'])
})

test('a search finds the code first, then names starting with the text, then containing it', () => {
	expect(searchNaturalSatellites('', 10)).toEqual([])
	expect(searchNaturalSatellites('505', 10).map((e) => e.name)).toEqual(['Amalthea'])
	const ti = searchNaturalSatellites('ti', 50).map((e) => e.name.toLowerCase().startsWith('ti'))
	expect(ti[0]).toBeTrue()
	expect(ti.includes(false)).toBeTrue()
	expect(ti.indexOf(false)).toBe(ti.lastIndexOf(true) + 1)
	expect(searchNaturalSatellites('a', 3)).toHaveLength(3)
})
