import type { DisplaySettings, DisplayStretch, ImageInfo, RenderResult, Stretch } from 'api'
import { type ReactNode, useState } from 'react'
import { useSnapshot } from 'valtio'
import { clampImageBrightness, NIGHT_IMAGE_BRIGHTNESS_MAX, NIGHT_IMAGE_BRIGHTNESS_MIN, nightMode } from '../shell/nightmode'
import { Actions } from '../ui/Actions'
import { Button } from '../ui/Button'
import { Checkbox } from '../ui/Checkbox'
import { Notice } from '../ui/Notice'
import { Popover } from '../ui/Popover'
import { SegmentedControl } from '../ui/SegmentedControl'
import { Select } from '../ui/Select'
import { Slider } from '../ui/Slider'
import { ToolbarButton } from '../ui/ToolbarButton'
import { AUTO_STRETCH_PRESETS, type AutoStretchPreset, CFA_PATTERNS, type CfaPatternChoice, DEFAULT_AUTO_STRETCH_PRESET, DISPLAY_RANGES, type DisplaySection, type EnabledScnr, ORIGINAL_DISPLAY_SETTINGS, SCNR_CHANNELS, SCNR_METHODS, sectionPatch, STRETCH_MODES } from './display'
import { applyDisplay, copySettings, currentDisplaySettings, type ImageViewState, imagesState, isMosaic, summaryStretch } from './images'

// Display menu of the viewer toolbar of an image document: Show original first, then the segments Debayer, Stretch,
// Tone (brightness and contrast), and Color, then Invert, and the image brightness of the red night mode while it is
// on. Debayer and Invert apply as soon as they change; Stretch, Tone, and Color edit a draft started from the applied
// settings each time the menu opens, applied to the view only by their Apply and discarded when it closes, and Reset
// restores the neutral values in the draft without applying them. Every apply patches only its own settings
// (applyDisplay), and the settings applied are saved in the profile. Debayer cannot be chosen for an image that is not
// a CFA mosaic, nor Color for a grayscale rendering; everything is disabled until the document is first rendered. The
// sections are all kept mounted while the menu is open, so a draft survives a switch. Its button carries the word
// Display where the toolbar has room, and says Original while the original rendering is shown.

// Section of the Display menu: Debayer or a section applied with Apply.
type DisplayPart = 'debayer' | DisplaySection

// Sections of the Display menu, in display order.
const DISPLAY_PARTS: readonly DisplayPart[] = ['debayer', 'stretch', 'tone', 'color']

// Short names of the sections of the Display menu, which fit four segments in its width.
const DISPLAY_PART_LABELS: Readonly<Record<DisplayPart, string>> = { debayer: 'Debayer', stretch: 'Stretch', tone: 'Tone', color: 'Color' }

// CFA pattern choices: the image's own pattern, then every known pattern.
const PATTERN_OPTIONS = ['auto', ...CFA_PATTERNS] as const

// Pattern chosen when debayering is enabled for an image without a trusted pattern, shown in the control.
const FALLBACK_PATTERN: CfaPatternChoice = 'RGGB'

// Display names of the stretch modes.
const STRETCH_MODE_LABELS: Readonly<Record<DisplayStretch['mode'], string>> = { auto: 'Auto', manual: 'Manual', linear: 'Linear' }

// Display names of the auto stretch profiles.
const AUTO_STRETCH_PRESET_LABELS: Readonly<Record<AutoStretchPreset, string>> = { low: 'Low', medium: 'Medium', high: 'High', moon: 'Moon', planet: 'Planet' }

// SCNR applied when it is enabled: green cast removal at half strength.
const DEFAULT_SCNR: EnabledScnr = { enabled: true, channel: 'GREEN', amount: 0.5, method: 'AVERAGE_NEUTRAL' }

// Stretch used for a manual stretch when no rendering exists yet: the identity.
const IDENTITY_STRETCH: Stretch = { midtone: 0.5, shadow: 0, highlight: 1 }

