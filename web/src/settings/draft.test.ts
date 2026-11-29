import { expect, test } from 'bun:test'
import { draftOutdated } from './draft'

const same = (a: { readonly name: string; readonly zone: string }, b: { readonly name: string; readonly zone: string }) => a.name === b.name && a.zone === b.zone

test('a changed draft is outdated once another tab saved other values over its base', () => {
	const base = { name: 'Home', zone: 'UTC' }
	const saved = { name: 'Home', zone: 'America/Sao_Paulo' }

	expect(draftOutdated(base, saved, { name: 'Backyard', zone: 'UTC' }, same)).toBeTrue()
	// Unchanged, it follows the saved values; already holding them, it has nothing to lose.
	expect(draftOutdated(base, saved, base, same)).toBeFalse()
	expect(draftOutdated(base, saved, saved, same)).toBeFalse()
	// Nothing saved elsewhere, or a record not saved yet.
	expect(draftOutdated(base, base, { name: 'Backyard', zone: 'UTC' }, same)).toBeFalse()
	expect(draftOutdated(base, undefined, { name: 'Backyard', zone: 'UTC' }, same)).toBeFalse()
})
