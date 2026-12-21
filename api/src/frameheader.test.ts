import { expect, test } from 'bun:test'
import { deg } from 'nebulosa/src/math/units/angle'
import { completeFrameHeader, frameHeaderCards, frameHeaderFacts } from './frameheader'

// A minimal FITS file of one 8-bit pixel, with the cards given before END.
function fits(...cards: readonly string[]) {
	const header = ['SIMPLE  =                    T', 'BITPIX  =                    8', 'NAXIS   =                    2', 'NAXIS1  =                    1', 'NAXIS2  =                    1', ...cards, 'END']
		.map((card) => card.padEnd(80))
		.join('')
		.padEnd(2880)
	const data = Buffer.alloc(2880)
	data[0] = 42
	return Buffer.concat([Buffer.from(header, 'latin1'), data])
}

// Cards of the primary header of a FITS file.
function cardsOf(data: Buffer) {
	return data.subarray(0, 2880).toString('latin1').match(/.{80}/g)!
}

test('the facts map to the keywords of the Alpaca header', () => {
	const cards = frameHeaderCards({ object: 'M 42', filter: 'Ha', rightAscension: deg(83.82), declination: deg(-5.39), pierSide: 'WEST', siteLatitude: deg(-22.5), siteLongitude: deg(-45.25), focuserPosition: 1200, rotatorAngle: 90 })
	expect(cards.map(([key]) => key)).toEqual(['OBJECT', 'FILTER', 'OBJCTRA', 'OBJCTDEC', 'RA', 'DEC', 'EQUINOX', 'PIERSIDE', 'SITELAT', 'SITELONG', 'FOCUSPOS', 'ROTATANG'])
	expect(cards.find(([key]) => key === 'RA')?.[1]).toBeCloseTo(83.82, 9)
})

test('a driver keyword is kept, the object of the request replaces the driver one, and the pixels are unchanged', () => {
	const original = fits("FILTER  = 'L'", "OBJECT  = 'driver'")
	const { parts, completed } = completeFrameHeader(original, { object: 'M 42', filter: 'Ha', focuserPosition: 1200 })
	// The new header, then the pixels of the bytes the driver sent, never copied.
	expect(parts).toHaveLength(2)
	expect(parts[1].buffer).toBe(original.buffer)
	const data = Buffer.concat(parts)
	expect(completed).toBeTrue()
	const cards = cardsOf(data)
	expect(cards.find((card) => card.startsWith('FILTER'))).toStartWith("FILTER  = 'L'")
	expect(cards.find((card) => card.startsWith('OBJECT'))).toStartWith("OBJECT  = 'M 42    '")
	expect(cards.some((card) => card.startsWith('FOCUSPOS'))).toBeTrue()
	expect(data[2880]).toBe(42)
})

test('the focal length of the request is written in millimeters, and never over the one of the driver', () => {
	expect(frameHeaderFacts(undefined, undefined, {}, 0, 530)).toEqual({ focalLength: 530 })
	expect(frameHeaderFacts(undefined, undefined, {}, 0)).toEqual({})
	expect(frameHeaderCards({ focalLength: 530 })).toEqual([['FOCALLEN', 530]])

	const added = cardsOf(Buffer.concat(completeFrameHeader(fits(), { focalLength: 530 }).parts))
	expect(added.find((card) => card.startsWith('FOCALLEN'))).toMatch(/^FOCALLEN= +530(\.0*)? /)

	const kept = cardsOf(Buffer.concat(completeFrameHeader(fits('FOCALLEN=                  400'), { focalLength: 530 }).parts))
	expect(kept.filter((card) => card.startsWith('FOCALLEN'))).toEqual([expect.stringMatching(/^FOCALLEN= +400 /)])
})

test('a payload that cannot be completed keeps the bytes the driver sent', () => {
	const corrupt = Buffer.from('not a frame')
	expect(completeFrameHeader(corrupt, { object: 'M 42' })).toEqual({ parts: [corrupt], completed: false })
	expect(completeFrameHeader(corrupt, {})).toEqual({ parts: [corrupt], completed: true })
})
