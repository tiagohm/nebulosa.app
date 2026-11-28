import type { GuidingStarProfile } from 'api'
import { formatDegrees, formatFixed, formatList, formatPixelLength, formatPixelPosition, formatSentence, MISSING } from '../format'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { FLAG_LABELS, formatFlux, formatLevel, formatSignal } from '../stars/starprofile.format'
import { consecutiveOffsets } from '../stars/starprofile.plot'
import { StarProfilePlot } from '../stars/StarProfilePlot'
import { ChartLegend, LegendItem } from '../ui/ChartLegend'
import { DataList, DataRow } from '../ui/DataRow'
import { Notice } from '../ui/Notice'

// Star Profile section of the Guiding panel: the horizontal and vertical cuts through the guide star of the latest
// measured frame, plotted above its half maximum, and every measurement of its profile (position, quality, SNR, flux,
// peak, background and noise, HFD, FWHM and its axes, shape and orientation, the model, and the flags of a degraded
// measurement). Positions and widths are guide-camera pixels, with arcseconds when the pixel scale is known;
// intensities are ADU for an integer frame and normalized samples for a floating one. It starts collapsed, summarized by
// the HFD and the SNR, so the session above it stays in view.

interface StarProfileSectionProps {
	// Profile of the guide star of the latest measured frame.
	readonly star: GuidingStarProfile
	// Arcseconds per guide-camera pixel; absent while unknown.
	readonly pixelScale?: number
	// Latest frame of the session, to tell a profile of an older frame.
	readonly frameId?: number
}

// Plot and measurements of the guide star.
export function StarProfileSection({ star, pixelScale, frameId }: StarProfileSectionProps) {
	const stale = frameId !== undefined && frameId !== star.frameId
	const { horizontal, vertical } = star
	// Whole ADU for an integer frame, the normalized samples of a floating one, written as the Star Profile Inspector does.
	const conversion = { unit: star.adu > 1 ? 'adu' : 'source', scale: star.adu > 1 ? star.adu : 1, offset: 0, rescaled: false } as const

	return (
		<CollapsibleSection id="images.guiding.star-profile" title="Star Profile" summary={`HFD ${formatPixelLength(star.hfd)} · SNR ${formatFixed(star.snr, 1)}`} defaultOpen={false}>
			<StarProfilePlot
				series={[
					{ offsets: consecutiveOffsets(horizontal.from, horizontal.values.length), values: horizontal.values, stroke: 'var(--color-axis-1)' },
					{ offsets: consecutiveOffsets(vertical.from, vertical.values.length), values: vertical.values, stroke: 'var(--color-axis-2)' },
				]}
			/>
			<ChartLegend>
				<LegendItem label="Horizontal">
					<line x1="0" y1="5" x2="16" y2="5" stroke="var(--color-axis-1)" strokeWidth="1.5" />
				</LegendItem>
				<LegendItem label="Vertical">
					<line x1="0" y1="5" x2="16" y2="5" stroke="var(--color-axis-2)" strokeWidth="1.5" />
				</LegendItem>
				<LegendItem label="Half maximum">
					<line x1="0" y1="5" x2="16" y2="5" stroke="var(--color-ink-300)" strokeDasharray="3 3" />
				</LegendItem>
			</ChartLegend>
			<DataList>
				<DataRow label="Frame">{`#${star.frameId}`}</DataRow>
				<DataRow label="Position">{formatPixelPosition(star.x, star.y)}</DataRow>
				<DataRow label="Valid" tone={star.valid ? 'success' : 'danger'}>
					{star.valid ? 'Yes' : 'No'}
				</DataRow>
				<DataRow label="Quality">{formatFixed(star.quality, 2)}</DataRow>
				<DataRow label="SNR">{formatFixed(star.snr, 1)}</DataRow>
				<DataRow label="Flux">{formatFlux(star.flux, conversion)}</DataRow>
				<DataRow label="Peak">{formatSignal(star.peak, conversion)}</DataRow>
				<DataRow label="Background">{formatLevel(star.background, conversion)}</DataRow>
				<DataRow label="Noise (σ)">{formatSignal(star.deviation, conversion)}</DataRow>
				<DataRow label="HFD">{formatPixelLength(star.hfd, pixelScale)}</DataRow>
				<DataRow label="FWHM">{formatPixelLength(star.fwhm, pixelScale)}</DataRow>
				<DataRow label="FWHM major / minor">{star.major === undefined || star.minor === undefined ? MISSING : `${formatFixed(star.major, 2)} / ${formatFixed(star.minor, 2)} px`}</DataRow>
				<DataRow label="Eccentricity">{formatFixed(star.eccentricity, 3)}</DataRow>
				<DataRow label="Elongation">{formatFixed(star.elongation, 3)}</DataRow>
				<DataRow label="Orientation">{star.theta === undefined ? MISSING : formatDegrees(star.theta, 1)}</DataRow>
				<DataRow label="Model">{star.model === 'moffat' ? 'Moffat' : 'Moments'}</DataRow>
			</DataList>
			{star.flags.length > 0 && <Notice>{formatSentence(formatList(star.flags.map((flag) => FLAG_LABELS[flag])))}</Notice>}
			{stale && <Notice>The latest frame was not measured; this is the star of frame #{star.frameId}.</Notice>}
		</CollapsibleSection>
	)
}
