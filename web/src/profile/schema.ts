import type {
	AnnotationBodies,
	AnnotationBodySource,
	AnnotationCatalog,
	AutoFocusRequest,
	CaptureDither,
	CaptureRequest,
	CloseApproachBody,
	DarkGroup,
	DisplaySettings,
	FlatWizardFilter,
	GuidingClientSettings,
	GuidingStartRequest,
	LiveStackingCalibration,
	LiveStackingRecipe,
	MeridianFlipExecutorPolicy,
	MeridianFlipSettings,
	MinorBodyFinderSort,
	MountCaptureDither,
	MountRemoteProtocol,
	MountRemoteStartRequest,
	PlateSolveRequest,
	PulseCaptureDither,
	SkyObjectCategory,
	SkyObjectRef,
	SmallBodyOrbitClass,
	StarDetectionRequest,
	StreakDetectorSettings,
	TemperatureSourceType,
} from 'api'
import type { EquipmentSetup } from '../equipment/roles'
import type { TelescopeOptics } from '../framing/geometry'
import type { AnnotationDensity, AnnotationLayers } from '../images/images'
import type { ImageAstrometrySettings } from '../platesolving/preferences'
import type { WorkspaceId } from '../shell/route'
import type { SkyDisplaySettings } from '../sky/display'
import type { StarProfileSettings } from '../stars/starprofile.settings'

// What a profile holds, the defaults of its preferences and camera forms, and the version of the shape of the values the
// server keeps for them. Profiles hold selections and preferences only, never operational device state. Some fields are
// view state: never written to the server, they are kept in browser storage as VIEW_STORAGE of view.ts says.

// Version of the shape of the preferences and camera forms the server keeps (sync.ts). A value of any other version is
// read as absent, never migrated, so a change to the shape of what is kept only raises this number; an added optional
// field, which reads as its default, does not.
export const PROFILE_SETTINGS_VERSION = 21

// Application preferences that belong to a profile. Each preference is added here, with its default in
// defaultSettings when it is not optional, and either kept by the server (PREFERENCES and the camera forms of sync.ts) or
// marked as view state and added to VIEW_FIELDS of view.ts.
export interface ProfileSettings {
	// Whether the contextual panel of each workspace is expanded on wide screens; an absent workspace
	// shows it expanded. Narrow screens open the panel as a drawer. View state.
	panels: Partial<Record<WorkspaceId, boolean>>
	// Server directory an image was opened from last, where the file explorer starts; absent before the
	// first image is opened. View state.
	lastImageDirectory?: string
	// Server directory an image of the viewer was saved to last, where the save dialog starts; absent before the first save.
	// View state.
	lastSaveDirectory?: string
	// Server directory listed last when directories or files were added to an Image Stacking import, where both choosers
	// start; absent before the first one is added. View state.
	lastStackingDirectory?: string
	// Server directory listed last when directories or files were added to a Calibration Library import, where both
	// choosers start; absent before the first one is added. View state.
	lastCalibrationDirectory?: string
	// How the guiding graph under the camera tabs is shown; absent until changed, and then DEFAULT_GUIDING_GRAPH_VIEW
	// holds. View state.
	guidingGraph?: GuidingGraphView
	// Forms of each physical camera edited so far, by its equipment id.
	cameras: Record<string, CameraSettings>
	// Star detection request edited in the viewer → Star Detection, shared by every document and by the frames of Auto
	// Focus and Guiding, with the settings of each detector; absent until edited, and then DEFAULT_STAR_REQUEST holds.
	starDetection?: StarDetectionRequest
	// Settings of the Star Profile Inspector, shared by every document; absent until edited, and then
	// DEFAULT_STAR_PROFILE_SETTINGS holds. The stars it measured are never stored.
	starProfile?: StarProfileSettings
	// Streak detector settings edited in the viewer → Streak Detection, shared by every document; absent until edited, and
	// then DEFAULT_STREAK_SETTINGS holds. The context jobs of a detection are chosen per document, never stored here.
	streakDetection?: StreakDetectorSettings
	// How Annotation draws and what it searches, which every document opened next starts with; absent until edited, and
	// then DEFAULT_ANNOTATION_PREFERENCES holds. Results and the selected object are never stored.
	imageAnnotation?: AnnotationPreferences
	// Plate solving settings shared by every document outside a camera tab, each of which keeps its own hints; absent until
	// edited, and then DEFAULT_CAMERA_PLATE_SOLVING holds. A camera tab uses those of its camera (CameraSettings plateSolving).
	imagePlateSolving?: CameraPlateSolvingSettings
	// Whether the camera tabs of Capture hide their bottom area (the frames carousel or the Focus Curve); absent shows it.
	// View state.
	framesHidden?: boolean
	// Display settings applied last in the viewer to a file, which every image opened next starts with;
	// absent until the first one is applied. Camera frames use those of their camera (CameraSettings display).
	imageDisplay?: DisplaySettings
	// Preferences of the Sky workspace.
	sky: SkySettings
	// Main telescope or lens of the profile's Equipment Setup, which the Main Camera looks through and no device reports;
	// absent until entered. It is planning data only and never sent to any device.
	mainTelescope?: TelescopeOptics
	// Guide telescope or lens of the profile's Equipment Setup, whose effective focal length gives guiding its pixel scale
	// and calibration step; absent until entered. With an off-axis guider it holds the optics of the main telescope.
	guideTelescope?: TelescopeOptics
	// Host and port each Mount Remote Control listener was last started with, by equipment id of the mount, then protocol; absent until edited, and then DEFAULT_MOUNT_REMOTE_BINDINGS holds. A preference only: it never starts,
	// stops, or rebinds a listener.
	mountRemoteControl?: Record<string, Partial<Record<MountRemoteProtocol, MountRemoteBinding>>>
	// Settings each Meridian Flip Monitor was last applied with, by equipment id of the mount; absent until
	// edited, and then DEFAULT_MERIDIAN_FLIP_SETTINGS holds. A preference only: it never enables, disables, or changes a
	// running monitor, whose settings stay the ones it was enabled or updated with.
	meridianFlipMonitor?: Record<string, MeridianFlipSettings>
	// Policy of the Meridian Flip Executor of each mount, by its equipment id; absent until edited, and then
	// DEFAULT_MERIDIAN_FLIP_EXECUTOR_POLICY holds. A preference only: it never arms, disarms, or changes a running execution,
	// which keeps the policy it was asked with.
	meridianFlipExecutor?: Record<string, MeridianFlipExecutorPolicy>
	// Safety sources and policy of each observatory, by equipment id of its anchor (the mount, else the dome of the setup);
	// absent until edited, and then DEFAULT_SAFETY_PREFERENCE holds. A preference only: it never arms, disarms, or changes an
	// armed observatory, whose sources and policy stay the ones it was armed or updated with.
	safety?: Record<string, SafetyPreference>
	// Guide pulse settings of the Mount dithers of each mount, by its equipment id; absent until edited,
	// and then DEFAULT_MOUNT_DITHER_SETTINGS holds. A preference only: a running capture keeps the snapshot of its request.
	mountDither?: Record<string, MountDitherSettings>
	// Focus offsets of the Equipment Setup, by equipment id of the filter wheel, then equipment id of the focuser (the
	// focuser whose steps they are in), then 0-based slot; absent until the first one. A slot without an entry has no offset,
	// which is never zero. Sent with every filter change that applies them; never written to a device.
	focusOffsets?: Record<string, Record<string, Record<string, FocusOffsetEntry>>>
	// Dark filter of the Equipment Setup, by equipment id of the filter wheel: the slot the operator designated as
	// holding an opaque blank; absent when none is. Sent with the light-blocked captures of the Main Camera, which move the
	// wheel there and back; never written to a device.
	darkFilter?: Record<string, DarkFilterEntry>
	// Geometry of the dome around the mount, by equipment id of the dome, then equipment id of the mount; absent until
	// entered. Dome slaving by Nebulosa turns the dome with it; a preference only, which never starts or changes a running
	// slaving.
	domeGeometry?: Record<string, Record<string, DomeGeometryEntry>>
	// Temperature compensation of the focus, by equipment id of the focuser; absent until entered. Temperature compensation
	// by Nebulosa moves the focuser with it, and Auto Focus records the temperature of its source; a preference only, which
	// never starts or changes a running compensation.
	temperatureCompensation?: Record<string, TemperatureCompensationEntry>
	// Appearance of the astrometric aids of solved images in the viewer (coordinates, grid, crosshair, scale bar, orientation);
	// absent until edited, and then DEFAULT_IMAGE_ASTROMETRY holds. Whether a document shows its grid is the document's.
	imageAstrometry?: ImageAstrometrySettings
	// Preferences of the status bar; absent until edited, and then DEFAULT_ASTRONOMICAL_CLOCK_PREFERENCES and
	// DEFAULT_STATUS_CHIPS hold.
	statusBar?: StatusBarPreferences
	// How civil times are shown (Settings → Date & Time); absent until edited, and then DEFAULT_DATE_TIME_PREFERENCES
	// holds. Display only: it never changes an instant or a calculation.
	dateTime?: DateTimePreferences
	// NORAD catalog numbers (canonical decimal strings) of the artificial satellites marked as favorites, in the order they
	// were marked, at most SATELLITE_FAVORITES_MAXIMUM; absent until the first one. A refresh of the satellite catalog never
	// removes one, even when the catalog no longer lists it.
	satelliteFavorites?: readonly string[]
	// Objects of the Sky marked as favorites, other than artificial satellites (kept in satelliteFavorites), in the order
	// they were marked, at most SKY_FAVORITES_MAXIMUM; absent until the first one. Each keeps how it was listed when marked.
	skyFavorites?: readonly SkyFavorite[]
	// Preferences of the Close Approaches tool; absent until edited, and then DEFAULT_CLOSE_APPROACH_PREFERENCES holds. Tab
	// memory, like the results, the selection, and the dates of a search.
	closeApproaches?: CloseApproachPreferences
	// Preferences of the Minor Bodies tool; absent until a search, and then DEFAULT_MINOR_BODY_FINDER_PREFERENCES holds. Tab
	// memory, like the results, the selection, and the evening of a search.
	minorBodyFinder?: MinorBodyFinderPreferences
	// Framing the Observing Planner judges how targets fit (a framing of the Framing tool, or EQUIPMENT_FRAMING_ID or
	// GUIDE_FRAMING_ID); absent means the Main Camera's of the Equipment Setup. View state.
	plannerFramingId?: string
	// Preferences of the Astro Weather tool; absent until edited, and then DEFAULT_ASTRO_WEATHER_PREFERENCES holds. Tab
	// memory, like the forecasts, the sites typed in, and the night shown.
	astroWeather?: AstroWeatherPreferences
}

