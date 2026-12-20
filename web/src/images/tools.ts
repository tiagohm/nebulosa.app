import type { OperationDevice, OperationKind, OperationRecord } from 'api'
import type { ComponentType } from 'react'
import type { CameraRole } from '../equipment/roles'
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

// Static registry of the contextual tools of the viewer workspace, in two categories: image tools, which work on the
// document shown, and camera operations, which command the camera of a camera tab and the equipment associated with
// it. A tool replaces the contextual panel of one document, and each document remembers the tool it shows, so two
// documents can show different tools. The Image Inspector is the default. Camera operations are listed only on
// camera tabs, never on a file document, and a tab of the Main Camera or of the Guide Camera lists only those its role
// can run; a camera without a role lists them all, since its panels say what is missing. A tab asked for a tool it does
// not list shows Camera Acquisition instead. A tool without a panel is listed but cannot be selected. Selecting
// a tool never starts or stops an operation. A tool that draws over the image hides or shows that drawing from its
// panel's header, apart from the other overlays. This registry is the only place viewer tools are declared, and it
// gives the tool picker of the header its sections, its layout for the room it has, and the tools whose operation runs.

// Contextual tools of the viewer workspace, in tool picker order: the camera operations in the order of the night, those
// that align the mount, those that capture, and those that calibrate, then the image tools.
export const IMAGE_TOOLS = [
	'darv',
	'tppa',
	'ipolar',
	'pointing-model-builder',
	'camera-acquisition',
	'auto-focus',
	'guiding',
	'target-centering',
	'mount-nudge',
	'live-stacking',
	'flat-wizard',
	'dark-library-wizard',
	'sensor-characterization',
	'inspector',
	'plate-solver',
	'star-detection',
	'star-profile',
	'streak-detection',
	'annotation',
] as const

// Identifier of a contextual tool of the viewer.
export type ImageToolId = (typeof IMAGE_TOOLS)[number]

// Category of a tool: an image tool, or a camera operation of a camera tab.
export type ImageToolCategory = 'image' | 'camera'

// Group of a camera operation, in the order of the night: aligning the mount, capturing, and calibrating.
export type CameraToolGroup = 'align' | 'capture' | 'calibrate'

// Section of the tool picker: a group of camera operations, or the image tools.
export type ToolPickerSectionId = CameraToolGroup | 'image'

// Heading of each section of the tool picker.
export const TOOL_PICKER_SECTION_LABELS: Readonly<Record<ToolPickerSectionId, string>> = { align: 'Align', capture: 'Capture', calibrate: 'Calibrate', image: 'Analyze' }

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

// Properties common to every contextual tool of the viewer.
interface ImageToolBase {
	// Tool identifier.
	readonly id: ImageToolId
	// Display name, the tooltip of its button in the tool picker and its entry in the picker's menus.
	readonly label: string
	// Short name, the word of its button in the tool picker.
	readonly short: string
	// Icon of its entry in the picker's menus and in the command palette.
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
	// Roles of the Equipment Setup whose camera tab lists it; absent lists it for every role. A camera without a role lists
	// every operation.
	readonly roles?: readonly CameraRole[]
}

// Definition of a contextual tool of the viewer.
export type ImageToolDefinition = ImageToolOnImage | CameraOperationTool

