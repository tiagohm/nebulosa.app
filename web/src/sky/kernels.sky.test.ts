import { expect, test } from 'bun:test'
import type { SpiceKernelSummary } from 'api'
import { isCometSpkId, kernelBodies } from './kernels.sky'

function kernel(fields: Partial<SpiceKernelSummary>): SpiceKernelSummary {
	return { id: 'k', sha256: '', name: '', sourceKind: 'horizons', bytes: 0, createdAt: 0, enabled: true, priority: 0, state: 'ready', readiness: 'ready', targets: [], segmentCount: 1, unsupportedSegments: 0, ...fields }
}

test('comets are told by their SPK-ID', () => {
	expect(isCometSpkId('1000042')).toBe(true)
	expect(isCometSpkId('1999999')).toBe(true)
	expect(isCometSpkId('20000001')).toBe(false)
	expect(isCometSpkId('2000433')).toBe(false)
	expect(isCometSpkId('54000001')).toBe(false)
})

test('the Sky draws the small bodies of the Horizons, MPC, and element kernels the ephemeris may use, once each', () => {
	const bodies = kernelBodies([
		kernel({ name: 'de440s.bsp', sourceKind: 'naif', sourceRef: 'de440s' }),
		kernel({ name: '161P/Hartley-IRAS (1000042)', sourceRef: '1000042', targetNames: { 1000042: '161P/Hartley-IRAS' } }),
		kernel({ name: '161P/Hartley-IRAS (1000042)', sourceRef: '1000042', targetNames: { 1000042: '161P/Hartley-IRAS' }, readiness: 'missingDependency' }),
		kernel({ name: '1 Ceres (20000001)', sourceRef: '20000001', targetNames: { 20000001: '1 Ceres' }, readiness: 'missingDependency' }),
		kernel({ name: '4 Vesta (20000004)', sourceRef: '20000004', targetNames: { 20000004: '4 Vesta' }, enabled: false, readiness: 'disabled' }),
		kernel({ name: '433 Eros (20000433)', sourceRef: '20000433', targetNames: { 20000433: '433 Eros' }, readiness: 'invalid' }),
		kernel({ name: 'upload.bsp', sourceKind: 'import' }),
		kernel({ name: '2000433', sourceKind: 'horizons', sourceRef: '2000433' }),
		kernel({ name: '3200 Phaethon (20003200)', sourceKind: 'mpc', sourceRef: '20003200', targetNames: { 20003200: '3200 Phaethon' } }),
		kernel({ name: '1 Ceres (20000001)', sourceKind: 'mpc', sourceRef: '20000001', targetNames: { 20000001: '1 Ceres' } }),
		kernel({ name: 'Bright minor planets', sourceKind: 'elements', sourceRef: 'bright-2026', targets: [20000001, 20000004], targetNames: { 20000001: '(1) Ceres', 20000004: '(4) Vesta' } }),
		kernel({ name: 'Hidden', sourceKind: 'elements', targets: [20000005], readiness: 'disabled' }),
	])

	expect(bodies).toEqual([
		{ spkId: '1000042', name: '161P/Hartley-IRAS', comet: true },
		{ spkId: '20000001', name: '1 Ceres', comet: false },
		{ spkId: '2000433', name: '2000433', comet: false },
		{ spkId: '20003200', name: '3200 Phaethon', comet: false },
		{ spkId: '20000004', name: '(4) Vesta', comet: false },
	])
	expect(kernelBodies(undefined)).toEqual([])
})