// How Annotation draws its results and what its next runs ask for.
export interface AnnotationPreferences {
	// Groups drawn.
	readonly layers: AnnotationLayers
	// Whether the objects are labeled.
	readonly labels: boolean
	// Whether the extent of a deep-sky object of known size is drawn as its outline.
	readonly outlines: boolean
	// Whether the predicted motion of a solar-system object during the exposure is drawn.
	readonly motion: boolean
	// How many labels are placed.
	readonly density: AnnotationDensity
	// Faintest magnitude of the next run.
	readonly magnitudeLimit: number
	// Catalog the next catalog run reads: the embedded one, or SIMBAD or Gaia DR3 over the network.
	readonly catalog: AnnotationCatalog
	// Groups the next solar-system search lists.
	readonly bodies: AnnotationBodies
	// Where the next solar-system search finds its bodies: SkyBoT over the network, or the ephemeris of the server.
	readonly bodySource: AnnotationBodySource
	// Whether an object selected in the list is moved to the center of the viewer, keeping its zoom.
	readonly centerSelected: boolean
}

// Annotation of a profile that has not edited it: every group but the constellation names, and the stars of the catalog
// and the brighter deep-sky objects.
export const DEFAULT_ANNOTATION_PREFERENCES: AnnotationPreferences = {
	layers: { stars: true, deepSky: true, solarSystem: true, satellites: true, minorBodies: true, constellations: true, constellationLabels: false },
	labels: true,
	outlines: true,
	motion: true,
	density: 'balanced',
	magnitudeLimit: 12,
	catalog: 'local',
	bodies: { solarSystem: true, satellite: true, minorBody: true },
	bodySource: 'skybot',
	centerSelected: true,
}

// Observing modes of the Astro Weather tool, in the order offered.
export const ASTRO_WEATHER_MODES = ['visual', 'deepSky', 'planetary'] as const

// Observing mode of the Astro Weather tool: how a forecast is read, never what it holds.
export type AstroWeatherMode = (typeof ASTRO_WEATHER_MODES)[number]

// Preferences of the Astro Weather tool.
export interface AstroWeatherPreferences {
	// Observing mode chosen last.
	readonly mode: AstroWeatherMode
}

// Preferences of a profile that has not edited them.
export const DEFAULT_ASTRO_WEATHER_PREFERENCES: AstroWeatherPreferences = { mode: 'visual' }

// Target bodies of the Close Approaches tool, in the order offered, every body last.
export const CLOSE_APPROACH_BODIES: readonly CloseApproachBody[] = ['Earth', 'Moon', 'Merc', 'Venus', 'Mars', 'Juptr', 'Satrn', 'Urnus', 'Neptn', 'Pluto', 'ALL']

// Units of a largest distance: AU, or lunar distances.
export const CLOSE_APPROACH_DISTANCE_UNITS = ['LD', 'au'] as const

// Units a distance is shown in.
export const CLOSE_APPROACH_DISTANCE_DISPLAYS = ['LD', 'au', 'km'] as const

// Unit a distance is shown in.
export type CloseApproachDistanceDisplay = (typeof CLOSE_APPROACH_DISTANCE_DISPLAYS)[number]

// Preferences of the Close Approaches tool: how values are shown, and what a new tab searches first.
export interface CloseApproachPreferences {
	// Unit of the distances shown.
	readonly distanceDisplay: CloseApproachDistanceDisplay
	// Target body of the first search.
	readonly body: CloseApproachBody
	// Largest nominal distance of the first search, in `distanceUnit`, above 0.
	readonly distanceMax: number
	// Unit of `distanceMax`.
	readonly distanceUnit: (typeof CLOSE_APPROACH_DISTANCE_UNITS)[number]
}

// Preferences of a profile that has not edited them: lunar distances and the Earth within 10 LD.
export const DEFAULT_CLOSE_APPROACH_PREFERENCES: CloseApproachPreferences = { distanceDisplay: 'LD', body: 'Earth', distanceMax: 10, distanceUnit: 'LD' }

// Faintest V magnitude a search of the Minor Bodies tool may ask for, and the brightest.
export const MINOR_BODY_FINDER_VMAG_RANGE = [6, 22] as const

// Lowest elevation in degrees a search of the Minor Bodies tool may ask for, and the highest.
export const MINOR_BODY_FINDER_ELEVATION_RANGE = [0, 80] as const

// Spans in days of "first observed in the last N days" the Minor Bodies tool offers.
export const MINOR_BODY_FINDER_RECENT_DAYS = [7, 30, 90, 365] as const

// Preferences of the Minor Bodies tool: the filters and order of the first search of a tab, which always asks about tonight.
export interface MinorBodyFinderPreferences {
	// Faintest predicted V magnitude, within MINOR_BODY_FINDER_VMAG_RANGE.
	readonly vmagMax: number
	// Lowest elevation in degrees, within MINOR_BODY_FINDER_ELEVATION_RANGE.
	readonly elevationMin: number
	// Shortest time above the elevation while dark, in minutes, 0 or more.
	readonly minutesMin: number
	// Objects taken: every one, asteroids, or comets.
	readonly kind: 'all' | 'a' | 'c'
	// Group taken: every object, near-Earth objects, or potentially hazardous asteroids.
	readonly group: 'all' | 'neo' | 'pha'
	// Numbered, unnumbered, or both.
	readonly numbered: 'all' | 'n' | 'u'
	// Orbit classes taken; none takes every class.
	readonly classes: readonly SmallBodyOrbitClass[]
	// Days of "first observed in the last N days", one of MINOR_BODY_FINDER_RECENT_DAYS; absent when off.
	readonly firstObservedWithinDays?: number
	// Order of the rows.
	readonly sort: MinorBodyFinderSort
}

// Preferences of a profile that has not searched: objects brighter than V 14, at least 30° high for 30 minutes, brightest
// first, which suit visual and small-telescope use and answer quickly.
export const DEFAULT_MINOR_BODY_FINDER_PREFERENCES: MinorBodyFinderPreferences = { vmagMax: 14, elevationMin: 30, minutesMin: 30, kind: 'all', group: 'all', numbered: 'all', classes: [], sort: 'vmag' }

// Zones civil times can be shown in by default: the observing site's (the browser's when there is none), UTC, the
// browser's, which each device reads for itself, or one IANA zone, the same on every device.
export const DISPLAY_TIME_ZONE_MODES = ['site', 'utc', 'browser', 'zone'] as const

// Zone civil times are shown in by default.
export type DisplayTimeZoneMode = (typeof DISPLAY_TIME_ZONE_MODES)[number]

// How a profile shows civil times.
export interface DateTimePreferences {
	// Zone of the civil times every screen shows unless a tool overrides it.
	readonly displayTimeZone: DisplayTimeZoneMode
	// IANA zone of the zone mode; absent until one is chosen, and then UTC holds. Kept while another mode is chosen, so
	// choosing the zone mode again brings it back.
	readonly timeZone?: string
}

// Preferences of a profile that has not edited them: times in the observing site's zone.
export const DEFAULT_DATE_TIME_PREFERENCES: DateTimePreferences = { displayTimeZone: 'site' }

// Readings the status bar clock can show: local apparent and mean sidereal time, Julian and Modified Julian Date in UTC,
// and the UTC and local civil time. All of them are the real current time, never the Sky simulation clock.
export const ASTRONOMICAL_CLOCK_READINGS = ['last', 'lmst', 'jd', 'mjd', 'utc', 'local'] as const

