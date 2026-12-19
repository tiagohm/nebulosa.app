import { formatDuration, formatFixed, formatPercent } from '../../format'
import { DataRow } from '../../ui/DataRow'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { CalculatorLayout, type CalculatorViewProps, DraftBar, FieldGrid, Formula, FormulaNotes, NumberField, OutcomeView, Primary, Summary } from './CalculatorParts'
import { DYNAMIC_RANGE_EXAMPLE, type DynamicRangeDraft, dynamicRangeOf, SATURATION_EXAMPLE, type SaturationDraft, saturation, SKY_LIMITED_EXAMPLE, SKY_LIMITED_EXCESS, type SkyLimitedDraft, skyLimited, type SkySource, SNR_EXAMPLE, type SnrDraft, snr } from './signal'
import { fieldIssues } from './values'

// Views of the Camera & Signal calculators: Signal-to-Noise Ratio, Dynamic Range, Saturation Time, and Sky-Limited
// Exposure. Each result says the model it comes from, such as how much the read noise adds to the noise.

// Sources of the sky rate of Sky-Limited Exposure in display order.
const SKY_SOURCES: readonly SkySource[] = ['frame', 'rate']

// Returns how much a source adds to the noise, in words: "≈ 4.9 % more noise", or that it adds none.
function excessText(excess: number) {
	if (!Number.isFinite(excess)) return 'All of it'
	return excess < 0.0005 ? 'None' : `≈ ${formatPercent(excess, 1)} more noise`
}

// Signal-to-Noise Ratio calculator.
export function SnrCalculator({ entry, onChange, context }: CalculatorViewProps<SnrDraft>) {
	const { draft } = entry
	const result = snr(draft)

	// Changes one field of the draft.
	function set(next: Partial<SnrDraft>) {
		onChange({ ...entry, draft: { ...draft, ...next } })
	}

	return (
		<CalculatorLayout
			issues={fieldIssues(result)}
			summary={<Summary outcome={result}>{({ snr }) => ({ label: 'SNR', value: formatFixed(snr, 1) })}</Summary>}
			bar={<DraftBar entry={entry} onChange={onChange} context={context} example={SNR_EXAMPLE} />}
			inputs={
				<FieldGrid>
					<NumberField label="Signal" suffix="e⁻" value={draft.signal} onChange={(signal) => set({ signal })} />
					<NumberField label="Aperture pixels" value={draft.pixels} onChange={(pixels) => set({ pixels })} />
					<NumberField label="Sky background" suffix="e⁻/px" value={draft.background} onChange={(background) => set({ background })} />
					<NumberField label="Dark current" suffix="e⁻/px" value={draft.dark} onChange={(dark) => set({ dark })} />
					<NumberField label="Read noise" suffix="e⁻" value={draft.readNoise} onChange={(readNoise) => set({ readNoise })} />
				</FieldGrid>
			}
			results={
				<OutcomeView outcome={result}>
					{({ snr, noise, shares, readNoiseExcess }) => (
						<>
							<Primary label="SNR">{formatFixed(snr, 1)}</Primary>
							<DataRow label="Noise">{`${formatFixed(noise, 1)} e⁻`}</DataRow>
							<DataRow label="Noise variance">{`signal ${formatPercent(shares.signal)} · sky ${formatPercent(shares.background)} · dark ${formatPercent(shares.dark)} · read ${formatPercent(shares.read)}`}</DataRow>
							<DataRow label="Read noise adds">{excessText(readNoiseExcess)}</DataRow>
						</>
					)}
				</OutcomeView>
			}
			notes={
				<FormulaNotes>
					<Formula>SNR = S / √(S + n × (B + D + RN²))</Formula>
					<p className="m-0">S is the signal of the source in the aperture, n its pixels, B and D the sky background and the dark current per pixel accumulated during the exposure, and RN the read noise per pixel, all in electrons.</p>
					<p className="m-0">One exposure, limited by the shot noise of each source and the read noise: flat-field errors, the noise of the calibration frames, and the sky gradient are left out. Stacking N such frames multiplies the ratio by about √N.</p>
				</FormulaNotes>
			}
		/>
	)
}

