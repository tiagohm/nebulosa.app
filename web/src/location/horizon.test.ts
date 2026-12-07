import { expect, test } from 'bun:test'
import { parseHorizon } from './horizon'

test('a horizon file is one azimuth and altitude per line, with comments, blank lines, and any separator', () => {
	const text = '# Backyard\n// from the roof\n\n180 30\n0\t10\n90,25\n270; 5\n360 12\n90 20\n'
	expect(parseHorizon(text)).toEqual({
		ok: true,
		points: [
			{ azimuth: 0, altitude: 12 },
			{ azimuth: 90, altitude: 25 },
			{ azimuth: 180, altitude: 30 },
			{ azimuth: 270, altitude: 5 },
		],
	})
})

test('a line that is not a point in range, and a file without points, are refused', () => {
	expect(parseHorizon('0 10\n90 x\n')).toEqual({ ok: false, error: 'Line 2 is not an azimuth from 0° to 360° and an altitude from −90° to 90°' })
	expect(parseHorizon('0 10 5\n')).toMatchObject({ ok: false, error: expect.stringContaining('Line 1') })
	expect(parseHorizon('400 10\n')).toMatchObject({ ok: false })
	expect(parseHorizon('# nothing\n\n')).toEqual({ ok: false, error: 'The file has no point' })
})