// Reading of the status bar clock.
export type AstronomicalClockReading = (typeof ASTRONOMICAL_CLOCK_READINGS)[number]

// What the status bar clock shows.
export interface AstronomicalClockPreferences {
	// Whether the clock is shown.
	readonly enabled: boolean
	// Reading shown first.
	readonly primary: AstronomicalClockReading
	// Reading shown after it when room is left, never the primary one.
	readonly secondary: AstronomicalClockReading | 'none'
	// Whether time-of-day readings show seconds.
	readonly showSeconds: boolean
	// Whether the offset from UTC of the display zone follows the readings, in its short form, such as GMT-3.
	readonly showTimeZone: boolean
}

// Readings the status bar can show for the device of each role, in the order they are shown. The status is what the
// device is doing, such as Slewing, Tracking, or Exposing, or for a safety monitor and a weather station whose driver judges
// its sensors whether it reads safe; the other ones are its measurements.
export const STATUS_CHIP_FIELDS = {
	MAIN_CAMERA: ['status', 'temperature', 'cooler'],
	FILTER_WHEEL: ['status', 'filter'],
	FOCUSER: ['status', 'position', 'temperature'],
	ROTATOR: ['status', 'angle'],
	MOUNT: ['status', 'coordinates'],
	GUIDE_CAMERA: ['status', 'temperature', 'cooler'],
	DOME: ['status', 'shutter', 'azimuth'],
	COVER: ['status'],
	FLAT_PANEL: ['status', 'brightness'],
	WEATHER: ['status', 'temperature', 'humidity', 'dewPoint', 'pressure', 'cloudCover', 'skyTemperature', 'skyQuality', 'rain', 'wind', 'seeing'],
} as const

// Role with a device chip in the status bar.
export type StatusChipRole = keyof typeof STATUS_CHIP_FIELDS

// Reading of a device chip.
export type StatusChipField = (typeof STATUS_CHIP_FIELDS)[StatusChipRole][number]

// What the status bar shows for the device of a role.
export interface StatusChipPreferences {
	// Whether the device has a chip while it is connected; one that is not connected always has one.
	readonly visible: boolean
	// Readings shown after the icon; none shows the icon alone.
	readonly fields: readonly StatusChipField[]
}

// Chips of a profile that has not edited them: every device, with its status and main measurement.
export const DEFAULT_STATUS_CHIPS: Readonly<Record<StatusChipRole, StatusChipPreferences>> = {
	MAIN_CAMERA: { visible: true, fields: ['status', 'temperature'] },
	FILTER_WHEEL: { visible: true, fields: ['status', 'filter'] },
	FOCUSER: { visible: true, fields: ['status', 'position'] },
	ROTATOR: { visible: true, fields: ['status', 'angle'] },
	MOUNT: { visible: true, fields: ['status'] },
	GUIDE_CAMERA: { visible: true, fields: ['status', 'temperature'] },
	DOME: { visible: true, fields: ['status', 'shutter'] },
	COVER: { visible: true, fields: ['status'] },
	FLAT_PANEL: { visible: true, fields: ['status'] },
	WEATHER: { visible: true, fields: ['temperature', 'humidity'] },
}

// Preferences of the status bar.
export interface StatusBarPreferences {
	// What the clock shows.
	readonly astronomicalClock: AstronomicalClockPreferences
	// What each role shows; a role absent here has its DEFAULT_STATUS_CHIPS.
	readonly chips?: Readonly<Partial<Record<StatusChipRole, StatusChipPreferences>>>
}

// Clock of a profile that has not edited it: the local apparent sidereal time, with seconds and the time zone.
export const DEFAULT_ASTRONOMICAL_CLOCK_PREFERENCES: AstronomicalClockPreferences = { enabled: true, primary: 'last', secondary: 'none', showSeconds: true, showTimeZone: true }

// Protocols of the Mount Remote Control listeners, in the order the tool shows them.
export const MOUNT_REMOTE_PROTOCOLS: readonly MountRemoteProtocol[] = ['lx200', 'stellarium']

// Host and port of a Mount Remote Control listener, as started.
export type MountRemoteBinding = MountRemoteStartRequest

// Binding of each protocol before one is entered: every interface, so a planetarium on another machine of the network
// can connect, on the ports Stellarium and most LX200 programs use first (10001 for Stellarium, 10002 for LX200).
export const DEFAULT_MOUNT_REMOTE_BINDINGS: Readonly<Record<MountRemoteProtocol, MountRemoteBinding>> = {
	lx200: { host: '0.0.0.0', port: 10002 },
	stellarium: { host: '0.0.0.0', port: 10001 },
}

// Settings of a Meridian Flip Monitor before any were applied, the defaults of the server: warn 15 minutes before the
// transit, a preferred window from 5 to 15 minutes after it, the deadline near 3 minutes before it closes, and 2 seconds
// to settle. Wall-clock seconds.
export const DEFAULT_MERIDIAN_FLIP_SETTINGS: MeridianFlipSettings = { earlyWarningSeconds: 900, minimumSeconds: 300, maximumSeconds: 900, deadlineWarningSeconds: 180, settleSeconds: 2 }

// Policy of a Meridian Flip Executor before any was edited, the defaults of the server: the driver's own flip when it has
// one, recentering, no Auto Focus, 5 seconds of mount settle, and no inference without the operator's consent.
export const DEFAULT_MERIDIAN_FLIP_EXECUTOR_POLICY: MeridianFlipExecutorPolicy = { strategy: 'auto', recenterAfterFlip: true, autofocusAfterFlip: false, mountSettleSeconds: 5, allowInferredAutoResume: false, treatUnknownMountAsGem: false }

// What Safety watches and shuts down when the observatory reads unsafe, and when, as the profile remembers it per anchor:
// the safety sources, the policy of the server (SafetyPolicy) with the warm-up of the cameras as a choice, whose
// temperatures and rate are read from the cooling form of the main camera when arming. Delays in seconds.
export interface SafetyPreference {
	// Equipment ids of the safety sources Arm sends, in the order they were checked.
	sources: readonly string[]
	// Time the observatory must read unsafe before the shutdown starts, the debounce of a passing cloud; 0 acts at once.
	unsafeDelay: number
	// Time the observatory must read safe after an unsafe episode before it is safe again; 0 is safe at once.
	safeDelay: number
	// Whether the mount stops tracking and parks.
	parkMount: boolean
	// Whether the cover closes.
	closeCover: boolean
	// Whether the dome closes its shutter, or the roll-off roof closes.
	closeEnclosure: boolean
	// Whether the dome parks; never for a roll-off roof declared on the dome's equipment.
	parkDome: boolean
	// Whether the cameras warm up, as the cooling form of the main camera says.
	warmCameras: boolean
}

// Safety preference of an observatory before any was edited: no source, 30 s of debounce, 10 min safe before it is safe
// again, every action of the enclosure, and no warm-up.
export const DEFAULT_SAFETY_PREFERENCE: SafetyPreference = { sources: [], unsafeDelay: 30, safeDelay: 600, parkMount: true, closeCover: true, closeEnclosure: true, parkDome: true, warmCameras: false }

// Longest delay of a Safety policy, in seconds: an hour.
export const SAFETY_MAXIMUM_DELAY = 3600

// Largest early warning and window offset the server accepts, in wall-clock seconds: 6 sidereal hours
// (MAXIMUM_OFFSET_SECONDS of the server).
export const MERIDIAN_FLIP_MAXIMUM_SECONDS = 21541

// Sky preferences of a profile. Where the Sky observes from is the profile's observing site (Profile.activeSiteId).
export interface SkySettings {
	// What the star map shows; absent until the user changes a preference, and then every default holds.
	display?: SkyDisplaySettings
	// Fields of view drawn around the selection; absent until the user changes them. View state.
	framing?: SkyFramingSettings
	// Whether the time bar of the simulation clock is shown under the star map; absent hides it. View state.
	timeBar?: boolean
}

// Which framings of the Framing tool the Sky draws around the selection, all of it view state: every framing that has
// a field, but those hidden, while the fields of view are shown.
export interface SkyFramingSettings {
	// Whether the fields of view are drawn on the map.
	visible: boolean
	// Ids of the framings not drawn (EQUIPMENT_FRAMING_ID or GUIDE_FRAMING_ID for the Equipment Setup's); a new framing is
	// drawn.
	hidden?: readonly string[]
}

// Exposure and camera settings of one physical camera, edited in Camera Acquisition. The other operations that take
// its frames share the camera settings, with an exposure time of their own or none; each operation fits them to the
// camera's capabilities when it starts and keeps that snapshot while it runs, so editing them never changes a running
// operation. Exposure time in seconds; subframe in pixels of the unbinned sensor.
export type CameraExposureSettings = Pick<CaptureRequest, 'exposureTime' | 'gain' | 'offset' | 'binX' | 'binY' | 'subframe' | 'x' | 'y' | 'width' | 'height' | 'frameFormat'>

