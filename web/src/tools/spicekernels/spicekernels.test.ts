import { expect, test } from 'bun:test'
import type { SpiceEvaluation, SpiceKernelJob, SpiceKernelLibrarySnapshot, SpiceKernelSummary } from 'api'
import { bodyNames, epochDate, epochDateTime, naifName, withMinus } from './format'
import {
	activeJobs,
	applySpiceKernelSnapshot,
	downloadSpiceKernel,
	evaluationDifference,
	findJob,
	generateSpiceKernelBatch,
	handleSpiceKernelEvent,
	importSpiceKernel,
	refreshSpiceKernels,
	setEphemerisOffline,
	type SpiceKernelsState,
	strandedKernels,
	timelinePlacement,
	timelineSpan,
	updateSpiceKernel,
} from './spicekernels'

function snapshot(epoch: string, revision: number, jobs: SpiceKernelJob[] = []): SpiceKernelLibrarySnapshot {
	return { epoch, revision, loading: false, generation: revision, offline: false, bytes: 0, kernels: [], jobs }
}

function job(jobId: string, state: SpiceKernelJob['state'], createdAt = 0): SpiceKernelJob {
	return { jobId, kind: 'download', key: `download:${jobId}`, label: jobId, state, unit: 'bytes', createdAt, updatedAt: createdAt }
}

function state(): SpiceKernelsState {
	return { revision: 0, pending: {}, errors: {} }
}

function respond(body: unknown, status = 200) {
	return Promise.resolve(new Response(JSON.stringify(body), { status }))
}

test('a snapshot older than the applied revision of the same process is dropped', () => {
	const s = state()
	applySpiceKernelSnapshot(s, snapshot('a', 5))
	applySpiceKernelSnapshot(s, snapshot('a', 3))
	expect(s.revision).toBe(5)

	applySpiceKernelSnapshot(s, snapshot('b', 1))
	expect(s.epoch).toBe('b')
	expect(s.revision).toBe(1)
})

test('a change event reads the snapshot again, and a stale one is ignored', async () => {
	const s = state()
	applySpiceKernelSnapshot(s, snapshot('a', 2))
	const requests: string[] = []
	const request = ((url: string) => {
		requests.push(url)
		return respond(snapshot('a', 3))
	}) as typeof fetch

	handleSpiceKernelEvent(s, { type: 'spiceKernels:changed', epoch: 'a', revision: 2 }, request)
	expect(requests).toEqual([])

	handleSpiceKernelEvent(s, { type: 'spiceKernels:changed', epoch: 'a', revision: 3 }, request)
	await Bun.sleep(0)
	expect(requests).toEqual(['/api/spice-kernels'])
	expect(s.revision).toBe(3)
})

test('a job update replaces its job without reading the snapshot', () => {
	const s = state()
	applySpiceKernelSnapshot(s, snapshot('a', 1, [job('j1', 'queued')]))
	const request = (() => {
		throw new Error('no request expected')
	}) as unknown as typeof fetch

	handleSpiceKernelEvent(s, { type: 'spiceKernels:jobUpdated', epoch: 'a', revision: 2, job: { ...job('j1', 'running'), bytes: 10, totalBytes: 100 } }, request)

	// A job update changes no kernel, so the views that read the library again on its revision are left alone.
	expect(s.revision).toBe(1)
	expect(s.snapshot?.jobs).toEqual([{ ...job('j1', 'running'), bytes: 10, totalBytes: 100 }])
	expect(activeJobs(s.snapshot).map((e) => e.jobId)).toEqual(['j1'])
})

test('a change read while a job progresses is applied, with the job as its latest update says', async () => {
	const s = state()
	applySpiceKernelSnapshot(s, snapshot('a', 9, [job('j1', 'running')]))
	const pending = Promise.withResolvers<Response>()
	const request = (() => pending.promise) as unknown as typeof fetch

	// A kernel is enabled while a download runs: its progress reaches the tab before the snapshot of the change.
	handleSpiceKernelEvent(s, { type: 'spiceKernels:changed', epoch: 'a', revision: 10 }, request)
	handleSpiceKernelEvent(s, { type: 'spiceKernels:jobUpdated', epoch: 'a', revision: 11, job: { ...job('j1', 'running'), bytes: 50, totalBytes: 100 } }, request)
	const kernel = { id: 'k1' } as unknown as SpiceKernelSummary
	pending.resolve(new Response(JSON.stringify({ ...snapshot('a', 10, [{ ...job('j1', 'running'), bytes: 20, totalBytes: 100 }]), kernels: [kernel] })))
	await Bun.sleep(0)

	expect(s.snapshot?.kernels).toEqual([kernel])
	expect(s.revision).toBe(10)
	expect(s.snapshot?.jobs).toEqual([{ ...job('j1', 'running'), bytes: 50, totalBytes: 100 }])
})

