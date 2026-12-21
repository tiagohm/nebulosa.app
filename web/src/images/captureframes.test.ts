import { expect, test } from 'bun:test'
import type { CaptureFrameSummary } from 'api'
import { captureFrameThumbnailUrl, DEVIATION_MIN_FRAMES, frameDeviation, frameFileText, measuredFrameLookup, namesFrameConnection } from './captureframes'

// A saved light frame of a session, measured with a half-flux diameter when one is given.
function frame(generation: number, hfd?: number, sessionId = 'session'): CaptureFrameSummary {
	return {
		frameId: `${sessionId}:${generation}`,
		origin: 'capture',
		sequence: generation,
		revision: generation,
		connectionId: 'connection',
		deviceId: 'camera',
		cameraName: 'Camera',
		sessionId,
		generation,
		time: generation,
		frameType: 'LIGHT',
		...(hfd !== undefined && { metrics: { stars: 100, hfd, background: 0.01, noise: 0.001 } }),
		file: 'saved',
		availability: 'file',
	}
}

test('the deviation of a frame is taken over the measured frames of its session, once each, with at least five', () => {
	const frames = [frame(1, 2), frame(2, 2.1), frame(3, 1.9), frame(4, 2), frame(5, 2.4), frame(6, 9, 'other'), frame(7)]

	expect(frameDeviation(frames, frames[4])).toEqual({ ratio: expect.closeTo(0.2, 12), median: 2, count: 5 })
	expect(frameDeviation(frames, frames[2])!.ratio).toBeCloseTo(-0.05, 12)
	// The frame of another session and the unmeasured one are never compared.
	expect(frameDeviation(frames, frames[5])).toBeUndefined()
	expect(frameDeviation(frames, frames[6])).toBeUndefined()
	// The same frame listed twice, as the Latest card and a saved card, counts once.
	expect(frameDeviation([...frames.slice(0, DEVIATION_MIN_FRAMES - 1), frames[0]], frames[0])).toBeUndefined()
	// A median of an even count is the mean of the two middle values.
	expect(frameDeviation([...frames, frame(8, 3)], frames[4])).toMatchObject({ median: 2.05, count: 6 })
})

test('a measurement reads with its own frame, else with a frame of its capture session, never of another session', () => {
	const lookup = measuredFrameLookup([undefined, frame(3), frame(2), frame(1), frame(1, undefined, 'other')])
	expect(lookup('session:1', 'session')?.generation).toBe(1)
	// A frame a newer preview replaced, or that no page fetched, reads with its session's newest frame.
	expect(lookup('session:9', 'session')?.generation).toBe(3)
	expect(lookup('other:1', 'other')?.sessionId).toBe('other')
	expect(lookup('third:1', 'third')).toBeUndefined()
})

test('the file of a frame is one row: saved with its name, in memory as a preview, or why it cannot be opened', () => {
	expect(frameFileText({ availability: 'file', file: 'saved', fileName: 'M31_0001.fits' })).toEqual({ text: 'Saved · M31_0001.fits', failed: false })
	expect(frameFileText({ availability: 'memory', file: 'saved', fileName: 'M31_0001.fits' }).text).toBe('Saved · M31_0001.fits')
	expect(frameFileText({ availability: 'saving', file: 'saving', fileName: 'M31_0002.fits' }).text).toBe('Saving · M31_0002.fits')
	expect(frameFileText({ availability: 'memory' })).toEqual({ text: 'In memory (preview)', failed: false })
	expect(frameFileText({ availability: 'unavailable', reason: 'fileMissing', file: 'saved', fileName: 'M31_0001.fits' })).toEqual({ text: 'Saved file missing', failed: true })
	expect(frameFileText({ availability: 'unavailable', reason: 'expired' })).toEqual({ text: 'No longer in memory', failed: true })
	expect(frameFileText({ availability: 'memory', file: 'failed' })).toEqual({ text: 'Save failed · in memory', failed: true })
})

test('the connection of a frame is named only when another one is open, or its own is not', () => {
	expect(namesFrameConnection('a', [{ id: 'a' }])).toBeFalse()
	expect(namesFrameConnection('a', [{ id: 'a' }, { id: 'b' }])).toBeTrue()
	expect(namesFrameConnection('a', [{ id: 'b' }])).toBeTrue()
	expect(namesFrameConnection('a', [])).toBeTrue()
})

test('the thumbnail of a frame is a route of the frame', () => {
	expect(captureFrameThumbnailUrl('session:1')).toBe('/api/capture-frames/frames/session%3A1/thumbnail')
})