// Exposure and camera settings of a camera that has none yet: a 1 s exposure at the driver's defaults, unbinned, on
// the whole sensor.
export const DEFAULT_EXPOSURE_SETTINGS: CameraExposureSettings = { exposureTime: 1, gain: 0, offset: 0, binX: 1, binY: 1, subframe: false, x: 0, y: 0, width: 0, height: 0, frameFormat: '' }

// Role of the frames an operation takes: focus frames (Auto Focus and the focus offset calibration) or solve frames
// (Target Centering, TPPA, the Pointing Model, and iPolar), which may take a faster readout, a higher gain, or a coarser
// binning than the lights.
export type FrameRole = 'focus' | 'solve'

// Camera settings a role takes instead of those of Camera Acquisition; a field absent takes the one of Camera Acquisition.
// The subframe always does.
export type FrameRoleOverride = Partial<Pick<CameraExposureSettings, 'gain' | 'offset' | 'binX' | 'binY' | 'frameFormat'>>

// Overrides of the roles of a camera; a role absent takes Camera Acquisition whole.
export type FrameRoleSettings = Partial<Record<FrameRole, FrameRoleOverride>>

// Camera Acquisition form of one physical camera besides its exposure: the acquisition mode, the frame type, the object
// the frames are of, the campaign they are meant for, whether Frame Metrics measures its light frames, the filter they
// are taken through, the output the next capture starts with, and its dithering. Delay in seconds.
export interface CameraAcquisitionSettings extends Pick<CaptureRequest, 'exposureMode' | 'count' | 'delay' | 'frameType' | 'object' | 'output'> {
	// Whether Frame Metrics measures the LIGHT frames of the next capture, which fills the frame line, the Metrics graph, and
	// the readouts of Tonight; on until unchecked.
	measure: boolean
	// Name of the filter of the setup's Filter Wheel the LIGHT and FLAT frames of the Main Camera are taken through, which
	// the capture changes to before its first frame; absent leaves the wheel where it stands. A name the wheel no longer
	// has keeps the capture from starting.
	filter?: string
	// Id of the campaign whose center and orientation each LIGHT frame of the Main Camera records as its aim; absent, or a
	// campaign since deleted or archived, records none.
	aim?: string
	// Automatic dithering of the fixed and loop LIGHT captures; absent until edited, and then DEFAULT_DITHER_SETTINGS holds.
	// Kept while a single exposure or another frame type is selected, which never dither.
	dither?: CameraDitherSettings
}

// Dithering preferences of the Camera Acquisition form. A Guided dither takes its amount, RA only, and settle from the
// Guiding form of the setup's guide camera, and pulses take their directions and limit from the mount (MountDitherSettings);
// what a running capture uses is the snapshot of its request.
export interface CameraDitherSettings {
	// Whether the next fixed or loop LIGHT capture dithers.
	enabled: boolean
	// Frames taken between two dithers, an integer in [1, DITHER_MAXIMUM_EVERY_FRAMES].
	everyFrames: number
	// Whether the guiding session of the guide camera dithers, or the capture moves the unguided mount itself.
	method: CaptureDither['method']
	// How a Mount dither moves the mount: guide pulses, or a small GoTo.
	movement: MountCaptureDither['movement']
	// Size of each Mount dither on the sky, in arcseconds, in [DITHER_MINIMUM_AMOUNT, DITHER_MAXIMUM_AMOUNT].
	amount: number
	// Whether each Mount dither moves the RA axis only.
	raOnly: boolean
	// Pattern of the successive Mount dithers.
	pattern: MountCaptureDither['pattern']
	// Mechanical settle after each Mount dither, in seconds, in [0, DITHER_MAXIMUM_SETTLE].
	settleTime: number
}

// Largest number of frames between two dithers of the form.
export const DITHER_MAXIMUM_EVERY_FRAMES = 1000

// Smallest Mount dither of the form, in arcseconds.
export const DITHER_MINIMUM_AMOUNT = 0.1

// Largest Mount dither of the form, in arcseconds (2 arcminutes).
export const DITHER_MAXIMUM_AMOUNT = 120

// Longest mechanical settle of the form, in seconds.
export const DITHER_MAXIMUM_SETTLE = 120

// Dithering of a camera that has none yet: off; when enabled, every 3 frames through the guiding session, or for a
// Mount dither by guide pulses of 10″ at random on both axes followed by a 5 s settle.
export const DEFAULT_DITHER_SETTINGS: CameraDitherSettings = { enabled: false, everyFrames: 3, method: 'guided', movement: 'pulse', amount: 10, raOnly: false, pattern: 'random', settleTime: 5 }

// Guide pulse settings of the Mount dithers of one mount: the guide direction that moves the mount toward a positive
// (east) right ascension and a positive (north) declination offset, which no calibration measures, so the nominal
// convention of the mount's commands holds until the operator reverses one, and the longest pulse of one axis in
// milliseconds.
export interface MountDitherSettings {
	// Guide direction moving the mount toward a positive (east) right ascension offset.
	rightAscensionDirection: PulseCaptureDither['rightAscensionDirection']
	// Guide direction moving the mount toward a positive (north) declination offset.
	declinationDirection: PulseCaptureDither['declinationDirection']
	// Longest pulse of one axis, in milliseconds, in [GUIDING_MINIMUM_PULSE, GUIDING_MAXIMUM_PULSE].
	maxPulseDuration: number
}

// Guide pulse settings of a mount that has none yet: the nominal convention of the mount's commands, East for a positive
// right ascension and North for a positive declination, and pulses of at most 5 s.
export const DEFAULT_MOUNT_DITHER_SETTINGS: MountDitherSettings = { rightAscensionDirection: 'EAST', declinationDirection: 'NORTH', maxPulseDuration: 5000 }

// Camera Acquisition form of a camera that has none yet: one light frame, measured by Frame Metrics and previewed without
// a file; once saved, in the server's default directory with the server's default names, as FITS.
export const DEFAULT_ACQUISITION_SETTINGS: CameraAcquisitionSettings = { exposureMode: 'single', count: 10, delay: 0, frameType: 'LIGHT', measure: true, output: { mode: 'preview-only', format: 'FITS' } }

// Plate solving settings of one physical camera, shared by the viewer → Plate Solver on its camera tab and by the operations
// that solve its frames. They hold how to solve, never where: positional hints stay with each image or come from the
// operation. Scale tolerance is a fraction of the scale.
export type CameraPlateSolvingSettings = Pick<PlateSolveRequest, 'strategy' | 'scaleTolerance'>

// Plate solving settings of a camera that has none yet: a search around the header pointing.
export const DEFAULT_CAMERA_PLATE_SOLVING: CameraPlateSolvingSettings = { strategy: 'assisted' }

// Forms of one physical camera; a form not edited yet is absent and its defaults apply.
export interface CameraSettings {
	// Exposure and camera settings shared by the operations of the camera.
	exposure?: CameraExposureSettings
	// Camera settings of the focus and solve frames that differ from those of Camera Acquisition; absent until edited.
	frameRoles?: FrameRoleSettings
	// Camera Acquisition form.
	acquisition?: CameraAcquisitionSettings
	// Plate solving settings shared by the operations of the camera.
	plateSolving?: CameraPlateSolvingSettings
	// Auto Focus form.
	autoFocus?: AutoFocusSettings
	// TPPA form.
	tppa?: TppaSettings
	// iPolar form.
	ipolar?: IPolarSettings
	// Pointing Model Builder form.
	pointingModel?: PointingModelSettings
	// Target Centering form; absent until edited, and then DEFAULT_TARGET_CENTERING_SETTINGS holds.
	targetCentering?: TargetCenteringSettings
	// DARV form.
	darv?: DarvSettings
	// Flat Wizard form.
	flatWizard?: FlatWizardSettings
	// Dark Library Wizard form.
	darkLibraryWizard?: DarkLibraryWizardSettings
	// Cooling form of Equipment Control; absent until edited, and then DEFAULT_CAMERA_COOLING_SETTINGS holds.
	cooling?: CameraCoolingSettings
	// Live Stacking form.
	liveStacking?: LiveStackingSettings
	// Guiding form.
	guiding?: GuidingSettings
	// Display settings applied last to the frames of the camera in its Capture tab, which its tab starts with.
	display?: DisplaySettings
}

// Physical device the forms and preferences of a profile belong to: its equipment, whatever connection, endpoint, or
// role reaches it. Never a role, so a camera keeps its forms whatever role it takes.
export interface CameraIdentity {
	// Id of the equipment (the inventory of the server).
	readonly equipmentId: string
}

