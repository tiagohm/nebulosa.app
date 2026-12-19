import { expect, test } from 'bun:test'
import type { GuidingTelemetrySample } from 'api'
import { guidingRms } from './GuidingGraph'

// A guide step with its RA and DEC errors in pixels, lost or not.
function step(cursor: number, raDistance: number, decDistance: number, lost = false): GuidingTelemetrySample {
	const axis = { duration: 0, limited: false }
	return { cursor, frameId: cursor, timestamp: cursor, lost, calibrationGeneration: 1, phase: 'guiding', dx: 0, dy: 0, raDistance, decDistance, ra: axis, dec: axis, snr: 20, mass: 1000, hfd: 2 }
}

test('the RMS errors of the steps that measured the star, per axis and in total, in the scaled unit', () => {
	const rms = guidingRms([step(1, 1, -2), step(2, -3, 2), step(3, 50, 50, true)], 2)!

	// RA √((2² + 6²) / 2) = √20, DEC √((4² + 4²) / 2) = 4, total √(20 + 16) = 6.
	expect(rms.ra).toBeCloseTo(Math.sqrt(20), 12)
	expect(rms.dec).toBeCloseTo(4, 12)
	expect(rms.total).toBeCloseTo(6, 12)
	expect(guidingRms([step(1, 1, 1, true)], 1)).toBeUndefined()
})
