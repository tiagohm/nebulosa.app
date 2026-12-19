import { describe, expect, test } from 'bun:test'
import { dynamicRangeOf, SATURATION_EXAMPLE, saturation, SKY_LIMITED_EXAMPLE, SKY_LIMITED_EXCESS, skyLimited, SNR_EXAMPLE, snr } from './signal'

describe('signal-to-noise ratio', () => {
	test('adds the variance of every source and tells what the read noise adds', () => {
		const result = snr(SNR_EXAMPLE)
		expect(result.status).toBe('ready')
		if (result.status !== 'ready') return
		// 5000 + 20 × (1200 + 30 + 1.6²) = 29651.2 e⁻²
		expect(result.value.snr).toBeCloseTo(5000 / Math.sqrt(29651.2), 10)
		expect(result.value.noise).toBeCloseTo(Math.sqrt(29651.2), 10)
		const { signal, background, dark, read } = result.value.shares
		expect(signal + background + dark + read).toBeCloseTo(1, 12)
		expect(read).toBeCloseTo(51.2 / 29651.2, 12)
		expect(result.value.readNoiseExcess).toBeCloseTo(Math.sqrt(29651.2 / 29600) - 1, 12)
	})

	test('without any noise the ratio has no limit', () => {
		expect(snr({ signal: '0', pixels: '10', background: '0', dark: '0', readNoise: '0' }).status).toBe('unbounded')
	})

	test('a negative charge is refused', () => {
		expect(snr({ ...SNR_EXAMPLE, background: '-1' }).status).toBe('invalid')
	})
})

test('dynamic range as a ratio, in stops, and in decibels', () => {
	const result = dynamicRangeOf({ fullWell: '65536', readNoise: '2' })
	expect(result).toEqual({ status: 'ready', value: { ratio: 32768, stops: 15, decibels: 20 * Math.log10(32768) } })
})

test('saturation time and how full the well gets at an exposure', () => {
	expect(saturation(SATURATION_EXAMPLE)).toEqual({ status: 'ready', value: { time: 125, fill: 0.48 } })
	const over = saturation({ ...SATURATION_EXAMPLE, exposure: '' })
	expect(over.status === 'ready' && over.value.fill).toBeUndefined()
})

describe('sky-limited exposure', () => {
	test('from the background of a frame: (820 − 500) × 0.25 / 120 s of sky', () => {
		const result = skyLimited(SKY_LIMITED_EXAMPLE)
		expect(result.status).toBe('ready')
		if (result.status !== 'ready') return
		const rate = (320 * 0.25) / 120
		expect(result.value.skyRate).toBeCloseTo(rate, 12)
		expect(result.value.exposure).toBeCloseTo((10 * 1.6 * 1.6) / rate, 10)
		expect(result.value.plannedExcess).toBeCloseTo(Math.sqrt(1 + (1.6 * 1.6) / (rate * 180)) - 1, 12)
	})

	test('at the sky-limited exposure the read noise adds about 4.9 %', () => {
		expect(SKY_LIMITED_EXCESS).toBeCloseTo(0.0488, 4)
		const result = skyLimited({ ...SKY_LIMITED_EXAMPLE, source: 'rate', skyRate: '0.5', planned: String((10 * 1.6 * 1.6) / 0.5) })
		expect(result.status === 'ready' && result.value.plannedExcess).toBeCloseTo(SKY_LIMITED_EXCESS, 12)
	})

	test('a background at or below the bias holds no sky signal', () => {
		const result = skyLimited({ ...SKY_LIMITED_EXAMPLE, background: '500' })
		expect(result.status).toBe('invalid')
		expect(result.status === 'invalid' && result.issues.map((issue) => issue.field)).toEqual(['Background'])
	})

	test('a typed rate needs no frame fields', () => {
		expect(skyLimited({ ...SKY_LIMITED_EXAMPLE, source: 'rate', background: '', bias: '', frameExposure: '', gain: '' }).status).toBe('ready')
	})
})