// Auto Focus form of one physical camera: the routine the next session starts with. The frames are taken with the
// camera settings of the camera and measured with the star detection request of the profile, which this form never
// holds. Durations are in seconds, positions in focuser steps.
export interface AutoFocusSettings {
	// Exposure of each frame, in seconds; > 0.
	exposureTime: number
	// Curve fitting that places the best focus.
	fittingMode: AutoFocusRequest['fittingMode']
	// Positions sampled on each side of the start, >= 1.
	initialOffsetSteps: number
	// Distance between sampled positions, in steps, >= 1; absent follows the travel of the focuser.
	stepSize?: number
	// Whether the sweep starts inwards instead of outwards.
	reversed: boolean
	// Largest RMSD of a fitted curve over its HFD at the best focus; 0 accepts any fit.
	rmsdThreshold: number
	// Wait after each focuser move before the next exposure, in seconds; >= 0.
	settleDelay: number
	// Longest star detection of one frame, in seconds; > 0.
	measureTimeout: number
	// Whether a stop moves the focuser back to the start position.
	restoreOnStop: boolean
	// Slot of the Equipment Setup's filter wheel to focus through, 0-based, changing to it and back with the focus
	// offsets; absent focuses through the filter in place.
	focusFilter?: number
	// Whether the session first moves the focuser to the best focus of the newest run of the Auto Focus history through
	// the same filter, corrected to the present temperature; absent starts where the focuser stands.
	startAtLastFocus?: boolean
	// Exposure of the frames through a filter of the Equipment Setup's filter wheel, by 0-based slot, used instead of
	// exposureTime when the session focuses through it; absent for a slot without one.
	exposures?: Record<string, AutoFocusFilterExposure>
}

// Exposure of the Auto Focus frames through one slot of a filter wheel, with the name the slot had: a slot the wheel names
// otherwise now takes the exposure of the form again.
export interface AutoFocusFilterExposure {
	// Name of the slot when the exposure was entered.
	readonly name: string
	// Exposure, in seconds; > 0.
	readonly exposure: number
}

// Focus offset of one slot of a filter wheel, in steps of a focuser.
export interface FocusOffsetEntry {
	// Name of the slot when the offset was entered; a slot the wheel names otherwise now has no offset until it is entered
	// again or kept for the new name.
	readonly name: string
	// Offset in focuser steps, signed integer; only differences between slots matter.
	readonly offset: number
}

// Geometry of a dome and of the German equatorial mount inside it, as INDI's DOME_MEASUREMENTS states it, with how closely
// and how often Nebulosa keeps the slit on the telescope. Lengths in metres.
export interface DomeGeometryEntry {
	// Radius of the dome, > 0.
	readonly radius: number
	// Displacement of the intersection of the mount's axes from the centre of the dome, north, east, and up positive.
	readonly northDisplacement: number
	readonly eastDisplacement: number
	readonly upDisplacement: number
	// Offset of the optical axis from the intersection of the axes along the declination axis, towards the west of the
	// pier with the tube on the west side.
	readonly otaOffset: number
	// Largest distance of the dome from where the slit has to be before it moves, in degrees, > 0.
	readonly tolerance: number
	// Seconds between two checks of where the slit has to be while nothing reports a change, > 0.
	readonly interval: number
}

// Geometry of a dome before any was entered: no radius, so slaving waits for one; the mount at the centre, a 2° tolerance,
// and a check every 5 s.
export const DEFAULT_DOME_GEOMETRY: DomeGeometryEntry = { radius: 0, northDisplacement: 0, eastDisplacement: 0, upDisplacement: 0, otaOffset: 0, tolerance: 2, interval: 5 }

// Thermometer whose reading stands for the temperature of the tube: a device of the equipment, by its kind.
export interface TemperatureSourceEntry {
	// Type of the device whose thermometer is read.
	readonly type: TemperatureSourceType
	// Equipment the device resolves to.
	readonly equipmentId: string
}

// How the best focus of a focuser follows the temperature, and how Nebulosa moves it to follow.
export interface TemperatureCompensationEntry {
	// Change of the best focus, steps per °C, signed: negative moves the focuser inwards as it warms; 0 when unknown.
	readonly coefficient: number
	// Thermometer read; absent for the focuser's own probe, else the setup's Weather Station.
	readonly source?: TemperatureSourceEntry
	// Smallest move made, steps, >= 0: a smaller correction waits until it grows.
	readonly minimumMove: number
	// Largest distance the compensation takes the focuser from where Auto Focus or the operator left it, steps, > 0.
	readonly maximumTotal: number
}

// Temperature compensation before any was entered: no coefficient, so compensation waits for one; moves of 10 steps at
// least, and at most 2000 steps in all.
export const DEFAULT_TEMPERATURE_COMPENSATION: TemperatureCompensationEntry = { coefficient: 0, minimumMove: 10, maximumTotal: 2000 }

// Slot of a filter wheel designated as holding an opaque blank, and the name it had then.
export interface DarkFilterEntry {
	// Slot, 0-based.
	readonly slot: number
	// Name the wheel reported for the slot when it was designated; a slot the wheel names otherwise now is stale and unusable
	// until designated again or kept for the new name.
	readonly name: string
}

// Auto Focus form of a camera that has none yet: 1 s frames and a hyperbolic fit over 4 positions on each side.
export const DEFAULT_AUTO_FOCUS_SETTINGS: AutoFocusSettings = {
	exposureTime: 1,
	fittingMode: 'HYPERBOLIC',
	initialOffsetSteps: 4,
	reversed: false,
	rmsdThreshold: 0,
	settleDelay: 0,
	measureTimeout: 60,
	restoreOnStop: true,
}

// TPPA form of one physical camera: how the next three-point polar alignment moves the mount. The frames are taken with
// the camera settings and solved with the plate solving settings of the camera, which this form never holds. Angles are
// in degrees and durations in seconds, as edited.
export interface TppaSettings {
	// Exposure of each frame, in seconds; > 0.
	exposureTime: number
	// Direction of the RA motions between the three poses.
	direction: 'WEST' | 'EAST'
	// Name of the slew-rate preset of the motions, checked again against the presets the mount announces when a
	// session starts; absent before one was chosen.
	slewRate?: string
	// RA rotation aimed at between consecutive poses, in degrees, in [TPPA_MINIMUM_ROTATION, TPPA_MAXIMUM_ROTATION].
	rotation: number
	// Wait after the mount stopped and before each exposure, in seconds; >= 0.
	settleDelay: number
	// Wait before each refinement exposure, in seconds; >= 0.
	refinementDelay: number
	// Whether the tracking the session starts on a mount that was not tracking is stopped when the session ends.
	stopTracking: boolean
}

// iPolar form of one physical camera: how the next camera-based polar alignment calibrates and refines. The frames are
// taken with the camera settings and solved with the plate solving settings of the camera, which this form never holds;
// the site is the active observing site of the profile. Whether the mount is clear to turn is confirmed for each start
// and never kept. Angles are in degrees and arcseconds and durations in seconds, as edited.
export interface IPolarSettings {
	// Exposure of each frame, in seconds; > 0.
	exposureTime: number
	// Whether the operator turns the RA axis by hand (manual) or the mount of the setup turns it (automatic).
	mode: 'manual' | 'automatic'
	// Direction of the automatic RA motion.
	direction: 'WEST' | 'EAST'
	// Name of the slew-rate preset of the automatic motion, checked again against the presets the mount announces when a
	// session starts; absent before one was chosen.
	slewRate?: string
	// RA rotation the automatic motion aims at, in degrees, in [IPOLAR_MINIMUM_ROTATION, IPOLAR_MAXIMUM_ROTATION].
	rotation: number
	// Wait after the rotation and before the second exposure, in seconds; >= 0.
	settleDelay: number
	// Wait before each refinement exposure, in seconds; >= 0.
	refinementDelay: number
	// Total polar error a converging measurement stays within, in arcseconds; > 0. A target, not an accuracy.
	completionThreshold: number
	// Whether the rays and the target pole use the default atmosphere (the apparent pole) instead of the geometric pole.
	refraction: boolean
	// Master dark of the Calibration Library subtracted from the frames before they are solved; absent subtracts none.
	dark?: IPolarDarkSettings
}

// Master dark of the iPolar form: the operator pins one master of the Calibration Library, never chosen automatically,
// since nothing identifies the physical camera a master came from.
export interface IPolarDarkSettings {
	// Whether the frames are solved less the master.
	enabled: boolean
	// Id of the pinned master; absent before one was chosen.
	masterId?: number
	// SHA-256 of the master as it was chosen, so a master that changed since is refused.
	digest?: string
	// What a frame the master does not fit does: solved without it (continue), or end the session (stop).
	onUnavailable: 'continue' | 'stop'
}

// Master dark of an iPolar form that has none yet: off, solving without it when it does not fit.
export const DEFAULT_IPOLAR_DARK_SETTINGS: IPolarDarkSettings = { enabled: false, onUnavailable: 'continue' }

// Smallest RA rotation of the iPolar form, in degrees: the least rotation the toolkit accepts between the poses.
export const IPOLAR_MINIMUM_ROTATION = 10

// Largest RA rotation of the iPolar form, in degrees: the most rotation the toolkit accepts between the poses.
export const IPOLAR_MAXIMUM_ROTATION = 60

// iPolar form of a camera that has none yet: 2 s frames, a manual rotation (30° aimed at when automatic), and a
// 30″ target.
export const DEFAULT_IPOLAR_SETTINGS: IPolarSettings = {
	exposureTime: 2,
	mode: 'manual',
	direction: 'WEST',
	rotation: 30,
	settleDelay: 2,
	refinementDelay: 1,
	completionThreshold: 30,
	refraction: true,
}