// Dynamic Range calculator.
export function DynamicRangeCalculator({ entry, onChange, context }: CalculatorViewProps<DynamicRangeDraft>) {
	const { draft } = entry
	const result = dynamicRangeOf(draft)

	// Changes one field of the draft.
	function set(next: Partial<DynamicRangeDraft>) {
		onChange({ ...entry, draft: { ...draft, ...next } })
	}

	return (
		<CalculatorLayout
			issues={fieldIssues(result)}
			summary={<Summary outcome={result}>{({ stops }) => ({ label: 'Dynamic range', value: `${formatFixed(stops, 1)} stops` })}</Summary>}
			bar={<DraftBar entry={entry} onChange={onChange} context={context} example={DYNAMIC_RANGE_EXAMPLE} />}
			inputs={
				<FieldGrid>
					<NumberField label="Full well" suffix="e⁻" value={draft.fullWell} onChange={(fullWell) => set({ fullWell })} />
					<NumberField label="Read noise" suffix="e⁻" value={draft.readNoise} onChange={(readNoise) => set({ readNoise })} />
				</FieldGrid>
			}
			results={
				<OutcomeView outcome={result}>
					{({ ratio, stops, decibels }) => (
						<>
							<Primary label="Dynamic range">{`${formatFixed(stops, 1)} stops`}</Primary>
							<DataRow label="Ratio">{`${formatFixed(ratio, 0)} : 1`}</DataRow>
							<DataRow label="In decibels">{`${formatFixed(decibels, 1)} dB`}</DataRow>
						</>
					)}
				</OutcomeView>
			}
			notes={
				<FormulaNotes>
					<Formula>
						DR = FW / RN{'\n'}stops = log₂ DR{'\n'}dB = 20 × log₁₀ DR
					</Formula>
					<p className="m-0">FW is the full well and RN the read noise, both in electrons at the same gain setting: on a CMOS camera both change with the gain, so the range is that of one gain.</p>
					<p className="m-0">The range of one exposure: an analog-to-digital converter with fewer bits than the stops can hold, or an offset that clips the darkest pixels, gives less. A stack of N frames extends it by about ½ log₂ N stops.</p>
				</FormulaNotes>
			}
		/>
	)
}

// Saturation Time calculator.
export function SaturationCalculator({ entry, onChange, context }: CalculatorViewProps<SaturationDraft>) {
	const { draft } = entry
	const result = saturation(draft)

	// Changes one field of the draft.
	function set(next: Partial<SaturationDraft>) {
		onChange({ ...entry, draft: { ...draft, ...next } })
	}

	return (
		<CalculatorLayout
			issues={fieldIssues(result)}
			summary={<Summary outcome={result}>{({ time }) => ({ label: 'Saturates in', value: formatDuration(time) })}</Summary>}
			bar={<DraftBar entry={entry} onChange={onChange} context={context} example={SATURATION_EXAMPLE} />}
			inputs={
				<FieldGrid>
					<NumberField label="Full well" suffix="e⁻" value={draft.fullWell} onChange={(fullWell) => set({ fullWell })} />
					<NumberField label="Pixel rate" suffix="e⁻/s" value={draft.rate} onChange={(rate) => set({ rate })} />
					<NumberField label="Exposure" suffix="s" optional value={draft.exposure} onChange={(exposure) => set({ exposure })} />
				</FieldGrid>
			}
			results={
				<OutcomeView outcome={result}>
					{({ time, fill }) => (
						<>
							<Primary label="Saturates in">{formatDuration(time)}</Primary>
							{fill !== undefined && <DataRow label="Full well at the exposure">{fill > 1 ? `${formatPercent(fill)}: saturated` : formatPercent(fill)}</DataRow>}
						</>
					)}
				</OutcomeView>
			}
			notes={
				<FormulaNotes>
					<Formula>t_sat = FW / rate</Formula>
					<p className="m-0">FW is the full well in electrons and the rate that of the brightest pixel, the core of a star with the sky and the dark current under it, in electrons per second.</p>
					<p className="m-0">A linear sensor up to its full well: most sensors leave linearity before it, and a 12- or 14-bit converter or a high gain can clip the signal at a lower level.</p>
				</FormulaNotes>
			}
		/>
	)
}

