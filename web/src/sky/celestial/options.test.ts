import { expect, test } from 'bun:test'
import { restyleReferenceLines } from './options'

test('restyled reference lines take the new colours and keep whether each is drawn', () => {
	const current = { localMeridian: { enabled: false, color: 'gray', lineWidth: 1 }, celestialEquator: { enabled: true, color: 'gray', lineWidth: 1 }, ecliptic: { enabled: true, color: 'gray', lineWidth: 1 } }
	const lines = restyleReferenceLines(current, { localMeridian: { enabled: true, color: 'red', lineWidth: 0.85 }, celestialEquator: { color: 'red' } })
	expect(lines).toEqual({ localMeridian: { enabled: false, color: 'red', lineWidth: 0.85 }, celestialEquator: { enabled: true, color: 'red', lineWidth: 1 }, ecliptic: { enabled: true, color: 'gray', lineWidth: 1 } })
	expect(current.celestialEquator.color).toBe('gray')
})