// Smallest RA rotation of the TPPA form, in degrees: the least rotation the server accepts between two poses.
export const TPPA_MINIMUM_ROTATION = 6

// Largest RA rotation of the TPPA form, in degrees: two steps stay within the 30° of total motion the server allows.
export const TPPA_MAXIMUM_ROTATION = 15

// TPPA form of a camera that has none yet: 1 s frames and westward motions of 8°.
export const DEFAULT_TPPA_SETTINGS: TppaSettings = {
	exposureTime: 1,
	direction: 'WEST',
	rotation: 8,
	settleDelay: 2,
	refinementDelay: 1,
	stopTracking: true,
}

// Pointing Model Builder form of one physical camera: the sky the next mount pointing session samples. The frames are taken
// with the camera settings and solved with the plate solving settings of the camera, which this form never holds. Angles
// are in degrees and durations in seconds, as edited.
export interface PointingModelSettings {
	// Exposure of each frame, in seconds; > 0.
	exposureTime: number
	// Pattern of the waypoints.
	pattern: 'goldenSpiral' | 'altAzGrid'
	// Number of waypoints asked for, in [POINTING_MODEL_MINIMUM_POINTS, POINTING_MODEL_MAXIMUM_POINTS].
	count: number
	// Lowest altitude of a waypoint, in degrees.
	minimumAltitude: number
	// Hour angle half width left free around the meridian, in degrees; >= 0.
	meridianAvoidance: number
	// Wait after the mount stopped and before each exposure, in seconds; >= 0.
	settleDelay: number
	// Whether the tracking the session starts on a mount that was not tracking is stopped when the session ends.
	stopTracking: boolean
}

// Fewest waypoints of the Pointing Model Builder form.
export const POINTING_MODEL_MINIMUM_POINTS = 6

// Most waypoints of the Pointing Model Builder form.
export const POINTING_MODEL_MAXIMUM_POINTS = 120

// Starting points of the number of waypoints, not scientific guarantees.
export const POINTING_MODEL_PRESETS = [
	{ label: 'Quick', count: 20 },
	{ label: 'Standard', count: 30 },
	{ label: 'Advanced', count: 60 },
] as const

// Pointing Model Builder form of a camera that has none yet: 30 waypoints on a golden spiral above 25°.
export const DEFAULT_POINTING_MODEL_SETTINGS: PointingModelSettings = { exposureTime: 5, pattern: 'goldenSpiral', count: 30, minimumAltitude: 25, meridianAvoidance: 5, settleDelay: 2, stopTracking: true }

// Target Centering form of one physical camera. The frames take the camera settings of the camera, which this form never
// holds, and its solver settings; the target being edited is kept for the tab only (view.ts).
export interface TargetCenteringSettings {
	// Exposure of each frame, in seconds; > 0.
	exposureTime: number
	// Accepted distance between the solved center and the target, in arcseconds.
	tolerance: number
	// Corrections allowed.
	maximumCorrections: number
	// Exposures repeated at one position after a frame without a solution.
	noSolutionRetries: number
	// Frames allowed, failed solves included.
	maximumFrames: number
	// Wait after each motion and before the next exposure, in seconds.
	settleDelay: number
	// Largest correction a session makes by itself, in degrees.
	maximumCorrection: number
	// Whether a frame an assisted solve left without a solution is searched again over the whole sky.
	blindRetry: boolean
	// Whether guiding that is correcting the mount is stopped for the session and restored after, recalibrating; otherwise it
	// refuses the start.
	coordinateGuiding: boolean
	// Accepted difference between the measured and the requested position angle of the image top, in degrees.
	orientationTolerance: number
	// Whether a position angle and the one 180° from it frame the same field, so the rotator turns at most a quarter turn
	// and a meridian flip keeps the orientation.
	halfTurn: boolean
	// Slot of the Filter Wheel of the Equipment Setup the frames are taken through, 0-based, never the dark filter; absent
	// solves through the filter in place.
	solveFilter?: number
}

// Bounds of the Target Centering form, [minimum, maximum], in the units of each field.
export const TARGET_CENTERING_LIMITS = { tolerance: [1, 3600], maximumCorrections: [1, 10], noSolutionRetries: [0, 5], maximumFrames: [1, 30], settleDelay: [0, 120], maximumCorrection: [0.1, 10], orientationTolerance: [0.05, 10] } as const

// Target Centering form of a camera that has none yet; the values are provisional starting points.
export const DEFAULT_TARGET_CENTERING_SETTINGS: TargetCenteringSettings = { exposureTime: 3, tolerance: 30, maximumCorrections: 4, noSolutionRetries: 1, maximumFrames: 10, settleDelay: 2, maximumCorrection: 1, blindRetry: false, coordinateGuiding: true, orientationTolerance: 0.5, halfTurn: true }

// Answer of whether a guide camera turns with the rotator of the Equipment Setup (an off-axis guider behind it), for the
// rotator assigned when it was given.
export interface GuideCameraRotation {
	// Equipment id of the ROTATOR then.
	readonly rotator: string
	// Whether the guide camera turns with the rotator.
	readonly rotates: boolean
}

// Most artificial satellites a profile keeps as favorites.
export const SATELLITE_FAVORITES_MAXIMUM = 500

// Most objects of the Sky, other than artificial satellites, a profile keeps as favorites.
export const SKY_FAVORITES_MAXIMUM = 500

// Object of the Sky marked as a favorite, as the search lists it, kept so the favorites are listed without asking the
// server. Artificial satellites are favorites by their NORAD id (satelliteFavorites); the mount marker and the Sky point never
// are.
export interface SkyFavorite {
	// Identity of the object.
	readonly ref: Exclude<SkyObjectRef, { readonly kind: 'satellite' }>
	// Display name when it was marked.
	readonly name: string
	// Other designations, most relevant first.
	readonly designations: readonly string[]
	// Group of the object.
	readonly category: SkyObjectCategory
	// Object type, such as "Galaxy" or "Planet".
	readonly typeName: string
	// Visual magnitude of a star or deep-sky object; absent when unknown and for moving objects, whose magnitude changes.
	readonly magnitude?: number
	// IAU abbreviation of the constellation of a fixed object; absent for moving objects.
	readonly constellation?: string
}

// DARV form of one physical camera: how the next drift alignment measurement moves the mount. The frame is taken
// with the camera settings of the camera, which this form never holds, and with an exposure derived from the leg
// duration, which never replaces the exposure of Camera Acquisition. Durations are in seconds, as edited.
export interface DarvSettings {
	// Knob being adjusted, which tells the operator where to point: azimuth near the meridian, altitude near the
	// eastern or western horizon.
	axis: 'azimuth' | 'altitude'
	// Direction of the outbound RA motion; the return goes the other way.
	direction: 'WEST' | 'EAST'
	// Name of the slew-rate preset of the motions, checked again against the presets the mount announces when a
	// measurement starts; absent before one was chosen.
	slewRate?: string
	// Duration of each RA motion, in seconds, in [DARV_MINIMUM_LEG_DURATION, DARV_MAXIMUM_LEG_DURATION].
	legDuration: number
	// Whether the finish stops the tracking a measurement started on a mount that was not tracking.
	stopTracking: boolean
}

// Shortest RA motion of the DARV form, in seconds; shorter trails are too short to tell the legs apart.
export const DARV_MINIMUM_LEG_DURATION = 5

// Longest RA motion of the DARV form, in seconds (10 minutes), beyond which the exposure saturates the sky.
export const DARV_MAXIMUM_LEG_DURATION = 600

// Live Stacking form of one physical camera: the integration recipe and the masters chosen per filter of the next
// session it starts. The recipe is locked into the stacks of a session; a change of masters during a session starts
// other stacks for the frames that follow.
export interface LiveStackingSettings {
	readonly recipe: LiveStackingRecipe
	readonly calibration: LiveStackingCalibration
}

// Live Stacking form of a camera that has none yet: the permissive recipe of the server, no masters, and the frames
// of every filter integrated uncalibrated.
export const DEFAULT_LIVE_STACKING_SETTINGS: LiveStackingSettings = {
	recipe: { method: 'average', weighting: 'quality', normalization: 'background-scale', interpolation: 'bilinear', minStars: 6, minOverlap: 0.25 },
	calibration: { filters: {}, otherwise: 'uncalibrated' },
}

// DARV form of a camera that has none yet: the classic one-minute legs, eastward first, adjusting the azimuth.
export const DEFAULT_DARV_SETTINGS: DarvSettings = { axis: 'azimuth', direction: 'EAST', legDuration: 60, stopTracking: true }

