import { expect, test } from 'bun:test'
import { missingPositions } from './useCandidateCampaigns'

test('asks only for the catalog objects whose position is not known, once each', () => {
	const candidates = [{ target: { kind: 'catalog', id: 7 } }, { target: { kind: 'body', code: '499' } }, { target: { kind: 'catalog', id: 9 } }, { target: { kind: 'catalog', id: 7 } }] as const

	expect(missingPositions(candidates, new Set())).toEqual([7, 9])
	expect(missingPositions(candidates, new Set([7]))).toEqual([9])
	expect(missingPositions(candidates, new Set([7, 9]))).toEqual([])
	expect(missingPositions([], new Set())).toEqual([])
})
