import type { FWHMSamplingKind } from 'nebulosa/src/astronomy/formulas'
import { CameraModelSearch } from '../../equipment/CameraModelSearch'
import { TelescopeModelSearch } from '../../equipment/TelescopeModelSearch'
import { formatFixed, formatMillimeters } from '../../format'
import { DataRow } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { CalculatorLayout, type CalculatorViewProps, DraftBar, FieldGrid, Formula, FormulaNotes, NumberField, OptionalDataRow, OutcomeView, Primary, Summary } from './CalculatorParts'
import { DIFFRACTION_EXAMPLE, type DiffractionDraft, diffraction, diffractionFromOptics, diffractionFromTelescopeModel, SAMPLING_EXAMPLE, type SamplingDraft, type SamplingMode, sampling, samplingFromOptics } from './sampling'
import { fieldIssues, positiveText } from './values'

// Views of the Sampling & Focus calculators: Sampling and Diffraction & Focus, whose pixel size can be taken from a model of
// the camera model catalog.

// Sampling modes in display order.
const SAMPLING_MODES: readonly SamplingMode[] = ['seeing', 'fwhm']

// Display name of each sampling class.
const SAMPLING_KIND_LABELS: Readonly<Record<FWHMSamplingKind, string>> = {
	undersampled: 'Undersampled (below 2 px)',
	optimal: 'Within 2–3 px',
	oversampled: 'Oversampled (above 3 px)',
}

// Sampling calculator.
export function SamplingCalculator({ entry, onChange, context }: CalculatorViewProps<SamplingDraft>) {
	const { draft } = entry
	const result = sampling(draft)

	// Changes one field of the draft.
	function set(next: Partial<SamplingDraft>) {
		onChange({ ...entry, draft: { ...draft, ...next } })
	}

	return (
		<CalculatorLayout
			issues={fieldIssues(result, result.status === 'ready' ? result.value.recommendedFocalLength : undefined)}
			summary={<Summary outcome={result}>{({ fwhmPixels }) => ({ label: 'Stellar FWHM', value: `${formatFixed(fwhmPixels, 2)} px` })}</Summary>}
			bar={<DraftBar entry={entry} onChange={onChange} context={context} example={SAMPLING_EXAMPLE} fromOptics={samplingFromOptics} />}
			inputs={
				<>
					<SegmentedControl label="Compute from" options={SAMPLING_MODES} value={draft.mode} onChange={(mode) => set({ mode })} format={(mode) => (mode === 'seeing' ? 'Seeing' : 'Measured FWHM')} />
					<FieldGrid>
						<NumberField label="Image scale" suffix="″/px" value={draft.scale} onChange={(scale) => set({ scale })} />
						{draft.mode === 'seeing' ? <NumberField label="Seeing (FWHM)" field="Seeing" suffix="″" value={draft.seeing} onChange={(seeing) => set({ seeing })} /> : <NumberField label="Measured FWHM" suffix="px" value={draft.fwhm} onChange={(fwhm) => set({ fwhm })} />}
						<NumberField label="Pixel size" suffix="µm" optional value={draft.pixelSize} onChange={(pixelSize) => set({ pixelSize })} />
						<NumberField label="Target FWHM" suffix="px" optional value={draft.targetSampling} onChange={(targetSampling) => set({ targetSampling })} />
					</FieldGrid>
					<CameraModelSearch label="Pixel size from a camera model" onPick={(model) => model.pixelSize !== undefined && set({ pixelSize: positiveText(model.pixelSize) })} />
					<Notice>{draft.mode === 'seeing' ? 'The seeing is the FWHM of a star in arcseconds, not its HFD.' : 'The FWHM of stars measured on a frame, in pixels; an HFD is a different measure.'} The pixel size and target FWHM give the focal length for that sampling.</Notice>
				</>
			}
			results={
				<OutcomeView outcome={result}>
					{({ fwhmPixels, kind, seeing, recommendedFocalLength }) => (
						<>
							<Primary label="Stellar FWHM">{formatFixed(fwhmPixels, 2)} px</Primary>
							<DataRow label="Sampling">{SAMPLING_KIND_LABELS[kind]}</DataRow>
							{draft.mode === 'fwhm' && <DataRow label="Seeing">{formatFixed(seeing, 2)}″</DataRow>}
							<OptionalDataRow label="Focal length for the target" outcome={recommendedFocalLength} hint="Enter the pixel size and a target FWHM.">
								{(focalLength) => formatMillimeters(focalLength)}
							</OptionalDataRow>
						</>
					)}
				</OutcomeView>
			}
			notes={
				<FormulaNotes>
					<Formula>
						FWHM_px = seeing / scale{'\n'}seeing = FWHM_px × scale{'\n'}F = 206.265 × pixel × FWHM_px / seeing
					</Formula>
					<p className="m-0">The seeing and the image scale are in arcseconds; the pixel size in micrometers gives the focal length F in millimeters.</p>
					<p className="m-0">A FWHM of 2 to 3 px is a common rule of thumb for imaging, not an absolute optimum: guiding, optics, and processing shift it, and it does not guarantee image quality.</p>
				</FormulaNotes>
			}
		/>
	)
}

