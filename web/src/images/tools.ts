import type { ComponentType } from 'react'
import type { IconName } from '../ui/Icon'
import { AnnotationPanel } from './AnnotationPanel'
import { AutoFocusTool } from './AutoFocusTool'
import { CameraAcquisitionTool } from './CameraAcquisitionTool'
import type { CameraOperationContext } from './cameracontext'
import { DarkLibraryWizardTool } from './DarkLibraryWizardTool'
import { DarvTool } from './DarvTool'
import { FlatWizardTool } from './FlatWizardTool'
import { GuidingTool } from './GuidingTool'
import { ImageInspector } from './ImageInspector'
import type { ImageDocument, ImageViewState } from './images'
import { IPolarTool } from './IPolarTool'
import { LiveStackingTool } from './LiveStackingTool'
import { MountNudgeTool } from './MountNudgeTool'
import { PlateSolverPanel } from './PlateSolverPanel'
import { PointingModelBuilderTool } from './PointingModelBuilderTool'
import { SensorCharacterizationTool } from './SensorCharacterizationTool'
import { StarDetectionPanel } from './StarDetectionPanel'
import { StarProfileInspectorPanel } from './StarProfileInspectorPanel'
import { StreakDetectionPanel } from './StreakDetectionPanel'
import { TargetCenteringTool } from './TargetCenteringTool'
import { TppaTool } from './TppaTool'

// Static registry of the contextual tools of the Images workspace, in two categories: image tools, which work on the
// document shown, and camera operations, which command the camera of a camera tab and the equipment associated with
// it. A tool replaces the contextual panel of one document, and each document remembers the tool it shows, so two
// documents can show different tools. The Image Inspector is the default. Camera operations are listed only on
// camera tabs, never on a file document. A tool without a panel is listed but cannot be selected. Selecting
// a tool never starts or stops an operation. A tool that draws over the image hides or shows that drawing from its
// panel's header, apart from the other overlays. This registry is the only place Images tools are declared.

// Contextual tools of the Images workspace, in tool bar order: the image tools, then the camera operations in the order of
// the night, those that align the mount, those that capture, and those that calibrate.
export const IMAGE_TOOLS = [
	'inspector',
	'plate-solver',
	'star-detection',
	'star-profile',
	'streak-detection',
	'annotation',
	'darv',
	'tppa',
	'ipolar',
	'pointing-model-builder',
	'camera-acquisition',
	'live-stacking',
	'auto-focus',
	'guiding',
	'target-centering',
	'mount-nudge',
	'flat-wizard',
	'dark-library-wizard',
	'sensor-characterization',
] as const

// Identifier of an Images contextual tool.
export type ImageToolId = (typeof IMAGE_TOOLS)[number]

// Category of a tool: an image tool, or a camera operation of a camera tab.
export type ImageToolCategory = 'image' | 'camera'

// Heading of each category in the tool bar's overflow list.
export const IMAGE_TOOL_CATEGORY_LABELS: Readonly<Record<ImageToolCategory, string>> = { image: 'Image Tools', camera: 'Camera Operations' }

// Group of a camera operation, in the order of the night: aligning the mount, capturing, and calibrating.
export type CameraToolGroup = 'align' | 'capture' | 'calibrate'

// Heading of each group of camera operations in the tool bar's overflow list.
export const CAMERA_TOOL_GROUP_LABELS: Readonly<Record<CameraToolGroup, string>> = { align: 'Align', capture: 'Capture', calibrate: 'Calibrate' }

// Properties of a tool's contextual panel.
export interface ImageToolPanelProps {
	// Active document; absent when none is open.
	readonly document?: ImageDocument
	// View state of the active document.
	readonly view?: ImageViewState
	// Camera of the active camera tab and the equipment associated with it; absent for any other document.
	readonly camera?: CameraOperationContext
	// Opens the file chooser.
	readonly onOpen: () => void
}

// Properties common to every Images contextual tool.
interface ImageToolBase {
	// Tool identifier.
	readonly id: ImageToolId
	// Display name, the tooltip of its button in the tool bar and its entry in the overflow list.
	readonly label: string
	// Icon of its button in the tool bar.
	readonly icon: IconName
	// Heading of the contextual panel.
	readonly panelTitle: string
	// Contextual panel content; absent for a tool that is not implemented yet.
	readonly panel?: ComponentType<ImageToolPanelProps>
	// Whether the tool draws over the image, which gives its panel's header a toggle that hides or shows that drawing.
	readonly overlay?: boolean
}