// Flat Wizard form of one physical camera: the filter groups to acquire and the limits of the next session. The camera
// settings come from Camera Acquisition (without its exposure time); the wheel and panel are those of the setup.
export interface FlatWizardSettings {
	// Filter groups, in acquisition order; at least one. Exposures in seconds, targets in observed DN, brightness in
	// the panel's own units.
	filters: readonly FlatWizardFilter[]
	// Wait after the panel light or brightness changed, in seconds, in [0, 600].
	settleTime: number
	// Absolute server directory the frames are saved into; absent uses the server's default captures directory.
	directory?: string
	// Effective upper clipping code of the camera, in DN; absent leaves saturation evidence unknown.
	effectiveClip?: number
	// Trial frames allowed per filter, in [1, FLAT_WIZARD_MAXIMUM_TRIALS].
	maximumTrials: number
	// Rejected or inconclusive final frames allowed per filter, in [0, FLAT_WIZARD_MAXIMUM_REJECTIONS].
	maximumRejections: number
	// Whether the Calibration Library builds a master flat of each completed filter after the acquisition; absent is off.
	generateMasters?: boolean
	// Whether a filter starts its search at the value trained for its configuration; absent uses it.
	useTrained?: boolean
}

// Most filter groups a Flat Wizard form keeps.
export const FLAT_WIZARD_MAXIMUM_FILTERS = 16

// Most accepted frames requested per filter group.
export const FLAT_WIZARD_MAXIMUM_COUNT = 500

// Most trial frames allowed per filter group.
export const FLAT_WIZARD_MAXIMUM_TRIALS = 20

// Most rejected or inconclusive frames allowed per filter group.
export const FLAT_WIZARD_MAXIMUM_REJECTIONS = 100

// Longest exposure of a Flat Wizard form, in seconds (10 minutes).
export const FLAT_WIZARD_MAXIMUM_EXPOSURE = 600

// Filter group a new row of the Flat Wizard form starts with: the first slot, 20 frames searched from 1 s within [0.01 s, 30 s], aimed
// at 20000–35000 DN, about a third to a half of a 16-bit range; edit the target for cameras of another depth.
export const DEFAULT_FLAT_WIZARD_FILTER: FlatWizardFilter = { slot: 0, count: 20, initialExposure: 1, minimumExposure: 0.01, maximumExposure: 30, targetRange: [20000, 35000] }

// Effective clipping level the Flat Wizard form proposes once the operator declares one, in DN: under the 65520 and
// 65532 DN at which left-aligned 12-bit and 14-bit cameras top out in a 16-bit file, which a limit of 65535 would miss.
export const DEFAULT_FLAT_WIZARD_EFFECTIVE_CLIP = 65000

// Flat Wizard form of a camera that has none yet: one luminance group, a 2 s settle, and the default limits.
export const DEFAULT_FLAT_WIZARD_SETTINGS: FlatWizardSettings = { filters: [DEFAULT_FLAT_WIZARD_FILTER], settleTime: 2, maximumTrials: 8, maximumRejections: 5 }

// Dark Library Wizard form of one physical camera: the groups of the next plan and how it protects the sensor. The gain,
// offset, binning, subframe, and readout mode come from Camera Acquisition; the wheel, panel, and cover are those of the
// setup, and the dark slot is the dark filter of the Equipment Setup. A plan keeps its own copy of all this, so editing the form never changes a plan, and no progress of a plan is
// kept here.
export interface DarkLibraryWizardSettings {
	// Groups of frames, in acquisition order; exposures in seconds, temperatures in degrees Celsius.
	groups: readonly DarkGroup[]
	// Whether the wheel moves to the dark filter of the Equipment Setup; absent uses it whenever the setup designates one.
	useDarkFilter?: boolean
	// Whether the dust cover closes.
	closeCover: boolean
	// Whether the flat panel light is switched off. With none of the dark filter, the cover, and the panel, the operator
	// blocks the light with an opaque cap.
	panelOff: boolean
	// Whether a suspicion of light on the first frame of a group stops for a decision.
	verifyFirstFrame: boolean
	// Largest distance from a target temperature, in degrees Celsius; positive.
	tolerance: number
	// Time the sensor must stay inside the tolerance, in seconds.
	hold: number
	// Longest wait for a stable temperature once the target was commanded, in seconds.
	timeout: number
	// Rate the setpoint moves toward a group's target, in degrees Celsius per minute, positive; absent commands the target
	// at once.
	rate?: number
	// Absolute server directory the frames are saved under; absent uses the server's default captures directory.
	directory?: string
	// Rejected frames allowed per group, in [0, DARK_LIBRARY_WIZARD_MAXIMUM_REJECTIONS].
	maximumRejections: number
	// Whether the frames are dark-flats for the flats of the same exposure; absent takes ordinary darks.
	purpose?: 'darkFlat'
	// Whether the Calibration Library builds the masters of complete groups after the acquisition; absent is off.
	generateMasters?: boolean
}

// Most groups of a plan. A matrix grows fast, and each group is a directory and a thermal stage of a run.
export const DARK_LIBRARY_WIZARD_MAXIMUM_GROUPS = 64

// Most accepted frames requested per group.
export const DARK_LIBRARY_WIZARD_MAXIMUM_COUNT = 500

// Most accepted frames of a plan, which keeps a mistyped matrix from filling a disk.
export const DARK_LIBRARY_WIZARD_MAXIMUM_FRAMES = 20000

// Most rejected frames allowed per group.
export const DARK_LIBRARY_WIZARD_MAXIMUM_REJECTIONS = 100

// Group a new row of the Dark Library Wizard form starts with.
export const DEFAULT_DARK_LIBRARY_WIZARD_GROUP: DarkGroup = { exposure: 60, count: 30 }

// Dark Library Wizard form of a camera that has none yet: common exposures of 30 frames, protected by the dark filter
// of the Equipment Setup when it designates one, else by a manual cap (no device selected), since no device may be
// assigned. Tolerance, hold, and timeout are provisional defaults of ±0.5 °C, 2 min, and 30 min.
export const DEFAULT_DARK_LIBRARY_WIZARD_SETTINGS: DarkLibraryWizardSettings = {
	groups: [60, 120, 180, 300].map((exposure) => ({ exposure, count: DEFAULT_DARK_LIBRARY_WIZARD_GROUP.count })),
	closeCover: false,
	panelOff: false,
	verifyFirstFrame: true,
	tolerance: 0.5,
	hold: 120,
	timeout: 1800,
	maximumRejections: 5,
}

// Cooling form of one physical camera in Equipment Control: what a cooling and a warm-up are started with. A running one
// keeps the values it was started with. Temperatures are degrees Celsius, rates degrees Celsius per minute, durations seconds.
export interface CameraCoolingSettings {
	// Target sensor temperature of the setpoint and of a cooling.
	target: number
	// Rate the setpoint moves when cooling or warming, positive; absent commands the target at once.
	rate?: number
	// Largest distance of a reading from the target counted as reached; positive.
	tolerance: number
	// Time the readings must stay inside the tolerance before a cooling ends.
	hold: number
	// Longest wait for the sensor once the target was commanded, for a cooling and a warm-up.
	timeout: number
	// Setpoint a warm-up reaches before the cooler is switched off, near the ambient temperature.
	warmTarget: number
}

// Rate a ramp starts with when it is first enabled, in degrees Celsius per minute.
export const DEFAULT_COOLING_RATE = 1

// Cooling form of a camera that has none yet: a ramp of 1 °C/min to −10 °C, stable within ±0.5 °C for a minute, waited for
// at most 15 minutes (the default wait of ACP's #CHILL), and a warm-up to 15 °C. Provisional defaults.
export const DEFAULT_CAMERA_COOLING_SETTINGS: CameraCoolingSettings = {
	target: -10,
	rate: DEFAULT_COOLING_RATE,
	tolerance: 0.5,
	hold: 60,
	timeout: 900,
	warmTarget: 15,
}

// Settle a guiding command waits for: the guide error must stay within a distance for a time, before a timeout.
export interface GuidingSettleSettings {
	// Accepted guide error, in guide-camera pixels; > 0.
	pixels: number
	// Time the error must stay within pixels, in seconds; >= 0.
	time: number
	// Longest settle, in seconds; > 0.
	timeout: number
}