// Diffraction & Focus calculator.
export function DiffractionCalculator({ entry, onChange, context }: CalculatorViewProps<DiffractionDraft>) {
	const { draft } = entry
	const result = diffraction(draft)

	// Changes one field of the draft.
	function set(next: Partial<DiffractionDraft>) {
		onChange({ ...entry, draft: { ...draft, ...next } })
	}

	return (
		<CalculatorLayout
			issues={fieldIssues(result)}
			summary={<Summary outcome={result}>{({ airyDisk }) => ({ label: 'Airy disk', value: `${formatFixed(airyDisk, 2)} µm` })}</Summary>}
			bar={<DraftBar entry={entry} onChange={onChange} context={context} example={DIFFRACTION_EXAMPLE} fromOptics={diffractionFromOptics} />}
			inputs={
				<>
					<FieldGrid>
						<NumberField label="Wavelength" suffix="nm" value={draft.wavelength} onChange={(wavelength) => set({ wavelength })} />
						<NumberField label="Focal ratio (f/)" field="Focal ratio" value={draft.focalRatio} onChange={(focalRatio) => set({ focalRatio })} />
						<NumberField label="Pixel size" suffix="µm" optional value={draft.pixelSize} onChange={(pixelSize) => set({ pixelSize })} />
					</FieldGrid>
					<TelescopeModelSearch label="Focal ratio from a telescope model" onPick={(model) => onChange({ ...entry, draft: diffractionFromTelescopeModel(draft, model) })} />
					<CameraModelSearch label="Pixel size from a camera model" onPick={(model) => model.pixelSize !== undefined && set({ pixelSize: positiveText(model.pixelSize) })} />
					<Notice>550 nm is green light, near the eye&apos;s peak; Hα is 656.3 nm. The focal ratio is that of the effective focal length; importing needs the aperture, and a telescope model gives its native ratio, without reducer or Barlow.</Notice>
				</>
			}
			results={
				<OutcomeView outcome={result}>
					{({ airyDisk, airyDiskPixels, criticalFocusZone }) => (
						<>
							<Primary label="Airy disk">{formatFixed(airyDisk, 2)} µm</Primary>
							<DataRow label="Airy disk on the sensor">{airyDiskPixels === undefined ? <span className="text-xs text-ink-300">Enter the pixel size.</span> : `${formatFixed(airyDiskPixels, 2)} px`}</DataRow>
							<DataRow label="Critical focus zone">{formatFixed(criticalFocusZone, 1)} µm</DataRow>
						</>
					)}
				</OutcomeView>
			}
			notes={
				<FormulaNotes>
					<Formula>Airy = 2.44 × λ × N{'\n'}CFZ ≈ 4.88 × λ × N²</Formula>
					<p className="m-0">λ is the wavelength in micrometers and N the focal ratio; the Airy disk is the diameter to the first dark ring in micrometers, and the critical focus zone is in micrometers of focuser travel.</p>
					<p className="m-0">Both assume perfect, unobstructed optics at one wavelength. Seeing usually makes stars far larger than the Airy disk, and this approximation of the focus zone ignores the seeing and the sensor; it is a first estimate of the focus tolerance.</p>
				</FormulaNotes>
			}
		/>
	)
}