// Definition of an image tool, which works on any document.
export interface ImageToolOnImage extends ImageToolBase {
	readonly category: 'image'
}

// Definition of a camera operation, which works only on a camera tab; its frames reach the tab through the latest
// frame of the camera, never through a viewer of its own.
export interface CameraOperationTool extends ImageToolBase {
	readonly category: 'camera'
	// Group it is listed in.
	readonly group: CameraToolGroup
}

// Definition of an Images contextual tool.
export type ImageToolDefinition = ImageToolOnImage | CameraOperationTool

// Definition of every Images contextual tool, by id.
export const IMAGE_TOOL_DEFINITIONS: Readonly<Record<ImageToolId, ImageToolDefinition>> = {
	inspector: { id: 'inspector', label: 'Image Inspector', panelTitle: 'Image Inspector', icon: 'histogram', category: 'image', panel: ImageInspector, overlay: true },
	'plate-solver': { id: 'plate-solver', label: 'Plate Solving', panelTitle: 'Plate Solving', icon: 'plateSolve', category: 'image', panel: PlateSolverPanel, overlay: true },
	'star-detection': { id: 'star-detection', label: 'Star Detection', panelTitle: 'Star Detection', icon: 'starDetection', category: 'image', panel: StarDetectionPanel, overlay: true },
	'star-profile': { id: 'star-profile', label: 'Star Profile Inspector', panelTitle: 'Star Profile Inspector', icon: 'starProfile', category: 'image', panel: StarProfileInspectorPanel, overlay: true },
	'streak-detection': { id: 'streak-detection', label: 'Streak Detection', panelTitle: 'Streak Detection', icon: 'streakDetection', category: 'image', panel: StreakDetectionPanel, overlay: true },
	annotation: { id: 'annotation', label: 'Annotation', panelTitle: 'Annotation', icon: 'annotation', category: 'image', panel: AnnotationPanel, overlay: true },
	'camera-acquisition': { id: 'camera-acquisition', label: 'Acquisition', panelTitle: 'Acquisition', icon: 'shutter', category: 'camera', group: 'capture', panel: CameraAcquisitionTool },
	'live-stacking': { id: 'live-stacking', label: 'Live Stacking', panelTitle: 'Live Stacking', icon: 'liveStack', category: 'camera', group: 'capture', panel: LiveStackingTool },
	'auto-focus': { id: 'auto-focus', label: 'Auto Focus', panelTitle: 'Auto Focus', icon: 'focusCurve', category: 'camera', group: 'capture', panel: AutoFocusTool },
	'mount-nudge': { id: 'mount-nudge', label: 'Mount Nudge', panelTitle: 'Mount Nudge', icon: 'move', category: 'camera', group: 'capture', panel: MountNudgeTool },
	guiding: { id: 'guiding', label: 'Guiding', panelTitle: 'Guiding', icon: 'guideStar', category: 'camera', group: 'capture', panel: GuidingTool, overlay: true },
	darv: { id: 'darv', label: 'DARV', panelTitle: 'DARV', icon: 'darv', category: 'camera', group: 'align', panel: DarvTool, overlay: true },
	tppa: { id: 'tppa', label: 'TPPA', panelTitle: 'TPPA', icon: 'threePoint', category: 'camera', group: 'align', panel: TppaTool, overlay: true },
	ipolar: { id: 'ipolar', label: 'iPolar', panelTitle: 'iPolar', icon: 'polarScope', category: 'camera', group: 'align', panel: IPolarTool, overlay: true },
	'pointing-model-builder': { id: 'pointing-model-builder', label: 'Pointing Model Builder', panelTitle: 'Pointing Model Builder', icon: 'pointingModel', category: 'camera', group: 'align', panel: PointingModelBuilderTool },
	'target-centering': { id: 'target-centering', label: 'Target Centering', panelTitle: 'Target Centering', icon: 'target', category: 'camera', group: 'capture', panel: TargetCenteringTool, overlay: true },
	'flat-wizard': { id: 'flat-wizard', label: 'Flat Wizard', panelTitle: 'Flat Wizard', icon: 'flatField', category: 'camera', group: 'calibrate', panel: FlatWizardTool },
	'dark-library-wizard': { id: 'dark-library-wizard', label: 'Dark Library Wizard', panelTitle: 'Dark Library Wizard', icon: 'darkLibrary', category: 'camera', group: 'calibrate', panel: DarkLibraryWizardTool },
	'sensor-characterization': { id: 'sensor-characterization', label: 'Sensor Characterization', panelTitle: 'Sensor Characterization', icon: 'sensorChip', category: 'camera', group: 'calibrate', panel: SensorCharacterizationTool },
}

