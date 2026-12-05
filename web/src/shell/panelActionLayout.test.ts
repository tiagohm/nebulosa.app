import { describe, expect, test } from 'bun:test'
import { fitPanelActions, type PanelAction, panelActionReason, panelActionTitle, placePanelActions } from './panelActionLayout'

const action = (id: string, primary = false): PanelAction => ({ id, icon: 'play', label: id, primary })
const ids = (actions: readonly PanelAction[]) => actions.map((each) => each.id)

describe('fitPanelActions', () => {
	const actions = [action('a'), action('b'), action('c'), action('d')]

	test('keeps every button when all fit', () => {
		const layout = fitPanelActions(actions, 4 * 38 + 3 * 2, 38, 2)
		expect(ids(layout.shown)).toEqual(['a', 'b', 'c', 'd'])
		expect(layout.overflow).toEqual([])
	})

	test('gives the last place to More and keeps the first actions', () => {
		const layout = fitPanelActions(actions, 3 * 38 + 2 * 2, 38, 2)
		expect(ids(layout.shown)).toEqual(['a', 'b'])
		expect(ids(layout.overflow)).toEqual(['c', 'd'])
	})

	test('keeps a primary action in its place before the others', () => {
		const layout = fitPanelActions([action('a'), action('b'), action('c'), action('d', true)], 3 * 38 + 2 * 2, 38, 2)
		expect(ids(layout.shown)).toEqual(['a', 'd'])
		expect(ids(layout.overflow)).toEqual(['b', 'c'])
	})

	test('keeps primary actions even without room', () => {
		const layout = fitPanelActions([action('a', true), action('b')], 0, 38, 2)
		expect(ids(layout.shown)).toEqual(['a'])
		expect(ids(layout.overflow)).toEqual(['b'])
	})
})

describe('panelActionTitle', () => {
	test('adds the reason while disabled', () => {
		expect(panelActionTitle({ id: 'a', icon: 'play', label: 'Run', disabled: true, reason: 'no camera' })).toBe('Run (no camera)')
		expect(panelActionTitle({ id: 'a', icon: 'play', label: 'Run', reason: 'no camera' })).toBe('Run')
	})
})

describe('panelActionReason', () => {
	test('turns a sentence into a lowercase fragment', () => {
		expect(panelActionReason('The Camera is busy.')).toBe('the Camera is busy')
		expect(panelActionReason('TPPA needs a mount')).toBe('TPPA needs a mount')
		expect(panelActionReason(undefined)).toBeUndefined()
	})
})

describe('placePanelActions', () => {
	const actions = [action('a'), action('run', true), action('b'), action('stop', true)]

	test('puts the primary actions on the title line when they fit', () => {
		const placed = placePanelActions(actions, 2 * 38 + 2, 38, 2)
		expect(ids(placed.title)).toEqual(['run', 'stop'])
		expect(ids(placed.row)).toEqual(['a', 'b'])
	})

	test('keeps every action on the row when the primary ones do not all fit', () => {
		const placed = placePanelActions(actions, 2 * 38, 38, 2)
		expect(placed.title).toEqual([])
		expect(ids(placed.row)).toEqual(['a', 'run', 'b', 'stop'])
	})

	test('leaves the row empty when every action is primary and fits', () => {
		const placed = placePanelActions([action('search', true)], 100, 38, 2)
		expect(ids(placed.title)).toEqual(['search'])
		expect(placed.row).toEqual([])
	})

	test('keeps actions without a primary one on the row', () => {
		expect(ids(placePanelActions([action('a')], 1000, 38, 2).row)).toEqual(['a'])
	})
})
