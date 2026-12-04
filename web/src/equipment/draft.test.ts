import { describe, expect, test } from 'bun:test'
import { checkDraft, draftOf, emptyDraft, firstProblem, sameDraft, sensorBlank, typedNumber } from './draft'

const inventory = [
	{ id: 'a', name: 'Main Camera' },
	{ id: 'b', name: 'Guide Camera' },
]

describe('draft', () => {
	test('a number is read with a comma as the decimal dot, blank as not given', () => {
		expect(typedNumber(' 3,76 ')).toBe(3.76)
		expect(typedNumber('')).toBeUndefined()
		expect(typedNumber('x')).toBeNaN()
	})

	test('the draft of an equipment holds its fields as text, and compares field by field', () => {
		const draft = draftOf({ name: 'A', notes: undefined, sensor: { width: 100, height: 50, cfa: 'RGGB' }, archived: true })
		expect(draft).toEqual({ name: 'A', notes: '', width: '100', height: '50', pixelSize: '', cfa: 'RGGB', bits: '', archived: true })
		expect(sameDraft(draft, { ...draft })).toBe(true)
		expect(sameDraft(draft, { ...draft, bits: '16' })).toBe(false)
		expect(sensorBlank(emptyDraft('A'))).toBe(true)
		expect(sensorBlank(draft)).toBe(false)
	})

	test('a valid draft gives its trimmed fields and a declared sensor', () => {
		const check = checkDraft(inventory, 'a', { ...emptyDraft(' Main Camera '), width: '4144', height: '2822', pixelSize: '4,63', bits: '14', cfa: 'RGGB' }, true)
		expect(check).toEqual({ fields: { name: 'Main Camera', sensor: { width: 4144, height: 2822, pixelSize: 4.63, cfa: 'RGGB', bits: 14 }, archived: false }, problems: {} })
	})

	test('every wrong field gets its own problem, the name clash naming the other equipment', () => {
		const check = checkDraft(inventory, 'a', { ...emptyDraft('guide camera'), width: '10.5', pixelSize: '0', bits: '40' }, true)
		expect(check.fields).toBeUndefined()
		expect(check.problems).toEqual({
			name: 'Another equipment is named Guide Camera',
			width: 'Enter a whole number of pixels above 0',
			height: 'Enter the height to declare the sensor, or clear every sensor value',
			pixelSize: 'Enter a pixel size above 0 µm',
			bits: 'Enter a whole bit depth from 1 to 32',
		})
		expect(firstProblem(check.problems)).toBe('Another equipment is named Guide Camera')
	})

	test('a blank name is refused, and the sensor of a device that is not a camera is ignored', () => {
		expect(checkDraft(inventory, 'new', emptyDraft('  '), false).problems).toEqual({ name: 'Enter a name' })
		expect(checkDraft(inventory, 'new', { ...emptyDraft('Focuser'), width: 'x' }, false)).toEqual({ fields: { name: 'Focuser', archived: false }, problems: {} })
	})

	test('a chosen CFA pattern alone declares a sensor, which then needs its size', () => {
		expect(checkDraft(inventory, 'new', { ...emptyDraft('New'), cfa: 'GRBG' }, true).problems).toEqual({
			width: 'Enter the width to declare the sensor, or clear every sensor value',
			height: 'Enter the height to declare the sensor, or clear every sensor value',
		})
	})
})