// Returns the section of the tool bar a tool is in: the image tools, or the group of a camera operation.
export function imageToolSection(id: ImageToolId): 'image' | CameraToolGroup {
	const tool = IMAGE_TOOL_DEFINITIONS[id]
	return tool.category === 'camera' ? tool.group : 'image'
}

// Returns the heading a tool is listed under in the tool bar's overflow list: the image tools, or the group of a camera
// operation.
export function imageToolGroup(id: ImageToolId): string {
	const section = imageToolSection(id)
	return section === 'image' ? IMAGE_TOOL_CATEGORY_LABELS.image : CAMERA_TOOL_GROUP_LABELS[section]
}

// Returns the tools of the tool bar of a document, in tool bar order: every image tool, plus the camera
// operations only on a camera tab, so a file or no document never lists them.
export function imageToolsFor(document?: Pick<ImageDocument, 'source'>): readonly ImageToolId[] {
	return document?.source.kind === 'camera' ? IMAGE_TOOLS : IMAGE_TOOLS.filter((id) => IMAGE_TOOL_DEFINITIONS[id].category === 'image')
}

// Returns why a listed tool cannot be selected, or undefined when it can: a tool without a panel is not implemented
// yet. The devices a camera operation needs are checked by its panel, which says what to set up, so a tab can still
// show an operation whose equipment is missing.
export function imageToolUnavailable(id: ImageToolId): string | undefined {
	return IMAGE_TOOL_DEFINITIONS[id].panel ? undefined : 'Not available yet.'
}

// Width of a button of the tool bar, in CSS pixels: an IconButton (`size-9.5`).
export const TOOL_BAR_BUTTON_WIDTH = 33.25

// Space between two items of the tool bar, in CSS pixels (`gap-0.5`).
export const TOOL_BAR_GAP = 2

// Width of the divider between the image tools and the camera operations, margins included, in CSS pixels
// (`w-px` with `mx-1`).
export const TOOL_BAR_DIVIDER_WIDTH = 9

// Tools of a tool bar split by the room it has.
export interface ImageToolBarLayout {
	// Tools shown as buttons, in tool bar order.
	readonly shown: readonly ImageToolId[]
	// Tools listed by the overflow button, in tool bar order; empty when every tool has a button and the overflow button
	// is not shown.
	readonly overflow: readonly ImageToolId[]
}

// Returns the width, in CSS pixels, of a tool bar with a button for each of the given tools, in tool bar order, a
// divider wherever the section changes (the image tools, then each group of camera operations), and the overflow button
// when overflow is true.
export function imageToolBarWidth(tools: readonly ImageToolId[], overflow: boolean): number {
	let items = tools.length + (overflow ? 1 : 0)
	let width = items * TOOL_BAR_BUTTON_WIDTH

	for (let i = 1; i < tools.length; i++) {
		if (imageToolSection(tools[i]) !== imageToolSection(tools[i - 1])) {
			width += TOOL_BAR_DIVIDER_WIDTH
			items++
		}
	}

	return items > 0 ? width + (items - 1) * TOOL_BAR_GAP : 0
}

// Returns the first count tools, in tool bar order, with the selected tool in place of the last of them when it is not
// already among them.
function leadingTools(tools: readonly ImageToolId[], selected: ImageToolId, count: number): readonly ImageToolId[] {
	const shown = tools.slice(0, count)
	return shown.includes(selected) || !tools.includes(selected) ? shown : [...shown.slice(0, count - 1), selected]
}

// Splits the tools of a tool bar, in tool bar order, between buttons and the overflow list for a bar width CSS pixels
// wide: every tool has a button when they all fit; otherwise as many leading tools as fit beside the overflow button,
// the selected tool always among them, so the active tool stays visible. At least one button is shown however narrow the
// bar is.
export function fitImageToolBar(tools: readonly ImageToolId[], selected: ImageToolId, width: number): ImageToolBarLayout {
	if (tools.length <= 1 || imageToolBarWidth(tools, false) <= width) return { shown: tools, overflow: [] }

	let shown = leadingTools(tools, selected, 1)

	for (let count = tools.length - 1; count > 1; count--) {
		const candidate = leadingTools(tools, selected, count)

		if (imageToolBarWidth(candidate, true) <= width) {
			shown = candidate
			break
		}
	}

	return { shown, overflow: tools.filter((id) => !shown.includes(id)) }
}