test('a snapshot request answered after a newer one is dropped', async () => {
	const s = state()
	let release: (() => void) | undefined
	const slow = (() =>
		new Promise<Response>((resolve) => {
			release = () => resolve(new Response(JSON.stringify(snapshot('a', 1))))
		})) as unknown as typeof fetch

	const first = refreshSpiceKernels(s, slow)
	await refreshSpiceKernels(s, () => respond(snapshot('a', 4)))
	release?.()
	await first

	expect(s.revision).toBe(4)
})

test('a failed read is kept until a read succeeds, and the known snapshot stays', async () => {
	const s = state()
	await refreshSpiceKernels(s, () => Promise.reject(new Error('offline')))
	expect(s.loadFailed).toBeTrue()

	await refreshSpiceKernels(s, () => respond(snapshot('a', 1)))
	expect(s.loadFailed).toBeUndefined()

	await refreshSpiceKernels(s, () => respond({ error: 'Nope' }, 500))
	expect(s.loadFailed).toBeTrue()
	expect(s.snapshot?.revision).toBe(1)
})

test('a change of the offline switch drops the failure of the last attempt to change it', () => {
	const s = state()
	applySpiceKernelSnapshot(s, snapshot('a', 1))
	s.errors.settings = 'Nope'

	applySpiceKernelSnapshot(s, snapshot('a', 2))
	expect(s.errors.settings).toBe('Nope')

	applySpiceKernelSnapshot(s, { ...snapshot('a', 3), offline: true })
	expect(s.errors.settings).toBeUndefined()
})

test('commands keep their failures and stream an upload as the body', async () => {
	const s = state()
	const calls: { url: string; init?: RequestInit }[] = []
	const request = ((url: string, init?: RequestInit) => {
		calls.push({ url, init })
		return url.includes('/settings') ? respond({ error: 'Nope', code: 'processingFailed' }, 500) : respond({})
	}) as typeof fetch

	const file = new File([new Uint8Array([1, 2, 3])], 'de 440.bsp')
	expect(await importSpiceKernel(s, file, request)).toBeTrue()
	expect(calls[0].url).toBe('/api/spice-kernels/import?name=de%20440.bsp')
	expect(calls[0].init?.body).toBe(file)

	expect(await updateSpiceKernel(s, 'k1', { enabled: false }, request)).toBeTrue()
	expect(calls[1]).toMatchObject({ url: '/api/spice-kernels/k1', init: { method: 'PATCH', body: JSON.stringify({ enabled: false }) } })

	expect(await setEphemerisOffline(s, true, request)).toBeFalse()
	expect(s.errors.settings).toBe('Nope')
	expect(s.pending).toEqual({})
})

test('a timeline spans every segment and places intervals in percent of it', () => {
	expect(timelineSpan([])).toBeUndefined()
	expect(timelineSpan([{ start: 10, end: 10 }])).toEqual({ start: 10, end: 11 })
	const span = timelineSpan([
		{ start: 0, end: 100 },
		{ start: 50, end: 200 },
	])!
	expect(span).toEqual({ start: 0, end: 200 })
	expect(timelinePlacement(span, 50, 100)).toEqual({ left: 25, width: 25 })
	expect(timelinePlacement(span, -100, 400)).toEqual({ left: 0, width: 100 })
	// A short interval keeps a visible width, inside the track.
	expect(timelinePlacement(span, 200, 200, 1)).toEqual({ left: 99, width: 1 })
})

test('two evaluations differ by the distance of their positions and velocities and the angle of their directions', () => {
	const evaluation = (position: readonly [number, number, number], velocity: readonly [number, number, number]) => ({ position, velocity }) as SpiceEvaluation
	const difference = evaluationDifference(evaluation([1000, 0, 0], [1, 0, 0]), evaluation([1000, 1, 0], [1, 0, 0.002]))
	expect(difference.position).toBeCloseTo(1, 12)
	expect(difference.velocity).toBeCloseTo(0.002, 12)
	expect(difference.angle).toBeCloseTo(Math.atan2(1, 1000), 12)
})

function kernel(id: string, patch: Partial<SpiceKernelSummary>): SpiceKernelSummary {
	return { id, name: id, sourceKind: 'naif', enabled: true, targets: [], readiness: 'ready', ...patch } as SpiceKernelSummary
}

