import { describe, expect, test } from 'bun:test'
import { fitPanelActions, type PanelAction, panelActionReason, panelActionTitle } from './panelActionLayout'

const action = (id: string, pinned = false): PanelAction => ({ id, icon: 'play', label: id, pinned })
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

	test('keeps a pinned action in its place before the others', () => {
		const layout = fitPanelActions([action('a'), action('b'), action('c'), action('d', true)], 3 * 38 + 2 * 2, 38, 2)
		expect(ids(layout.shown)).toEqual(['a', 'd'])
		expect(ids(layout.overflow)).toEqual(['b', 'c'])
	})

	test('keeps pinned actions even without room', () => {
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