// Props of the display toolbar of a document.
export interface DisplayToolbarProps {
	// Key of the document.
	readonly documentKey: string
	// Opened image of the document; absent while it opens or before a camera tab's first frame.
	readonly info?: ImageInfo
	// View state of the document.
	readonly view: ImageViewState
	// Whether the button shows its word beside its icon; an icon alone on a phone, whose toolbar keeps one row.
	readonly labelled?: boolean
	// Whether the original rendering is shown, which the button says in place of its word.
	readonly original?: boolean
	// Control that shows the original rendering, first in the menu.
	readonly children?: ReactNode
}

// Display menu of a document in the viewer toolbar.
export function DisplayToolbar({ documentKey, info, view, labelled = false, original = false, children }: DisplayToolbarProps) {
	const [open, setOpen] = useState(false)
	const [part, setPart] = useState<DisplayPart>('stretch')
	const applied = view.display.applied
	const rendering = view.rendering?.result
	const ready = info !== undefined && applied !== undefined
	const color = ready && (info.channels === 3 || (info.channels === 1 && applied.debayer.enabled))
	const night = useSnapshot(nightMode)

	function apply(patch: Partial<DisplaySettings>) {
		void applyDisplay(imagesState, documentKey, patch)
	}

	// Inverts the image shown.
	function invert() {
		const current = currentDisplaySettings(imagesState, documentKey)
		if (current) apply({ invert: !current.invert })
	}

	// Returns why a section of the menu cannot be chosen, or undefined when it can.
	function partUnavailable(id: DisplayPart): string | undefined {
		if (id === 'debayer' && !(ready && isMosaic(info))) return 'The image is not a CFA mosaic.'
		if (id === 'color' && !color) return 'The image is shown in grayscale.'
		return undefined
	}

	const shownPart = partUnavailable(part) ? 'stretch' : part

	return (
		<Popover icon="sliders" label="Display" disabled={!ready} open={open} onOpenChange={setOpen} trigger={labelled ? (shown, toggle) => <ToolbarButton icon="sliders" label={original ? 'Original' : 'Display'} title="Display" menu pressed={shown || original} disabled={!ready} onClick={toggle} /> : undefined}>
			{ready && (
				<>
					{children}
					<SegmentedControl options={DISPLAY_PARTS} value={shownPart} format={(p) => DISPLAY_PART_LABELS[p]} disabledReason={partUnavailable} onChange={setPart} />
					<div className={shownPart === 'debayer' ? 'contents' : 'hidden'}>{isMosaic(info) && <DebayerControls info={info} applied={applied} onApply={apply} />}</div>
					<div className={shownPart === 'stretch' ? 'contents' : 'hidden'}>
						<StretchControls applied={applied} color={color} rendering={rendering} onApply={apply} />
					</div>
					<div className={shownPart === 'tone' ? 'contents' : 'hidden'}>
						<ToneControls applied={applied} onApply={apply} />
					</div>
					<div className={shownPart === 'color' ? 'contents' : 'hidden'}>{color && <ColorControls applied={applied} onApply={apply} />}</div>
					<div className="border-t border-line-100 pt-2">
						<Checkbox label="Invert" checked={applied.invert} onChange={invert} />
					</div>
					{night.enabled && <NightImageBrightness value={night.imageBrightness} />}
				</>
			)}
		</Popover>
	)
}

// Brightness limit images are drawn with while the red night mode is on: a display factor of this browser, never a
// change of the data, the stretch, or the histogram.
function NightImageBrightness({ value }: { readonly value: number }) {
	return (
		<div className="flex flex-col gap-1">
			<Slider label={`Image brightness ${Math.round(value * 100)} %`} value={value} min={NIGHT_IMAGE_BRIGHTNESS_MIN} max={NIGHT_IMAGE_BRIGHTNESS_MAX} step={0.05} onChange={(next) => (nightMode.imageBrightness = clampImageBrightness(next))} />
			<p className="m-0 text-xs leading-5 text-ink-300">Images keep their colours in red mode and are only dimmed, in this browser.</p>
		</div>
	)
}

// Props of the debayer controls.
interface DebayerControlsProps {
	// Opened image, a CFA mosaic.
	readonly info: ImageInfo
	// Applied display settings.
	readonly applied: DisplaySettings
	// Applies a patch of display settings.
	readonly onApply: (patch: Partial<DisplaySettings>) => void
}

