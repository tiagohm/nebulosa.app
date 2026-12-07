import { describe, expect, test } from 'bun:test'
import { checkDraft, draftOf, emptyDraft, firstProblem, pastMeridianSkipped, sameDraft, sensorBlank, typedNumber } from './draft'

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
		expect(draft).toEqual({ name: 'A', notes: '', width: '100', height: '50', pixelSize: '', cfa: 'RGGB', bits: '', minimumAltitude: '', maximumAltitude: '', minimumDeclination: '', maximumDeclination: '', pastMeridianMinutes: '', enclosure: 'dome', roofMounts: [], archived: true })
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

	test('a dome declares a roll-off roof with the mounts under it; a dome or another kind declares none', () => {
		const roof = { ...emptyDraft('Roof'), enclosure: 'rollOffRoof' as const, roofMounts: ['eq6'] }
		expect(checkDraft(inventory, 'new', roof, false, false, true).fields?.enclosure).toEqual({ kind: 'rollOffRoof', mounts: ['eq6'] })
		expect(checkDraft(inventory, 'new', { ...roof, enclosure: 'dome' }, false, false, true).fields?.enclosure).toBeUndefined()
		expect(checkDraft(inventory, 'new', roof, false, true).fields?.enclosure).toBeUndefined()
		expect(draftOf({ name: 'Roof', enclosure: { kind: 'rollOffRoof', mounts: ['eq6'] }, archived: false })).toMatchObject({ enclosure: 'rollOffRoof', roofMounts: ['eq6'] })
		expect(sameDraft(roof, { ...roof, roofMounts: [] })).toBe(false)
	})

	test('a mount declares each limit apart, within ±90° and a minimum at most its maximum; other kinds ignore them', () => {
		const limited = { ...emptyDraft('EQ6'), minimumAltitude: '15', maximumDeclination: '85,5' }
		expect(checkDraft(inventory, 'new', limited, false, true)).toEqual({ fields: { name: 'EQ6', limits: { minimumAltitude: 15, maximumDeclination: 85.5 }, archived: false }, problems: {} })
		expect(checkDraft(inventory, 'new', limited, false)).toEqual({ fields: { name: 'EQ6', archived: false }, problems: {} })
		expect(checkDraft(inventory, 'new', { ...limited, minimumAltitude: '91', minimumDeclination: 'x' }, false, true).problems).toEqual({ minimumAltitude: 'Enter an angle from −90° to 90°', minimumDeclination: 'Enter an angle from −90° to 90°' })
		expect(checkDraft(inventory, 'new', { ...limited, maximumAltitude: '10' }, false, true).problems).toEqual({ maximumAltitude: 'Enter a maximum at least the minimum altitude' })
		expect(draftOf({ name: 'EQ6', limits: { minimumAltitude: 15 }, archived: false }).minimumAltitude).toBe('15')
		expect(checkDraft(inventory, 'new', { ...limited, pastMeridianMinutes: '15,5' }, false, true).fields?.limits).toEqual({ minimumAltitude: 15, maximumDeclination: 85.5, pastMeridianMinutes: 15.5 })
		expect(checkDraft(inventory, 'new', { ...limited, pastMeridianMinutes: '-10' }, false, true).fields?.limits?.pastMeridianMinutes).toBe(-10)
		expect(checkDraft(inventory, 'new', { ...limited, pastMeridianMinutes: '-61' }, false, true).problems).toEqual({ pastMeridianMinutes: 'Enter minutes from -60 to 240' })
		expect(checkDraft(inventory, 'new', { ...limited, pastMeridianMinutes: '241' }, false, true).problems).toEqual({ pastMeridianMinutes: 'Enter minutes from -60 to 240' })
		expect(draftOf({ name: 'EQ6', limits: { pastMeridianMinutes: 10 }, archived: false }).pastMeridianMinutes).toBe('10')
		expect(pastMeridianSkipped('EQ6', { mountType: 'EQ_GEM', hasPierSide: true })).toBeUndefined()
		expect(pastMeridianSkipped('EQ6', undefined)).toBeUndefined()
		expect(pastMeridianSkipped('EQ6', { mountType: 'UNKNOWN', hasPierSide: true })).toBe('EQ6 does not report a German equatorial mount, so the limit past the meridian is not judged for it.')
		expect(pastMeridianSkipped('EQ6', { mountType: 'EQ_GEM', hasPierSide: false })).toBe('EQ6 reports no pier side, so the limit past the meridian is not judged for it.')
	})

	test('a chosen CFA pattern alone declares a sensor, which then needs its size', () => {
		expect(checkDraft(inventory, 'new', { ...emptyDraft('New'), cfa: 'GRBG' }, true).problems).toEqual({
			width: 'Enter the width to declare the sensor, or clear every sensor value',
			height: 'Enter the height to declare the sensor, or clear every sensor value',
		})
	})
})