test('deleting the only enabled kernel with the Sun strands the enabled small-body kernels', () => {
	const kernels = [kernel('de440s', { targets: [0, 10, 399] }), kernel('ceres', { sourceKind: 'horizons', targets: [20000001] }), kernel('off', { sourceKind: 'mpc', targets: [20000004], enabled: false }), kernel('sat441', { targets: [6, 699] })]
	expect(strandedKernels(kernels, 'de440s').map((e) => e.id)).toEqual(['ceres'])
	expect(strandedKernels([...kernels, kernel('de442s', { targets: [10] })], 'de440s')).toEqual([])
	expect(strandedKernels(kernels, 'sat441')).toEqual([])
	expect(
		strandedKernels(
			kernels.map((e) => (e.id === 'de440s' ? kernel('de440s', { targets: [0, 10, 399], enabled: false }) : e)),
			'de440s',
		),
	).toEqual([])
})

test("the satellites of JPL's satellite ephemerides are named, provisional ones in the IAU form", () => {
	expect(naifName(619)).toBe('Ymir (619)')
	expect(naifName(519)).toBe('Megaclite (519)')
	expect(naifName(65067)).toBe('S/2004 S 31 (65067)')
	expect(naifName(55527)).toBe('S/2011 J 4 (55527)')
	expect(naifName(75052)).toBe('S/2025 U 1 (75052)')
})

test('small bodies are named by the kernels that hold them, and negative values by the minus sign', () => {
	const names = bodyNames([
		kernel('h', { sourceKind: 'horizons', name: '1 Ceres (A801 AA) (20000001)', targets: [20000001], targetNames: { 20000001: '1 Ceres (A801 AA)' } }),
		kernel('e', { sourceKind: 'elements', name: 'Bright', targets: [20000004], targetNames: { 20000004: '(4) Vesta' } }),
		kernel('u', { sourceKind: 'import', name: 'x (20000433)', targets: [20000433] }),
	])
	expect(naifName(20000001, names)).toBe('1 Ceres (A801 AA) (20000001)')
	expect(naifName(20000004, names)).toBe('(4) Vesta (20000004)')
	expect(naifName(20000433, names)).toBe('20000433')
	expect(naifName(399, names)).toBe('Earth (399)')
	expect(withMinus('-5.3 km/s')).toBe('−5.3 km/s')
	expect(withMinus('5.3 km/s')).toBe('5.3 km/s')
})

test('a started download answers its job, which the snapshot then tracks', async () => {
	const s = state()
	const started = job('j1', 'queued')
	const answered = await downloadSpiceKernel(s, 'de440s', () => respond(started, 202))
	expect(answered).toEqual(started)
	expect(findJob(snapshot('a', 1, [job('j1', 'running')]), answered?.jobId)?.state).toBe('running')
	expect(await downloadSpiceKernel(s, 'de440s', () => respond({ message: 'Queue full' }, 503))).toBeUndefined()
	expect(s.errors['download:de440s']).toBeDefined()
})

test('epochs read as UTC dates and minutes, and an unreadable epoch as missing', () => {
	expect(epochDate(0)).toBe('2000-01-01')
	expect(epochDateTime(0)).toBe('2000-01-01 11:58')
	expect(epochDateTime(86_400 * 366 + 3_599)).toBe('2001-01-01 12:58')
	expect(epochDate(Number.NaN)).toBe('—')
	expect(epochDateTime(Number.POSITIVE_INFINITY)).toBe('—')
})

test('a batch generation is one request, and its refusal stays with the batch', async () => {
	const s = state()
	const calls: { url: string; init?: RequestInit }[] = []
	const request = ((url: string, init?: RequestInit) => {
		calls.push({ url, init })
		return calls.length === 1 ? respond({ jobId: 'j1', kind: 'generate', unit: 'objects' }, 202) : respond({ error: 'Too many kernel acquisitions are waiting.', code: 'queueFull' }, 503)
	}) as typeof fetch
	const body = { label: 'Minor Bodies 2026-12-05', bodies: [{ spkId: '20000004', designation: '4', name: '4 Vesta' }], months: 1, source: 'horizons' } as const

	expect(await generateSpiceKernelBatch(s, body, request)).toMatchObject({ jobId: 'j1' })
	expect(calls[0]).toMatchObject({ url: '/api/spice-kernels/generate/batch', init: { method: 'POST', body: JSON.stringify(body) } })
	expect(await generateSpiceKernelBatch(s, body, request)).toBeUndefined()
	expect(s.errors.generateBatch).toBe('Too many kernel acquisitions are waiting.')
})