// Debayering of a mosaic, applied as soon as it changes: whether it is debayered, and with which pattern.
function DebayerControls({ info, applied, onApply }: DebayerControlsProps) {
	const { debayer } = applied

	return (
		<>
			<Checkbox label="Enabled" checked={debayer.enabled} onChange={(enabled) => onApply({ debayer: enabled ? { enabled, pattern: info.cfa ? 'auto' : FALLBACK_PATTERN } : { enabled } })} />
			{debayer.enabled && (
				<>
					<Select
						label="Pattern"
						options={PATTERN_OPTIONS}
						value={debayer.pattern}
						format={(p) => (p === 'auto' ? `Auto${info.cfa ? ` (${info.cfa})` : ''}` : p)}
						disabledReason={(p) => (p === 'auto' && !info.cfa ? 'The header has no known CFA pattern.' : undefined)}
						onChange={(pattern) => onApply({ debayer: { enabled: true, pattern } })}
					/>
					{!info.cfa && <Notice>The header has no known CFA pattern; check that the chosen one matches the sensor.</Notice>}
				</>
			)}
		</>
	)
}

// Props shared by the controls of a section of the display settings.
interface SectionControlsProps {
	// Applied display settings, which the draft starts from.
	readonly applied: DisplaySettings
	// Applies a patch of display settings.
	readonly onApply: (patch: Partial<DisplaySettings>) => void
}

// Returns the draft of a section popup, started from the applied settings when the popup opens, and a function that
// replaces some of its fields.
function useDraft(applied: DisplaySettings) {
	const [draft, setDraft] = useState(() => copySettings(applied))
	return [draft, (patch: Partial<DisplaySettings>) => setDraft({ ...draft, ...patch })] as const
}

// Props of the commands that end a section of the display settings.
interface SectionActionsProps {
	// Section the popup edits.
	readonly section: DisplaySection
	// Draft of the popup.
	readonly draft: DisplaySettings
	// Replaces fields of the draft.
	readonly edit: (patch: Partial<DisplaySettings>) => void
	// Applies a patch of display settings.
	readonly onApply: (patch: Partial<DisplaySettings>) => void
	// Whether the draft cannot be applied.
	readonly invalid?: boolean
}

// Apply, which applies the section of the draft, and Reset, which restores its neutral values in
// the draft.
function SectionActions({ section, draft, edit, onApply, invalid = false }: SectionActionsProps) {
	return (
		<Actions>
			<Button disabled={invalid} onClick={() => onApply(sectionPatch(draft, section))}>
				Apply
			</Button>
			<Button variant="secondary" onClick={() => edit(sectionPatch(ORIGINAL_DISPLAY_SETTINGS, section))}>
				Reset
			</Button>
		</Actions>
	)
}

// Props of the stretch controls.
interface StretchControlsProps extends SectionControlsProps {
	// Whether the image is rendered in color, which offers unlinked channels.
	readonly color: boolean
	// Parameters of the current rendering, which a manual stretch starts from.
	readonly rendering?: RenderResult
}