// Definition of every contextual tool of the viewer, by id.
export const IMAGE_TOOL_DEFINITIONS: Readonly<Record<ImageToolId, ImageToolDefinition>> = {
	inspector: { id: 'inspector', label: 'Image Inspector', short: 'Inspector', panelTitle: 'Image Inspector', icon: 'histogram', category: 'image', panel: ImageInspector, overlay: true },
	'plate-solver': { id: 'plate-solver', label: 'Plate Solving', short: 'Plate solve', panelTitle: 'Plate Solving', icon: 'plateSolve', category: 'image', panel: PlateSolverPanel, overlay: true },
	'star-detection': { id: 'star-detection', label: 'Star Detection', short: 'Stars', panelTitle: 'Star Detection', icon: 'starDetection', category: 'image', panel: StarDetectionPanel, overlay: true },
	'star-profile': { id: 'star-profile', label: 'Star Profile Inspector', short: 'Star profile', panelTitle: 'Star Profile Inspector', icon: 'starProfile', category: 'image', panel: StarProfileInspectorPanel, overlay: true },
	'streak-detection': { id: 'streak-detection', label: 'Streak Detection', short: 'Streaks', panelTitle: 'Streak Detection', icon: 'streakDetection', category: 'image', panel: StreakDetectionPanel, overlay: true },
	annotation: { id: 'annotation', label: 'Annotation', short: 'Annotate', panelTitle: 'Annotation', icon: 'annotation', category: 'image', panel: AnnotationPanel, overlay: true },
	'camera-acquisition': { id: 'camera-acquisition', label: 'Acquisition', short: 'Acquire', panelTitle: 'Acquisition', icon: 'shutter', category: 'camera', group: 'capture', panel: CameraAcquisitionTool },
	'live-stacking': { id: 'live-stacking', label: 'Live Stacking', short: 'Live stack', panelTitle: 'Live Stacking', icon: 'liveStack', category: 'camera', group: 'capture', panel: LiveStackingTool },
	'auto-focus': { id: 'auto-focus', label: 'Auto Focus', short: 'Focus', panelTitle: 'Auto Focus', icon: 'focusCurve', category: 'camera', group: 'capture', panel: AutoFocusTool, roles: ['MAIN_CAMERA'] },
	'mount-nudge': { id: 'mount-nudge', label: 'Mount Nudge', short: 'Nudge', panelTitle: 'Mount Nudge', icon: 'move', category: 'camera', group: 'capture', panel: MountNudgeTool },
	guiding: { id: 'guiding', label: 'Guiding', short: 'Guide', panelTitle: 'Guiding', icon: 'guideStar', category: 'camera', group: 'capture', panel: GuidingTool, overlay: true, roles: ['GUIDE_CAMERA'] },
	darv: { id: 'darv', label: 'DARV', short: 'DARV', panelTitle: 'DARV', icon: 'darv', category: 'camera', group: 'align', panel: DarvTool, overlay: true },
	tppa: { id: 'tppa', label: 'TPPA', short: 'TPPA', panelTitle: 'TPPA', icon: 'threePoint', category: 'camera', group: 'align', panel: TppaTool, overlay: true },
	ipolar: { id: 'ipolar', label: 'iPolar', short: 'iPolar', panelTitle: 'iPolar', icon: 'polarScope', category: 'camera', group: 'align', panel: IPolarTool, overlay: true },
	'pointing-model-builder': { id: 'pointing-model-builder', label: 'Pointing Model Builder', short: 'Model', panelTitle: 'Pointing Model Builder', icon: 'pointingModel', category: 'camera', group: 'align', panel: PointingModelBuilderTool, roles: ['MAIN_CAMERA'] },
	'target-centering': { id: 'target-centering', label: 'Target Centering', short: 'Center', panelTitle: 'Target Centering', icon: 'target', category: 'camera', group: 'capture', panel: TargetCenteringTool, overlay: true, roles: ['MAIN_CAMERA'] },
	'flat-wizard': { id: 'flat-wizard', label: 'Flat Wizard', short: 'Flats', panelTitle: 'Flat Wizard', icon: 'flatField', category: 'camera', group: 'calibrate', panel: FlatWizardTool, roles: ['MAIN_CAMERA'] },
	'dark-library-wizard': { id: 'dark-library-wizard', label: 'Dark Library Wizard', short: 'Darks', panelTitle: 'Dark Library Wizard', icon: 'darkLibrary', category: 'camera', group: 'calibrate', panel: DarkLibraryWizardTool },
	'sensor-characterization': { id: 'sensor-characterization', label: 'Sensor Characterization', short: 'Sensor', panelTitle: 'Sensor Characterization', icon: 'sensorChip', category: 'camera', group: 'calibrate', panel: SensorCharacterizationTool, roles: ['MAIN_CAMERA'] },
}

// Returns the section of the tool picker a tool is in: the group of a camera operation, or the image tools.
export function imageToolSection(id: ImageToolId): ToolPickerSectionId {
	const tool = IMAGE_TOOL_DEFINITIONS[id]
	return tool.category === 'camera' ? tool.group : 'image'
}

// Returns the camera operations the tab of a camera lists, in tool picker order: those of its role in the Equipment
// Setup, or every one for a camera without a role.
export function cameraToolsFor(role: CameraRole | undefined): readonly ImageToolId[] {
	return IMAGE_TOOLS.filter((id) => {
		const tool = IMAGE_TOOL_DEFINITIONS[id]
		return tool.category === 'camera' && (role === undefined || tool.roles === undefined || tool.roles.includes(role))
	})
}

// Returns the tools of the tool picker of a document, in tool picker order: every image tool, with the camera operations
// of the role of its camera (cameraToolsFor) before them only on a camera tab, so a file or no document never lists them.
export function imageToolsFor(document?: Pick<ImageDocument, 'source'>, role?: CameraRole): readonly ImageToolId[] {
	const image = IMAGE_TOOLS.filter((id) => IMAGE_TOOL_DEFINITIONS[id].category === 'image')
	return document?.source.kind === 'camera' ? [...cameraToolsFor(role), ...image] : image
}

