import { expect, test } from 'bun:test'
import { proxy } from 'valtio'
import { railCollapsed, railEntry, type RailState } from './rail'

test('the rail follows the room until the browser chooses', () => {
	// From 1280 px it is expanded, from 1024 px collapsed.
	expect(railCollapsed(undefined, true, true)).toBeFalse()
	expect(railCollapsed(undefined, true, false)).toBeTrue()
	// The choice of the browser wins wherever the rail may be expanded.
	expect(railCollapsed(true, true, true)).toBeTrue()
	expect(railCollapsed(false, true, false)).toBeFalse()
	// Below 1024 px it is collapsed whatever was chosen.
	expect(railCollapsed(false, false, false)).toBeTrue()
})

test('the choice is kept per browser, absent until one is made', () => {
	const state = proxy<RailState>({})
	const entry = railEntry(state)
	expect(entry.value()).toBeUndefined()
	entry.restore('yes')
	expect(state.collapsed).toBeUndefined()
	entry.restore(true)
	expect(state.collapsed).toBeTrue()
	expect(entry.value()).toBeTrue()
	state.collapsed = false
	expect(entry.value()).toBeFalse()
})
