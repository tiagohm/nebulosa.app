import { describe, expect, test } from 'bun:test'
import type { CalibrationGroupSummary, CalibrationJobSummary, CalibrationMetadata } from 'api'
import { cameraText, coverage, suggestedCamera, exposureText, groupTitle, importJob, jobFraction, masterName, masterWarnings, overrideIsText, overrideValue, temperatureText } from './library'

const unknown = { evidence: 'unknown' } as const

// Cameras of the inventory of the tests.
const CAMERAS = [
	{ id: 'k1', name: 'Main' },
	{ id: 'k2', name: 'Guide' },
]
const verified = <T>(value: T) => ({ value, evidence: 'verified' }) as const

function metadata(patch: Partial<CalibrationMetadata> = {}): CalibrationMetadata {
	return {
		cameraId: 'k1',
		cameraName: 'Camera',
		exposure: verified(180000000),
		setTemperature: verified(-10),
		sensorTemperature: verified(-10.2),
		gain: verified(100),
		offset: verified(50),
		binX: verified(4),
		binY: verified(4),
		readoutMode: unknown,
		filter: unknown,
		telescope: unknown,
		focalLength: unknown,
		rotatorAngle: unknown,
		width: 100,
		height: 80,
		channels: 1,
		bitpix: 16,
		...patch,
	}
}

function group(kind: CalibrationGroupSummary['kind'], patch: Partial<CalibrationGroupSummary> = {}): CalibrationGroupSummary {
	return { groupId: kind, kind, metadata: metadata(), total: 1, usable: 1, unavailable: 0, excluded: 0, warned: 0, readiness: 'ready', findings: [], masters: [], ...patch }
}

describe('text', () => {
	test('an exposure keeps the seconds an operator chose', () => {
		expect(exposureText(metadata({ exposure: verified(179900000) }))).toBe('179.9 s')
		expect(exposureText(metadata({ exposure: unknown }))).toBe('—')
	})

	test('a temperature never reads as a setpoint it did not have', () => {
		expect(temperatureText(metadata())).toBe('-10.0 °C')
		expect(temperatureText(metadata({ setTemperature: unknown }))).toBe('-10.2 °C')
		expect(temperatureText(metadata({ setTemperature: unknown, sensorTemperature: unknown }))).toBe('Unverified')
	})

	test('a group is named by what distinguishes it in its role', () => {
		expect(groupTitle(group('dark'))).toBe('180 s · -10.0 °C')
		expect(groupTitle(group('bias'))).toBe('100×80')
		expect(groupTitle(group('flat', { metadata: metadata({ filter: verified('L') }) }))).toBe('L · 180 s')
		// A flat group may combine exposures; its title names their range instead of one of them.
		expect(groupTitle(group('flat', { metadata: metadata({ filter: verified('L') }), exposures: [10000, 298523] }))).toBe('L · 0.01–0.298523 s')
	})

	test('a declared field has the kind of input it needs', () => {
		expect(overrideIsText('filter')).toBeTrue()
		expect(overrideIsText('gain')).toBeFalse()
	})

	test('a declared exposure is typed in seconds and kept in microseconds', () => {
		expect(overrideValue('exposure', '0.298523')).toBe(298523)
		expect(overrideValue('gain', '120')).toBe(120)
		expect(overrideValue('filter', 'Ha')).toBe('Ha')
	})
})

describe('coverage', () => {
	test('shows what exists for each operating point, a group counts for the roles of its masters, and an unavailable master does not count', () => {
		const master = { masterId: 1, kind: 'dark', calibrationState: 'rawBiasIncluded', units: 'DN', metadata: metadata(), frames: 1, method: 'mean', createdAt: 1, status: 'ready', groupId: 'g', dependencies: [], contentDigest: 'd' } as const
		const rows = coverage(
			[group('dark', { masters: [master] }), group('dark', { masters: [{ ...master, status: 'unavailable' }] }), group('dark', { masters: [{ ...master, kind: 'darkFlat' }] }), group('bias'), group('flat', { metadata: metadata({ gain: verified(0) }) }), group('bias', { metadata: metadata({ cameraId: 'k2' }) })],
			CAMERAS,
		)

		expect(rows).toHaveLength(3)
		expect(rows.map(({ camera }) => camera)).toEqual(['Main', 'Main', 'Guide'])
		expect(rows[0].kinds.dark).toEqual({ groups: 2, masters: 1 })
		expect(rows[0].kinds.darkFlat).toEqual({ groups: 1, masters: 1 })
		expect(rows[0].kinds.bias).toEqual({ groups: 1, masters: 0 })
		expect(rows[1].kinds.flat.groups).toBe(1)
	})
})