// Sky-Limited Exposure calculator.
export function SkyLimitedCalculator({ entry, onChange, context }: CalculatorViewProps<SkyLimitedDraft>) {
	const { draft } = entry
	const result = skyLimited(draft)

	// Changes one field of the draft.
	function set(next: Partial<SkyLimitedDraft>) {
		onChange({ ...entry, draft: { ...draft, ...next } })
	}

	return (
		<CalculatorLayout
			issues={fieldIssues(result)}
			summary={<Summary outcome={result}>{({ exposure }) => ({ label: 'Sky-limited from', value: `≈ ${formatDuration(exposure)}` })}</Summary>}
			bar={<DraftBar entry={entry} onChange={onChange} context={context} example={SKY_LIMITED_EXAMPLE} />}
			inputs={
				<>
					<SegmentedControl label="Sky from" options={SKY_SOURCES} value={draft.source} onChange={(source) => set({ source })} format={(source) => (source === 'frame' ? 'Background of a frame' : 'Sky rate')} />
					<FieldGrid>
						<NumberField label="Read noise" suffix="e⁻" value={draft.readNoise} onChange={(readNoise) => set({ readNoise })} />
						{draft.source === 'rate' ? (
							<NumberField label="Sky rate" suffix="e⁻/s/px" value={draft.skyRate} onChange={(skyRate) => set({ skyRate })} />
						) : (
							<>
								<NumberField label="Background" suffix="ADU" value={draft.background} onChange={(background) => set({ background })} />
								<NumberField label="Bias" suffix="ADU" value={draft.bias} onChange={(bias) => set({ bias })} />
								<NumberField label="Frame exposure" suffix="s" value={draft.frameExposure} onChange={(frameExposure) => set({ frameExposure })} />
								<NumberField label="Gain" suffix="e⁻/ADU" value={draft.gain} onChange={(gain) => set({ gain })} />
							</>
						)}
						<NumberField label="Planned exposure" suffix="s" optional value={draft.planned} onChange={(planned) => set({ planned })} />
					</FieldGrid>
				</>
			}
			results={
				<OutcomeView outcome={result}>
					{({ exposure, skyRate, plannedExcess }) => (
						<>
							<Primary label="Sky-limited from">{`≈ ${formatDuration(exposure)}`}</Primary>
							<DataRow label="Read noise adds there">{excessText(SKY_LIMITED_EXCESS)}</DataRow>
							{draft.source === 'frame' && <DataRow label="Sky rate">{`${formatFixed(skyRate, 3)} e⁻/s/px`}</DataRow>}
							{plannedExcess !== undefined && <DataRow label="Read noise adds at the plan">{excessText(plannedExcess)}</DataRow>}
						</>
					)}
				</OutcomeView>
			}
			notes={
				<FormulaNotes>
					<Formula>t ≈ 10 × RN² / sky{'\n'}sky = (background − bias) × gain / t_frame</Formula>
					<p className="m-0">RN is the read noise in electrons and sky the sky rate per pixel in electrons per second; from a frame, the background and the bias are levels in ADU, and the gain the conversion gain in e⁻/ADU at the frame's gain setting.</p>
					<p className="m-0">
						At that exposure the sky variance is 10 times the read noise variance, so the read noise adds about 4.9 % to the noise: a planning criterion, not an optimum. Longer exposures gain little against the read noise, and tracking, seeing, satellites, and saturation may call for shorter ones, so read
						it as "from ≈ t".
					</p>
				</FormulaNotes>
			}
		/>
	)
}