// Returns the tool a document shows when it is asked for one, among the tools it lists: the tool itself, or, for one it
// does not list (a handoff to an operation of another role, or a role assigned since), Camera Acquisition on a camera tab
// and the Image Inspector elsewhere.
export function shownImageTool(tool: ImageToolId, tools: readonly ImageToolId[]): ImageToolId {
	return tools.includes(tool) ? tool : tools.includes('camera-acquisition') ? 'camera-acquisition' : 'inspector'
}

// Returns why a listed tool cannot be selected, or undefined when it can: a tool without a panel is not implemented
// yet. The devices a camera operation needs are checked by its panel, which says what to set up, so a tab can still
// show an operation whose equipment is missing.
export function imageToolUnavailable(id: ImageToolId): string | undefined {
	return IMAGE_TOOL_DEFINITIONS[id].panel ? undefined : 'Not available yet.'
}

// Section of the tool picker with its tools.
export interface ToolPickerSection {
	// Section.
	readonly id: ToolPickerSectionId
	// Heading of the section.
	readonly label: string
	// Tools of the section, in tool picker order.
	readonly tools: readonly ImageToolId[]
}

// Returns the sections of the tool picker for the tools of a document, in tool picker order, each with its tools; a
// section without a tool is left out.
export function toolPickerSections(tools: readonly ImageToolId[]): readonly ToolPickerSection[] {
	const sections: { id: ToolPickerSectionId; label: string; tools: ImageToolId[] }[] = []

	for (const id of tools) {
		const section = imageToolSection(id)
		const last = sections.at(-1)
		if (last?.id === section) last.tools.push(id)
		else sections.push({ id: section, label: TOOL_PICKER_SECTION_LABELS[section], tools: [id] })
	}

	return sections
}

// Layout of the tool picker: a labelled button for each tool under the heading of its section (full), a menu button for
// each section (groups), or one menu button for every tool (single).
export type ToolPickerLayout = 'full' | 'groups' | 'single'

// Least width of the tool picker of a camera tab that shows a button for each camera operation, in CSS pixels.
export const TOOL_PICKER_FULL_WIDTH = 800

// Least width of the tool picker of a file that shows a button for each image tool, in CSS pixels.
export const TOOL_PICKER_IMAGE_WIDTH = 440

// Least width of the tool picker that shows a menu button for each section, in CSS pixels.
export const TOOL_PICKER_GROUPS_WIDTH = 400

// Returns the layout of a tool picker width CSS pixels wide with the given sections: a button for each tool when they
// fit, else a menu for each section, else one menu, as on a phone. A picker with one section, a file's, never shows a
// lone section menu.
export function toolPickerLayout(width: number, sections: readonly ToolPickerSection[]): ToolPickerLayout {
	if (sections.length <= 1) return width >= TOOL_PICKER_IMAGE_WIDTH ? 'full' : 'single'
	if (width >= TOOL_PICKER_FULL_WIDTH) return 'full'
	return width >= TOOL_PICKER_GROUPS_WIDTH ? 'groups' : 'single'
}

// Tool whose panel commands each kind of operation a camera takes part in.
export const OPERATION_TOOLS: Readonly<Partial<Record<OperationKind, ImageToolId>>> = {
	'camera.capture': 'camera-acquisition',
	'focuser.autofocus': 'auto-focus',
	'camera.guiding': 'guiding',
	'mount.targetCentering': 'target-centering',
	'mount.darv': 'darv',
	'mount.tppa': 'tppa',
	'camera.ipolar': 'ipolar',
	'mount.pointingModel': 'pointing-model-builder',
	'camera.flatWizard': 'flat-wizard',
	'camera.matchedFlats': 'flat-wizard',
	'camera.darkLibraryWizard': 'dark-library-wizard',
	'camera.sensorCharacterization': 'sensor-characterization',
}

// Returns the tools whose operation runs on a camera, by its exact connection and device ids: those of the running
// operations that hold it. An operation that does not hold the camera, such as a nudge of the mount, marks no tool.
export function runningImageTools(operations: Iterable<Pick<OperationRecord, 'kind' | 'state' | 'devices'>>, camera: OperationDevice): ReadonlySet<ImageToolId> {
	const running = new Set<ImageToolId>()

	for (const operation of operations) {
		const tool = OPERATION_TOOLS[operation.kind]
		if (tool && operation.state === 'running' && operation.devices.some((device) => device.connectionId === camera.connectionId && device.deviceId === camera.deviceId)) running.add(tool)
	}

	return running
}