describe('master warnings', () => {
	const diagnostics = { requestedFrames: 3, integratedFrames: 3, method: 'sigmaClip', lowSampleCount: false, rejectedLow: 0, rejectedHigh: 0, nonFinite: 0, clipLimited: 0, rejectedPerFrame: [], planes: [] } as const

	test('say what a master was published with, and why it cannot be used', () => {
		expect(masterWarnings({ status: 'ready', diagnostics, acknowledged: [] })).toEqual([])
		expect(masterWarnings({ status: 'warning', diagnostics: { ...diagnostics, lowSampleCount: true }, acknowledged: [{ field: 'gain', code: 'unknownMetadata', severity: 'review', message: 'Gain is unknown' }] })).toEqual([
			'Only 3 frames were integrated, fewer than recommended, so its noise and rejection are less reliable.',
			'Accepted when built: Gain is unknown.',
		])
		expect(masterWarnings({ status: 'unavailable', diagnostics, acknowledged: [] })).toEqual(['Its file is missing, or is no longer the one published.'])
		expect(masterWarnings({ status: 'stale', diagnostics, acknowledged: [] })).toEqual(['A master it was corrected with is unavailable.'])
	})
})

describe('names', () => {
	test('a camera is named by the inventory, with the name its headers give when it differs, and a master by its id and date', () => {
		expect(cameraText(metadata(), CAMERAS)).toBe('Main (Camera)')
		expect(cameraText(metadata({ cameraName: 'Main' }), CAMERAS)).toBe('Main')
		expect(cameraText(metadata({ cameraId: 'gone', cameraName: undefined }), CAMERAS)).toBe('Unknown camera')
		expect(masterName({ masterId: 12, createdAt: Date.UTC(2026, 10, 3, 21, 4) }, 'UTC')).toBe('#12 · 2026-11-03 21:04 UTC')
	})

	test('an import suggests the one camera not archived that a device of the header name was seen as', () => {
		const identity = (deviceName: string) => ({ fingerprint: deviceName, protocol: 'ALPACA' as const, deviceName, driverExecutable: '', driverVersion: '', firstSeenAt: 0, lastSeenAt: 0 })
		const cameras = [
			{ id: 'k1', archived: false, identities: [identity('ZWO ASI2600MM'), identity('ASI2600')] },
			{ id: 'k2', archived: false, identities: [identity('ZWO ASI120MM')] },
			{ id: 'k3', archived: true, identities: [identity('ZWO ASI120MM')] },
			{ id: 'k4', archived: false, identities: [identity('Twin')] },
			{ id: 'k5', archived: false, identities: [identity('Twin')] },
		]

		expect(suggestedCamera(cameras, 'ASI2600')).toBe('k1')
		expect(suggestedCamera(cameras, 'ZWO ASI120MM')).toBe('k2')
		expect(suggestedCamera(cameras, 'Twin')).toBeUndefined()
		expect(suggestedCamera(cameras, 'Unknown')).toBeUndefined()
	})
})

describe('jobs', () => {
	test('progress comes from rows once there are any', () => {
		const progress = { framesValidated: 5, rowsCombined: 0, rowsTotal: 0, bytesWritten: 0 }
		expect(jobFraction({ progress, frames: 10 })).toBe(0.5)
		expect(jobFraction({ progress: { ...progress, rowsCombined: 3, rowsTotal: 12 }, frames: 10 })).toBe(0.25)
		expect(jobFraction({ progress })).toBe(0)
	})

	test('import job follows its updates and ends with the server process that ran it', () => {
		const progress = { framesValidated: 0, rowsCombined: 0, rowsTotal: 0, bytesWritten: 0 }
		const answered: CalibrationJobSummary = { jobId: 'i1', type: 'import', state: 'validating', createdAt: 1, updatedAt: 1, automatic: false, progress }
		const updated: CalibrationJobSummary = { ...answered, found: 12, updatedAt: 2 }
		const started = { job: answered, epoch: 'e1' }

		expect(importJob({}, 'e1', started)).toBe(answered)
		expect(importJob({ i1: updated }, 'e1', started)).toBe(updated)
		expect(importJob({}, 'e2', started)).toBeUndefined()
		expect(importJob({}, undefined, started)).toBeUndefined()
		expect(importJob({}, 'e2', { job: answered })).toBe(answered)
	})
})