// Guiding form of one physical guide camera: the guide exposures, the controller, and the settle and dither of the
// commands of the next session. The frames take the camera settings of the camera (without its exposure time), which
// this form never holds; the guide output is the GUIDE_OUTPUT of the setup, and the optics the guideTelescope of the
// profile. Controller settings are fixed when a
// session starts; only the exposure changes on a running one.
export interface GuidingSettings {
	// Guide exposure, in seconds, in [GUIDING_MINIMUM_EXPOSURE, GUIDING_MAXIMUM_EXPOSURE].
	exposureTime: number
	// Whether this camera, as the GUIDE_CAMERA of the Equipment Setup, turns with its ROTATOR, as answered once in the
	// Equipment Setup; an answer given for another rotator is no answer. Absent until answered.
	rotation?: GuideCameraRotation
	// Whether the tracker measures one star or many.
	trackingMode: GuidingStartRequest['trackingMode']
	// Side of the square the guide star is searched in around the lock, in guide-camera pixels, in
	// [GUIDING_MINIMUM_SEARCH_REGION, GUIDING_MAXIMUM_SEARCH_REGION].
	searchRegion: number
	// Whether the lock position stays exactly where it is when the guider re-initializes, instead of following the star.
	stickyLockPosition: boolean
	// Whether Start Guiding without a calibration restores the best saved calibration of the same equipment and geometry,
	// transformed for the declination and side of the pier the mount reports, instead of calibrating.
	autoRestoreCalibration: boolean
	// Whether every Start Guiding calibrates again, ignoring the calibration in use and the saved ones.
	recalibrateOnEveryStart: boolean
	// Whether a calibration reused at another declination has its RA response scaled by the cosine of the declination;
	// off for a mount whose RA guide rate already follows the declination.
	declinationCompensation: boolean
	// Whether a calibration solves DEC perpendicular to the measured RA axis instead of the measured DEC axis.
	assumeDecOrthogonalToRa: boolean
	// Whether guiding stops when the mount slews, parks or homes while guiding, which only something outside the
	// application can command then.
	stopGuidingOnSlew: boolean
	// Whether the best matching master dark of the Calibration Library is subtracted from the guide frames before their
	// stars are detected.
	useCalibrationLibraryDark: boolean
	// Duration of each calibration pulse, in milliseconds, in [GUIDING_MINIMUM_PULSE, GUIDING_MAXIMUM_PULSE].
	calibrationPulse: number
	// Proportional gain of the RA corrections, in [0, 1].
	aggressivenessRA: number
	// Proportional gain of the DEC corrections, in [0, 1].
	aggressivenessDEC: number
	// Longest RA correction, in milliseconds, in [GUIDING_MINIMUM_PULSE, GUIDING_MAXIMUM_PULSE].
	maximumPulseRA: number
	// Longest DEC correction, in milliseconds, in [GUIDING_MINIMUM_PULSE, GUIDING_MAXIMUM_PULSE].
	maximumPulseDEC: number
	// Adaptive compensation of the DEC backlash on reversals: whether it is on, the estimate it starts from and its
	// largest value, in milliseconds (0 <= initial <= maximum), and the fraction of the residual error it learns by, in [0, 1].
	decBacklash: GuidingDecBacklashSettings
	// Settle of Start Guiding, Resume, and Dither.
	settle: GuidingSettleSettings
	// Size of each dither, in guide-camera pixels; > 0.
	ditherPixels: number
	// Whether a dither moves the RA axis only.
	ditherRaOnly: boolean
	// Pattern of the successive dithers.
	ditherMode: GuidingDitherMode
	// PHD2's fast recenter: whether the RA return of a calibration starts with long pulses instead of calibration steps,
	// and the frames after a dither move the star straight to the new lock instead of leaving it to the corrections.
	fastRecenter: boolean
	// Whether flipping the calibration for a meridian flip also reverses the DEC output, for mounts that do not reverse
	// it themselves.
	reverseDecOutputAfterMeridianFlip: boolean
	// Thresholds the watchdog warns at, sent with Start Guiding; absent in a form saved before it had them, which then
	// takes DEFAULT_GUIDING_WATCHDOG.
	watchdog?: GuidingWatchdogSettings
}

// Thresholds of the guiding watchdog of the guiding form, each criterion warned about only while enabled.
export interface GuidingWatchdogSettings {
	// No guide frame, measured or lost, for seconds (> 0).
	readonly noData: { readonly enabled: boolean; readonly seconds: number }
	// The guide error above arcseconds (> 0) on every guide step for seconds (> 0).
	readonly error: { readonly enabled: boolean; readonly arcseconds: number; readonly seconds: number }
	// The RMS total above arcseconds (> 0).
	readonly rms: { readonly enabled: boolean; readonly arcseconds: number }
	// The guide star mass below percent (1 to 99) of its mass when guiding settled.
	readonly starMass: { readonly enabled: boolean; readonly percent: number }
	// At least percent (1 to 100) of the latest frames (≥ 2) lost.
	readonly lostFrames: { readonly enabled: boolean; readonly percent: number; readonly frames: number }
}

// Watchdog of a guiding form that has none yet: every criterion on, with values that a clear night of ordinary seeing
// never reaches: no frame for 60 s, an error above 5″ for 60 s, an RMS above 3″, a star at 30 % of its mass, and half of
// the last 20 frames lost.
export const DEFAULT_GUIDING_WATCHDOG: GuidingWatchdogSettings = {
	noData: { enabled: true, seconds: 60 },
	error: { enabled: true, arcseconds: 5, seconds: 60 },
	rms: { enabled: true, arcseconds: 3 },
	starMass: { enabled: true, percent: 30 },
	lostFrames: { enabled: true, percent: 50, frames: 20 },
}

// How the guiding graph under the camera tabs is shown.
export interface GuidingGraphView {
	// The errors of the latest guide steps along time (history), or around the lock (target).
	readonly mode: 'history' | 'target'
	// Latest guide steps the target shows, one of GUIDING_TARGET_POINTS.
	readonly points: number
}

// Numbers of latest guide steps the target of the guiding graph can show.
export const GUIDING_TARGET_POINTS = [25, 50, 100, 250, 500] as const

// Guiding graph of a profile that never changed it: the history, and 100 steps on the target.
export const DEFAULT_GUIDING_GRAPH_VIEW: GuidingGraphView = { mode: 'history', points: 100 }

// Adaptive DEC backlash compensation of the guiding form.
export interface GuidingDecBacklashSettings {
	// Whether the compensation is on.
	readonly enabled: boolean
	// Estimate it starts from, in milliseconds; within [0, maximumMs].
	readonly initialMs: number
	// Largest compensation of one pulse, in milliseconds; >= 0.
	readonly maximumMs: number
	// Fraction of the residual error of a reversal it learns by, within [0, 1].
	readonly adaptationRate: number
}

// Pattern of the successive dithers: random offsets, an outward spiral (both as PHD2), a golden-angle spiral, or a grid.
export type GuidingDitherMode = NonNullable<GuidingClientSettings['ditherMode']>

// Smallest side of the star search square, in guide-camera pixels, as the toolkit clamps it.
export const GUIDING_MINIMUM_SEARCH_REGION = 16

// Largest side of the star search square, in guide-camera pixels, as the toolkit clamps it.
export const GUIDING_MAXIMUM_SEARCH_REGION = 128

// Shortest guide exposure of the guiding form, in seconds (10 ms).
export const GUIDING_MINIMUM_EXPOSURE = 0.01

// Longest guide exposure of the guiding form, in seconds (1 minute).
export const GUIDING_MAXIMUM_EXPOSURE = 60

// Shortest calibration pulse or correction ceiling of the guiding form, in milliseconds.
export const GUIDING_MINIMUM_PULSE = 1

// Longest calibration pulse or correction ceiling of the guiding form, in milliseconds (10 s).
export const GUIDING_MAXIMUM_PULSE = 10000

// Guiding form of a camera that has none yet: 2 s exposures on one star, the toolkit's controller defaults (gains 0.7
// and 0.65, ceilings 2000 and 2500 ms, no DEC backlash compensation, 650 ms calibration pulses), restoring a matching saved calibration with declination
// compensation and calibrating only without one, DEC solved as measured, stopping when the mount slews, subtracting a matching master dark, settling within 1.5 px
// for 10 s in at most 60 s, and dithering by 5 px on both axes at random with a fast recenter; the toolkit's 64 px
// search square, a lock that follows the star, and a meridian flip that keeps the DEC output.
export const DEFAULT_GUIDING_SETTINGS: GuidingSettings = {
	exposureTime: 2,
	trackingMode: 'singleStar',
	searchRegion: 64,
	stickyLockPosition: false,
	autoRestoreCalibration: true,
	recalibrateOnEveryStart: false,
	declinationCompensation: true,
	assumeDecOrthogonalToRa: false,
	stopGuidingOnSlew: true,
	useCalibrationLibraryDark: true,
	calibrationPulse: 650,
	aggressivenessRA: 0.7,
	aggressivenessDEC: 0.65,
	maximumPulseRA: 2000,
	maximumPulseDEC: 2500,
	decBacklash: { enabled: false, initialMs: 0, maximumMs: 1000, adaptationRate: 0.3 },
	settle: { pixels: 1.5, time: 10, timeout: 60 },
	ditherPixels: 5,
	ditherRaOnly: false,
	ditherMode: 'random',
	fastRecenter: true,
	reverseDecOutputAfterMeridianFlip: false,
}

// A complete working environment: the selected connection, the equipment assigned on each connection,
// and preferences.
export interface Profile {
	// Unique id, kept across renames.
	readonly id: string
	// Display name, trimmed and non-empty.
	name: string
	// Ids of the saved connections the profile uses, the endpoints the devices of its rig live on, in its order, without
	// repetition; empty when none.
	connectionIds: string[]
	// Id of the observing site (location/site.ts) the profile observes from; absent when none is selected, and then
	// nothing assumes a place. Selecting one never commands a device.
	activeSiteId?: string
	// Equipment setup of the profile, one for its rig: the device of each role is searched on the open connections of
	// connectionIds.
	equipment: EquipmentSetup
	// Preferences of the profile.
	settings: ProfileSettings
}

// Returns the default preferences of a new profile.
export function defaultSettings(): ProfileSettings {
	return { panels: {}, cameras: {}, sky: {} }
}