// Stretch popup: the mode and, for an auto stretch, its profile and channel linking or, for a manual stretch, its levels.
function StretchControls({ applied, color, rendering, onApply }: StretchControlsProps) {
	const [draft, edit] = useDraft(applied)
	const { stretch } = draft
	const invalid = stretch.mode === 'manual' && stretch.stretch.shadow > stretch.stretch.highlight

	function editLevels(levels: Partial<Stretch>) {
		if (stretch.mode === 'manual') edit({ stretch: { mode: 'manual', stretch: { ...stretch.stretch, ...levels } } })
	}

	function selectMode(mode: DisplayStretch['mode']) {
		if (mode === 'auto') edit({ stretch: { mode, preset: DEFAULT_AUTO_STRETCH_PRESET, linked: true } })
		else if (mode === 'manual') edit({ stretch: { mode, stretch: rendering ? summaryStretch(rendering) : IDENTITY_STRETCH } })
		else edit({ stretch: { mode } })
	}

	return (
		<>
			<Select label="Mode" options={STRETCH_MODES} value={stretch.mode} format={(m) => STRETCH_MODE_LABELS[m]} onChange={selectMode} />
			{stretch.mode === 'auto' && <SegmentedControl label="Preset" options={AUTO_STRETCH_PRESETS} value={stretch.preset} format={(p) => AUTO_STRETCH_PRESET_LABELS[p]} onChange={(preset) => edit({ stretch: { ...stretch, preset } })} />}
			{stretch.mode === 'auto' && color && <Checkbox label="Linked channels" checked={stretch.linked} onChange={(linked) => edit({ stretch: { ...stretch, linked } })} />}
			{stretch.mode === 'manual' && (
				<>
					<Slider label="Shadow" {...DISPLAY_RANGES.stretch} value={stretch.stretch.shadow} onChange={(shadow) => editLevels({ shadow })} />
					<Slider label="Midtone" {...DISPLAY_RANGES.stretch} value={stretch.stretch.midtone} onChange={(midtone) => editLevels({ midtone })} />
					<Slider label="Highlight" {...DISPLAY_RANGES.stretch} value={stretch.stretch.highlight} onChange={(highlight) => editLevels({ highlight })} />
					{invalid && <Notice error>Shadow must not exceed highlight.</Notice>}
				</>
			)}
			<SectionActions section="stretch" draft={draft} edit={edit} onApply={onApply} invalid={invalid} />
		</>
	)
}

// Brightness & Contrast popup: brightness, contrast, and gamma.
function ToneControls({ applied, onApply }: SectionControlsProps) {
	const [draft, edit] = useDraft(applied)

	return (
		<>
			<Slider label="Brightness" {...DISPLAY_RANGES.brightness} value={draft.brightness} onChange={(brightness) => edit({ brightness })} />
			<Slider label="Contrast" {...DISPLAY_RANGES.contrast} value={draft.contrast} onChange={(contrast) => edit({ contrast })} />
			<Slider label="Gamma" {...DISPLAY_RANGES.gamma} value={draft.gamma} onChange={(gamma) => edit({ gamma })} />
			<SectionActions section="tone" draft={draft} edit={edit} onApply={onApply} />
		</>
	)
}

// Color popup: saturation and the removal of a color cast (SCNR).
function ColorControls({ applied, onApply }: SectionControlsProps) {
	const [draft, edit] = useDraft(applied)
	const { scnr } = draft

	return (
		<>
			<Slider label="Saturation" {...DISPLAY_RANGES.saturation} value={draft.saturation} onChange={(saturation) => edit({ saturation })} />
			<Checkbox label="Remove color cast (SCNR)" checked={scnr.enabled} onChange={(enabled) => edit({ scnr: enabled ? DEFAULT_SCNR : { enabled } })} />
			{scnr.enabled && <ScnrControls scnr={scnr} onChange={(next) => edit({ scnr: next })} />}
			<SectionActions section="color" draft={draft} edit={edit} onApply={onApply} />
		</>
	)
}

// Props of the SCNR controls.
interface ScnrControlsProps {
	// Enabled SCNR settings.
	readonly scnr: EnabledScnr
	// Called with the edited SCNR settings.
	readonly onChange: (scnr: EnabledScnr) => void
}

// Channel, method, and amount of an enabled SCNR.
function ScnrControls({ scnr, onChange }: ScnrControlsProps) {
	return (
		<>
			<Select label="Channel" options={SCNR_CHANNELS} value={scnr.channel} format={(c) => c[0] + c.slice(1).toLowerCase()} onChange={(channel) => onChange({ ...scnr, channel })} />
			<Select label="Protection" options={SCNR_METHODS} value={scnr.method} format={(m) => m[0] + m.slice(1).replace('_', ' ').toLowerCase()} onChange={(method) => onChange({ ...scnr, method })} />
			<Slider label="Amount" {...DISPLAY_RANGES.scnrAmount} value={scnr.amount} onChange={(amount) => onChange({ ...scnr, amount })} />
		</>
	)
}
