import type { AnnotationBodies, DisplaySettings, MeridianFlipExecutorPolicy, MeridianFlipSettings, MountRemoteProtocol, StarDetectionRequest, StreakDetectorSettings } from 'api'
import { nanoid } from 'nanoid'
import { proxy, snapshot } from 'valtio'
import { conflictingRole, type EquipmentRole, type EquipmentSetup } from '../equipment/roles'
import type { TelescopeOptics } from '../framing/geometry'
import type { AnnotationLayers } from '../images/images'
import { type AstrometryGridSettings, DEFAULT_IMAGE_ASTROMETRY, type ImageAstrometrySettings } from '../platesolving/preferences'
import type { WorkspaceId } from '../shell/route'
import { MAP_STAR_MAGNITUDE_LIMIT, MIN_MAGNITUDE_LIMIT, type SkyLayerId } from '../sky/display'
import { refKey } from '../sky/objects'
import { DEFAULT_STAR_PROFILE_SETTINGS, type StarProfileSettings } from '../stars/starprofile.settings'
import { DEFAULT_STAR_REQUEST } from '../stars/stars'
import { DEFAULT_STREAK_SETTINGS } from '../streaks/streaks'
import {
	type AstronomicalClockPreferences,
	type AutoFocusSettings,
	type CameraAcquisitionSettings,
	type CameraExposureSettings,
	type CameraIdentity,
	type CameraSettings,
	DEFAULT_ACQUISITION_SETTINGS,
	type AnnotationPreferences,
	DEFAULT_ANNOTATION_PREFERENCES,
	DEFAULT_ASTRONOMICAL_CLOCK_PREFERENCES,
	DEFAULT_STATUS_CHIPS,
	STATUS_CHIP_FIELDS,
	type StatusChipField,
	type StatusChipPreferences,
	type StatusChipRole,
	DEFAULT_AUTO_FOCUS_SETTINGS,
	DEFAULT_EXPOSURE_SETTINGS,
	defaultSettings,
	type Profile,
	type ProfileSettings,
	type AstroWeatherPreferences,
	type CloseApproachPreferences,
	type DateTimePreferences,
	DEFAULT_ASTRO_WEATHER_PREFERENCES,
	DEFAULT_DATE_TIME_PREFERENCES,
	DEFAULT_CLOSE_APPROACH_PREFERENCES,
	DEFAULT_MINOR_BODY_FINDER_PREFERENCES,
	type MinorBodyFinderPreferences,
	type SkyFramingSettings,
	DEFAULT_TPPA_SETTINGS,
	DEFAULT_IPOLAR_SETTINGS,
	type IPolarSettings,
	DEFAULT_POINTING_MODEL_SETTINGS,
	type PointingModelSettings,
	DEFAULT_CAMERA_PLATE_SOLVING,
	type CameraPlateSolvingSettings,
	type TppaSettings,
	DEFAULT_DARV_SETTINGS,
	DEFAULT_LIVE_STACKING_SETTINGS,
	type LiveStackingSettings,
	type DarvSettings,
	DEFAULT_FLAT_WIZARD_SETTINGS,
	type DarkLibraryWizardSettings,
	DEFAULT_DARK_LIBRARY_WIZARD_SETTINGS,
	type CameraCoolingSettings,
	DEFAULT_CAMERA_COOLING_SETTINGS,
	type FlatWizardSettings,
	DEFAULT_GUIDING_GRAPH_VIEW,
	DEFAULT_GUIDING_SETTINGS,
	type GuidingGraphView,
	type GuidingSettings,
	DEFAULT_MERIDIAN_FLIP_SETTINGS,
	DEFAULT_MERIDIAN_FLIP_EXECUTOR_POLICY,
	DEFAULT_SAFETY_PREFERENCE,
	type SafetyPreference,
	DEFAULT_DITHER_SETTINGS,
	type CameraDitherSettings,
	DEFAULT_MOUNT_DITHER_SETTINGS,
	type MountDitherSettings,
	DEFAULT_MOUNT_REMOTE_BINDINGS,
	type MountRemoteBinding,
	DEFAULT_TARGET_CENTERING_SETTINGS,
	SATELLITE_FAVORITES_MAXIMUM,
	SKY_FAVORITES_MAXIMUM,
	type SkyFavorite,
	type TargetCenteringSettings,
	type FrameRole,
	type FrameRoleOverride,
} from './schema'

// Profiles of the workspace and the profile active in this tab, and the actions that change them. Profiles belong to the
// server (sync.ts), which shares them with every tab and browser; the actions here change the tab at once, and the
// synchronization writes what changed. Fields of ProfileSettings that are view state (schema.ts) are never written to the server; view.ts keeps them in the browser. The
// active profile is the tab's own, in memory: a tab opens on the first profile.

// Profile store of the tab.
export interface ProfileState {
	// Profiles in display order; never empty once the workspace was loaded.
	profiles: Profile[]
	// Id of the profile active in this tab.
	activeId: string
	// Whether the profile management modal is shown.
	open: boolean
}

// Profile store of the tab, empty until the workspace is loaded.
export const profileState = proxy<ProfileState>({ profiles: [], activeId: '', open: false })

// Returns a new profile with default preferences, no connection, and an empty setup, under a new id.
export function newProfile(name: string, id: string = nanoid()): Profile {
	return { id, name, equipment: {}, settings: defaultSettings() }
}

// Returns the profile active in the tab, of the state or of a snapshot of it. The state must be loaded.
export function activeProfile<P extends Pick<Profile, 'id'>>(state: { readonly profiles: readonly P[]; readonly activeId: string }): P {
	return state.profiles.find((p) => p.id === state.activeId) ?? state.profiles[0]
}

// Returns the equipment setup of the profile's selected connection, of a profile or a snapshot of it;
// empty when none is selected.
export function activeSetup(profile: { readonly connectionId?: string; readonly equipment: { readonly [connectionId: string]: Readonly<EquipmentSetup> } }): Readonly<EquipmentSetup> {
	return (profile.connectionId && profile.equipment[profile.connectionId]) || {}
}

// Makes a profile active in the tab. Ignored for an unknown id.
export function selectProfile(state: ProfileState, id: string) {
	if (state.profiles.some((p) => p.id === id)) state.activeId = id
}

// Longest profile name, in characters, that a name typed by the operator may have; it keeps the name readable in the
// top bar, the profile menu, and the Profiles modal. Copies made by duplicateProfile may exceed it by their suffix.
export const PROFILE_NAME_MAX_LENGTH = 40

// Returns why a name cannot be given to a profile, or undefined when it can: blank, longer than PROFILE_NAME_MAX_LENGTH
// once trimmed, or already the name of another profile, compared without case. id is the profile being renamed, whose
// own name does not count as taken; undefined for a new profile.
export function profileNameBlocker(state: { readonly profiles: readonly Readonly<Pick<Profile, 'id' | 'name'>>[] }, name: string, id?: string): string | undefined {
	const trimmed = name.trim()
	if (!trimmed) return 'Enter a name'
	if (trimmed.length > PROFILE_NAME_MAX_LENGTH) return `Use at most ${PROFILE_NAME_MAX_LENGTH} characters`
	const taken = state.profiles.find((p) => p.id !== id && p.name.toLocaleLowerCase() === trimmed.toLocaleLowerCase())
	return taken ? `A profile named “${taken.name}” already exists` : undefined
}

// Adds a profile with default preferences and returns it, without making it active. Returns undefined for a name that
// profileNameBlocker refuses.
export function createProfile(state: ProfileState, name: string): Profile | undefined {
	if (profileNameBlocker(state, name)) return undefined
	const profile = newProfile(name.trim())
	state.profiles.push(profile)
	return profile
}

// Renames a profile, keeping its id. Returns false for an unknown id or a name that profileNameBlocker refuses.
export function renameProfile(state: ProfileState, id: string, name: string): boolean {
	const profile = state.profiles.find((p) => p.id === id)
	if (!profile || profileNameBlocker(state, name, id)) return false
	profile.name = name.trim()
	return true
}

// Returns the name of a copy of the named profile that no profile has yet: "Name (copy)", then "Name (copy 2)", and so on.
function copyName(state: ProfileState, name: string): string {
	const taken = new Set(state.profiles.map((p) => p.name.toLocaleLowerCase()))

	for (let n = 1; ; n++) {
		const candidate = n === 1 ? `${name} (copy)` : `${name} (copy ${n})`
		if (!taken.has(candidate.toLocaleLowerCase())) return candidate
	}
}

// Adds a copy of a profile, with a new id and a name no profile has, right after it: same connection, equipment, and
// preferences. Returns the copy, or undefined for an unknown id.
export function duplicateProfile(state: ProfileState, id: string): Profile | undefined {
	const index = state.profiles.findIndex((p) => p.id === id)
	if (index < 0) return undefined

	const source = structuredClone(snapshot(state).profiles[index]) as Profile
	const copy: Profile = { ...source, id: nanoid(), name: copyName(state, source.name) }
	state.profiles.splice(index + 1, 0, copy)
	return copy
}

// Deletes a profile, never the last one. When it is active, the first remaining profile becomes active.
// Connections and devices are not touched. Returns false when nothing was deleted.
export function deleteProfile(state: ProfileState, id: string): boolean {
	if (state.profiles.length <= 1 || !state.profiles.some((p) => p.id === id)) return false
	state.profiles = state.profiles.filter((p) => p.id !== id)
	if (state.activeId === id) state.activeId = state.profiles[0].id
	return true
}

// Selects the saved connection the active profile works with; undefined clears it. The setup the
// profile used on that connection becomes active again.
export function selectConnection(state: ProfileState, connectionId: string | undefined) {
	const profile = activeProfile(state)
	if (profile.connectionId === connectionId) return
	if (connectionId) profile.connectionId = connectionId
	else delete profile.connectionId
}

// Result of an assignment: ok, no connection selected, or the role that already holds the device and
// cannot share it.
export type AssignResult = { readonly ok: true } | { readonly ok: false; readonly reason: 'no-connection' } | { readonly ok: false; readonly reason: 'conflict'; readonly role: EquipmentRole }

// Assigns an equipment to a role of the active profile's setup on its selected connection; undefined clears the role.
// Selecting equipment does not connect its device.
export function assignEquipment(state: ProfileState, role: EquipmentRole, equipmentId: string | undefined): AssignResult {
	const profile = activeProfile(state)
	const connectionId = profile.connectionId
	if (!connectionId) return { ok: false, reason: 'no-connection' }

	const setup = nestedObject(profile.equipment, connectionId)

	if (equipmentId !== undefined) {
		const conflict = conflictingRole(setup, role, equipmentId)
		if (conflict) return { ok: false, reason: 'conflict', role: conflict }
		setup[role] = { equipmentId }
	} else {
		delete setup[role]
	}

	return { ok: true }
}

// Whether the contextual panel of a workspace is expanded in a profile's settings or a snapshot of them.
export function panelOpen(settings: { readonly panels: Readonly<ProfileSettings['panels']> }, workspace: WorkspaceId): boolean {
	return settings.panels[workspace] ?? true
}

// Expands or collapses the contextual panel of a workspace in the active profile. Only the layout
// preference changes; whatever the panel controls keeps running.
export function setPanelOpen(state: ProfileState, workspace: WorkspaceId, open: boolean) {
	const profile = activeProfile(state)
	if (panelOpen(profile.settings, workspace) === open) return
	profile.settings.panels[workspace] = open
}

// Returns whether the camera tabs of Images show their bottom area (the frames carousel or the Focus Curve).
export function cameraFramesShown(settings: Pick<ProfileSettings, 'framesHidden'>): boolean {
	return settings.framesHidden !== true
}

// Shows or hides the bottom area of the camera tabs in the active profile; shown is kept as the absent default.
export function setCameraFramesShown(state: ProfileState, shown: boolean) {
	const settings = activeProfile(state).settings
	if (cameraFramesShown(settings) === shown) return
	if (shown) delete settings.framesHidden
	else settings.framesHidden = true
}

// Returns how a profile shows the guiding graph under the camera tabs.
export function guidingGraphView(settings: Pick<ProfileSettings, 'guidingGraph'>): GuidingGraphView {
	return settings.guidingGraph ?? DEFAULT_GUIDING_GRAPH_VIEW
}

// Changes how the active profile shows the guiding graph under the camera tabs.
export function setGuidingGraphView(state: ProfileState, patch: Partial<GuidingGraphView>) {
	const profile = activeProfile(state)
	profile.settings.guidingGraph = { ...guidingGraphView(profile.settings), ...patch }
}

// Remembers in the active profile the server directory an image was opened from.
export function setLastImageDirectory(state: ProfileState, directory: string) {
	const profile = activeProfile(state)
	if (profile.settings.lastImageDirectory === directory) return
	profile.settings.lastImageDirectory = directory
}

// Returns how Annotation of a profile draws and what it searches.
export function annotationPreferences(settings: Pick<ProfileSettings, 'imageAnnotation'>): AnnotationPreferences {
	return settings.imageAnnotation ?? DEFAULT_ANNOTATION_PREFERENCES
}

// Changes how Annotation of the active profile draws and what it searches, merging partial groups; absent fields stay.
export function setAnnotationPreferences(state: ProfileState, { layers, bodies, ...patch }: Partial<Omit<AnnotationPreferences, 'layers' | 'bodies'>> & { readonly layers?: Partial<AnnotationLayers>; readonly bodies?: Partial<AnnotationBodies> }) {
	const profile = activeProfile(state)
	const current = annotationPreferences(profile.settings)
	profile.settings.imageAnnotation = { ...current, ...patch, layers: { ...current.layers, ...layers }, bodies: { ...current.bodies, ...bodies } }
}

// Returns the plate solving settings a profile shares between the documents outside a camera tab.
export function imagePlateSolving(settings: Pick<ProfileSettings, 'imagePlateSolving'>): Readonly<CameraPlateSolvingSettings> {
	return settings.imagePlateSolving ?? DEFAULT_CAMERA_PLATE_SOLVING
}

// Changes the plate solving settings the active profile shares between the documents outside a camera tab.
export function setImagePlateSolving(state: ProfileState, plateSolving: Readonly<CameraPlateSolvingSettings>) {
	const profile = activeProfile(state)
	profile.settings.imagePlateSolving = plateSolving
}

// Remembers in the active profile the server directory an image was saved to.
export function setLastSaveDirectory(state: ProfileState, directory: string) {
	const profile = activeProfile(state)
	if (profile.settings.lastSaveDirectory === directory) return
	profile.settings.lastSaveDirectory = directory
}

// Remembers in the active profile the server directory listed when directories or files were added to a stacking import.
export function setLastStackingDirectory(state: ProfileState, directory: string) {
	const profile = activeProfile(state)
	if (profile.settings.lastStackingDirectory === directory) return
	profile.settings.lastStackingDirectory = directory
}

// Remembers in the active profile the server directory listed when directories or files were added to a library import.
export function setLastCalibrationDirectory(state: ProfileState, directory: string) {
	const profile = activeProfile(state)
	if (profile.settings.lastCalibrationDirectory === directory) return
	profile.settings.lastCalibrationDirectory = directory
}

// Returns the object parent holds at key, creating an empty one first. It is read back through parent, so in a valtio
// store it is the proxy: an object created inside a literal that was just assigned to a proxy, as `(a[b] ??= {})[c] ??= {}`
// creates the one at c, is never wrapped, and changing it later notifies no subscriber, the workspace synchronization
// included.
export function nestedObject<T extends object>(parent: Partial<Record<string, T>>, key: string): T {
	parent[key] ??= {} as T
	return parent[key]
}

// Returns the identity of a device the forms and preferences of a profile belong to: its equipment, or undefined when
// there is no device or it resolves to no equipment yet (its forms then show their defaults and are not kept).
export function deviceIdentity(device: { readonly equipmentId?: string } | undefined): CameraIdentity | undefined {
	return device?.equipmentId === undefined ? undefined : { equipmentId: device.equipmentId }
}

// Returns the forms of a camera, or undefined when it has none.
function cameraSettings(settings: Pick<ProfileSettings, 'cameras'>, camera: CameraIdentity | undefined): Readonly<CameraSettings> | undefined {
	return camera && settings.cameras[camera.equipmentId]
}

// Replaces fields of a form of a camera in the active profile with a plain copy (the stored form is a proxy, and a
// default must never be shared with a camera); other cameras and forms keep theirs. Does nothing without a camera.
function setCameraForm<K extends keyof CameraSettings>(state: ProfileState, camera: CameraIdentity | undefined, form: K, current: Readonly<NonNullable<CameraSettings[K]>>, patch: Partial<NonNullable<CameraSettings[K]>>) {
	if (!camera) return
	const profile = activeProfile(state)
	const settings = nestedObject(profile.settings.cameras, camera.equipmentId)
	settings[form] = JSON.parse(JSON.stringify({ ...current, ...patch })) as CameraSettings[K]
}

// Returns the exposure and camera settings of a camera: the ones edited last, or the defaults.
export function exposureSettings(settings: Pick<ProfileSettings, 'cameras'>, camera: CameraIdentity | undefined): Readonly<CameraExposureSettings> {
	return cameraSettings(settings, camera)?.exposure ?? DEFAULT_EXPOSURE_SETTINGS
}

// Returns the overrides of a frame role of a camera; empty when none was set.
export function frameRoleOverride(settings: Pick<ProfileSettings, 'cameras'>, camera: CameraIdentity | undefined, role: FrameRole): Readonly<FrameRoleOverride> {
	return cameraSettings(settings, camera)?.frameRoles?.[role] ?? {}
}

// Returns the camera settings of the frames of a role of a camera: those of Camera Acquisition, with the fields the role
// overrides.
export function roleExposureSettings(settings: Pick<ProfileSettings, 'cameras'>, camera: CameraIdentity | undefined, role: FrameRole): Readonly<CameraExposureSettings> {
	return { ...exposureSettings(settings, camera), ...frameRoleOverride(settings, camera, role) }
}

// Replaces fields of the overrides of a frame role of a camera in the active profile; a field set to undefined takes the one
// of Camera Acquisition again.
export function setFrameRoleOverride(state: ProfileState, camera: CameraIdentity | undefined, role: FrameRole, patch: FrameRoleOverride) {
	const settings = activeProfile(state).settings
	const roles = cameraSettings(settings, camera)?.frameRoles ?? {}
	const override: FrameRoleOverride = { ...roles[role], ...patch }
	for (const key of Object.keys(override) as (keyof FrameRoleOverride)[]) if (override[key] === undefined) delete override[key]
	setCameraForm(state, camera, 'frameRoles', roles, { [role]: override })
}

// Replaces fields of the exposure and camera settings of a camera in the active profile.
export function setExposureSettings(state: ProfileState, camera: CameraIdentity | undefined, patch: Partial<CameraExposureSettings>) {
	setCameraForm(state, camera, 'exposure', exposureSettings(activeProfile(state).settings, camera), patch)
}

// Returns the Camera Acquisition form of a camera: the one edited last, or the defaults.
export function acquisitionSettings(settings: Pick<ProfileSettings, 'cameras'>, camera: CameraIdentity | undefined): Readonly<CameraAcquisitionSettings> {
	return cameraSettings(settings, camera)?.acquisition ?? DEFAULT_ACQUISITION_SETTINGS
}

// Replaces fields of the Camera Acquisition form of a camera in the active profile. The output is replaced as a whole
// when given.
export function setAcquisitionSettings(state: ProfileState, camera: CameraIdentity | undefined, patch: Partial<CameraAcquisitionSettings>) {
	setCameraForm(state, camera, 'acquisition', acquisitionSettings(activeProfile(state).settings, camera), patch)
}

// Returns the plate solving settings of a camera: the ones edited last, or the defaults.
export function cameraPlateSolving(settings: Pick<ProfileSettings, 'cameras'>, camera: CameraIdentity | undefined): Readonly<CameraPlateSolvingSettings> {
	return cameraSettings(settings, camera)?.plateSolving ?? DEFAULT_CAMERA_PLATE_SOLVING
}

// Replaces the plate solving settings of a camera in the active profile as a whole, so a field left out is dropped.
export function setCameraPlateSolving(state: ProfileState, camera: CameraIdentity | undefined, plateSolving: Readonly<CameraPlateSolvingSettings>) {
	setCameraForm(state, camera, 'plateSolving', plateSolving, {})
}

// Returns the Auto Focus form of a camera: the one edited last, or the defaults.
export function autoFocusSettings(settings: Pick<ProfileSettings, 'cameras'>, camera: CameraIdentity | undefined): Readonly<AutoFocusSettings> {
	return cameraSettings(settings, camera)?.autoFocus ?? DEFAULT_AUTO_FOCUS_SETTINGS
}

// Replaces fields of the Auto Focus form of a camera in the active profile.
export function setAutoFocusSettings(state: ProfileState, camera: CameraIdentity | undefined, patch: Partial<AutoFocusSettings>) {
	setCameraForm(state, camera, 'autoFocus', autoFocusSettings(activeProfile(state).settings, camera), patch)
}

// Returns the iPolar form of a camera: the one edited last, or the defaults.
export function ipolarSettings(settings: Pick<ProfileSettings, 'cameras'>, camera: CameraIdentity | undefined): Readonly<IPolarSettings> {
	return cameraSettings(settings, camera)?.ipolar ?? DEFAULT_IPOLAR_SETTINGS
}

// Replaces fields of the iPolar form of a camera in the active profile.
export function setIPolarSettings(state: ProfileState, camera: CameraIdentity | undefined, patch: Partial<IPolarSettings>) {
	setCameraForm(state, camera, 'ipolar', ipolarSettings(activeProfile(state).settings, camera), patch)
}

// Returns the TPPA form of a camera: the one edited last, or the defaults.
export function tppaSettings(settings: Pick<ProfileSettings, 'cameras'>, camera: CameraIdentity | undefined): Readonly<TppaSettings> {
	return cameraSettings(settings, camera)?.tppa ?? DEFAULT_TPPA_SETTINGS
}

// Replaces fields of the TPPA form of a camera in the active profile.
export function setTppaSettings(state: ProfileState, camera: CameraIdentity | undefined, patch: Partial<TppaSettings>) {
	setCameraForm(state, camera, 'tppa', tppaSettings(activeProfile(state).settings, camera), patch)
}

// Returns the Pointing Model Builder form of a camera: the one edited last, or the defaults.
export function pointingModelSettings(settings: Pick<ProfileSettings, 'cameras'>, camera: CameraIdentity | undefined): Readonly<PointingModelSettings> {
	return cameraSettings(settings, camera)?.pointingModel ?? DEFAULT_POINTING_MODEL_SETTINGS
}

// Replaces fields of the Pointing Model Builder form of a camera in the active profile.
export function setPointingModelSettings(state: ProfileState, camera: CameraIdentity | undefined, patch: Partial<PointingModelSettings>) {
	setCameraForm(state, camera, 'pointingModel', pointingModelSettings(activeProfile(state).settings, camera), patch)
}

// Returns the Target Centering form of a camera: the one edited last, or the defaults.
export function targetCenteringSettings(settings: Pick<ProfileSettings, 'cameras'>, camera: CameraIdentity | undefined): Readonly<TargetCenteringSettings> {
	const saved = cameraSettings(settings, camera)?.targetCentering
	// A form saved before a field existed reads it as its default.
	return saved ? { ...DEFAULT_TARGET_CENTERING_SETTINGS, ...saved } : DEFAULT_TARGET_CENTERING_SETTINGS
}

// Replaces fields of the Target Centering form of a camera in the active profile.
export function setTargetCenteringSettings(state: ProfileState, camera: CameraIdentity | undefined, patch: Partial<TargetCenteringSettings>) {
	setCameraForm(state, camera, 'targetCentering', targetCenteringSettings(activeProfile(state).settings, camera), patch)
}

// Returns the DARV form of a camera: the one edited last, or the defaults.
export function darvSettings(settings: Pick<ProfileSettings, 'cameras'>, camera: CameraIdentity | undefined): Readonly<DarvSettings> {
	return cameraSettings(settings, camera)?.darv ?? DEFAULT_DARV_SETTINGS
}

// Replaces fields of the DARV form of a camera in the active profile.
export function setDarvSettings(state: ProfileState, camera: CameraIdentity | undefined, patch: Partial<DarvSettings>) {
	setCameraForm(state, camera, 'darv', darvSettings(activeProfile(state).settings, camera), patch)
}

// Returns the Live Stacking form of a camera: the one edited last, or the defaults.
export function liveStackingSettings(settings: Pick<ProfileSettings, 'cameras'>, camera: CameraIdentity | undefined): Readonly<LiveStackingSettings> {
	return cameraSettings(settings, camera)?.liveStacking ?? DEFAULT_LIVE_STACKING_SETTINGS
}

// Replaces fields of the Live Stacking form of a camera in the active profile.
export function setLiveStackingSettings(state: ProfileState, camera: CameraIdentity | undefined, patch: Partial<LiveStackingSettings>) {
	setCameraForm(state, camera, 'liveStacking', liveStackingSettings(activeProfile(state).settings, camera), patch)
}

// Returns the Flat Wizard form of a camera: the one edited last, or the defaults.
export function flatWizardSettings(settings: Pick<ProfileSettings, 'cameras'>, camera: CameraIdentity | undefined): Readonly<FlatWizardSettings> {
	return cameraSettings(settings, camera)?.flatWizard ?? DEFAULT_FLAT_WIZARD_SETTINGS
}

// Replaces fields of the Flat Wizard form of a camera in the active profile. The filter groups are replaced as a whole
// when given.
export function setFlatWizardSettings(state: ProfileState, camera: CameraIdentity | undefined, patch: Partial<FlatWizardSettings>) {
	setCameraForm(state, camera, 'flatWizard', flatWizardSettings(activeProfile(state).settings, camera), patch)
}

// Returns the Dark Library Wizard form of a camera: the one edited last, or the defaults.
export function darkLibraryWizardSettings(settings: Pick<ProfileSettings, 'cameras'>, camera: CameraIdentity | undefined): Readonly<DarkLibraryWizardSettings> {
	return cameraSettings(settings, camera)?.darkLibraryWizard ?? DEFAULT_DARK_LIBRARY_WIZARD_SETTINGS
}

// Replaces fields of the Dark Library Wizard form of a camera in the active profile. The groups are replaced as a whole when
// given.
export function setDarkLibraryWizardSettings(state: ProfileState, camera: CameraIdentity | undefined, patch: Partial<DarkLibraryWizardSettings>) {
	setCameraForm(state, camera, 'darkLibraryWizard', darkLibraryWizardSettings(activeProfile(state).settings, camera), patch)
}

// Returns the cooling form of a camera: the one edited last, or the defaults.
export function cameraCoolingSettings(settings: Pick<ProfileSettings, 'cameras'>, camera: CameraIdentity | undefined): Readonly<CameraCoolingSettings> {
	return cameraSettings(settings, camera)?.cooling ?? DEFAULT_CAMERA_COOLING_SETTINGS
}

// Replaces fields of the cooling form of a camera in the active profile; a rate given as undefined is removed.
export function setCameraCoolingSettings(state: ProfileState, camera: CameraIdentity | undefined, patch: Partial<CameraCoolingSettings>) {
	setCameraForm(state, camera, 'cooling', cameraCoolingSettings(activeProfile(state).settings, camera), patch)
}

// Returns the guiding form of a camera: the one edited last, or the defaults.
export function guidingSettings(settings: Pick<ProfileSettings, 'cameras'>, camera: CameraIdentity | undefined): Readonly<GuidingSettings> {
	return cameraSettings(settings, camera)?.guiding ?? DEFAULT_GUIDING_SETTINGS
}

// Replaces fields of the guiding form of a camera in the active profile. The settle is replaced as a whole when given.
export function setGuidingSettings(state: ProfileState, camera: CameraIdentity | undefined, patch: Partial<GuidingSettings>) {
	setCameraForm(state, camera, 'guiding', guidingSettings(activeProfile(state).settings, camera), patch)
}

// Returns the display settings applied last in Images to the frames of a camera, or to every other image without a
// camera; undefined before the first one is applied.
export function imageDisplaySettings(settings: Pick<ProfileSettings, 'cameras' | 'imageDisplay'>, camera?: CameraIdentity): Readonly<DisplaySettings> | undefined {
	return camera ? cameraSettings(settings, camera)?.display : settings.imageDisplay
}

// Remembers in the active profile the display settings just applied in Images, as a plain copy: those of the frames of
// a camera, or those of every other image without a camera.
export function setImageDisplaySettings(state: ProfileState, camera: CameraIdentity | undefined, settings: DisplaySettings) {
	if (camera) {
		setCameraForm(state, camera, 'display', settings, {})
		return
	}

	const profile = activeProfile(state)
	profile.settings.imageDisplay = JSON.parse(JSON.stringify(settings)) as DisplaySettings
}

// Returns the star detection request of a profile: the one edited last, or the defaults.
export function starDetectionSettings(settings: Pick<ProfileSettings, 'starDetection'>): Readonly<StarDetectionRequest> {
	return settings.starDetection ?? DEFAULT_STAR_REQUEST
}

// Replaces the star detection request of the active profile with a plain copy, which the next detection of any
// document and the next Auto Focus or Guiding session use; a running session keeps the request it started with.
export function setStarDetectionSettings(state: ProfileState, request: StarDetectionRequest) {
	const profile = activeProfile(state)
	profile.settings.starDetection = JSON.parse(JSON.stringify(request)) as StarDetectionRequest
}

// Returns the streak detector settings of a profile: the ones edited last, or the defaults.
export function streakDetectionSettings(settings: Pick<ProfileSettings, 'streakDetection'>): Readonly<StreakDetectorSettings> {
	return settings.streakDetection ?? DEFAULT_STREAK_SETTINGS
}

// Replaces the streak detector settings of the active profile with a plain copy, which the next streak detection of any
// document uses.
export function setStreakDetectionSettings(state: ProfileState, settings: StreakDetectorSettings) {
	const profile = activeProfile(state)
	profile.settings.streakDetection = { ...settings }
}

// Returns the appearance of the astrometric aids of solved images of a profile: the one edited last, or the default.
export function imageAstrometrySettings(settings: Pick<ProfileSettings, 'imageAstrometry'>): ImageAstrometrySettings {
	return settings.imageAstrometry ?? DEFAULT_IMAGE_ASTROMETRY
}

// Returns the settings of the Star Profile Inspector of a profile, shared by every document.
export function starProfileSettings(settings: Pick<ProfileSettings, 'starProfile'>): StarProfileSettings {
	return settings.starProfile ?? DEFAULT_STAR_PROFILE_SETTINGS
}

// Changes the settings of the Star Profile Inspector of the active profile; never measures anything.
export function setStarProfileSettings(state: ProfileState, patch: Partial<StarProfileSettings>) {
	const profile = activeProfile(state)
	profile.settings.starProfile = { ...starProfileSettings(profile.settings), ...patch }
}

// Returns what the status bar clock of a profile shows.
export function astronomicalClockPreferences(settings: Pick<ProfileSettings, 'statusBar'>): AstronomicalClockPreferences {
	return settings.statusBar?.astronomicalClock ?? DEFAULT_ASTRONOMICAL_CLOCK_PREFERENCES
}

// Changes what the status bar clock of the active profile shows; a secondary reading left equal to the primary one
// becomes none.
export function setAstronomicalClockPreferences(state: ProfileState, patch: Partial<AstronomicalClockPreferences>) {
	const profile = activeProfile(state)
	const clock = { ...astronomicalClockPreferences(profile.settings), ...patch }
	profile.settings.statusBar = { ...profile.settings.statusBar, astronomicalClock: clock.secondary === clock.primary ? { ...clock, secondary: 'none' } : clock }
}

// Returns what the status bar shows for the device of a role of a profile.
export function statusChipPreferences(settings: Pick<ProfileSettings, 'statusBar'>, role: StatusChipRole): StatusChipPreferences {
	return settings.statusBar?.chips?.[role] ?? DEFAULT_STATUS_CHIPS[role]
}

// Changes what the status bar of the active profile shows for the device of a role; its readings are kept in display
// order.
export function setStatusChipPreferences(state: ProfileState, role: StatusChipRole, patch: Partial<StatusChipPreferences>) {
	const profile = activeProfile(state)
	const chip = { ...statusChipPreferences(profile.settings, role), ...patch }
	const fields = (STATUS_CHIP_FIELDS[role] as readonly StatusChipField[]).filter((field) => chip.fields.includes(field))
	profile.settings.statusBar = { astronomicalClock: astronomicalClockPreferences(profile.settings), chips: { ...profile.settings.statusBar?.chips, [role]: { ...chip, fields } } }
}

// Returns the preferences of the Close Approaches tool of a profile.
export function closeApproachPreferences(settings: Pick<ProfileSettings, 'closeApproaches'>): CloseApproachPreferences {
	return settings.closeApproaches ?? DEFAULT_CLOSE_APPROACH_PREFERENCES
}

// Changes the preferences of the Close Approaches tool of the active profile.
export function setCloseApproachPreferences(state: ProfileState, patch: Partial<CloseApproachPreferences>) {
	const profile = activeProfile(state)
	profile.settings.closeApproaches = { ...closeApproachPreferences(profile.settings), ...patch }
}

// Returns the preferences of the Minor Bodies tool of a profile.
export function minorBodyFinderPreferences(settings: Pick<ProfileSettings, 'minorBodyFinder'>): MinorBodyFinderPreferences {
	return settings.minorBodyFinder ?? DEFAULT_MINOR_BODY_FINDER_PREFERENCES
}

// Changes the preferences of the Minor Bodies tool of the active profile.
export function setMinorBodyFinderPreferences(state: ProfileState, patch: Partial<MinorBodyFinderPreferences>) {
	const profile = activeProfile(state)
	profile.settings.minorBodyFinder = { ...minorBodyFinderPreferences(profile.settings), ...patch }
}

// Returns the NORAD ids of the favorite satellites of a profile, in the order they were marked.
export function satelliteFavorites(settings: Pick<ProfileSettings, 'satelliteFavorites'>): readonly string[] {
	return settings.satelliteFavorites ?? []
}

// Marks or unmarks a satellite as a favorite of the active profile. A new favorite goes last; beyond
// SATELLITE_FAVORITES_MAXIMUM the oldest are dropped.
export function setSatelliteFavorite(state: ProfileState, noradId: string, favorite: boolean) {
	const profile = activeProfile(state)
	const others = satelliteFavorites(profile.settings).filter((id) => id !== noradId)
	profile.settings.satelliteFavorites = favorite ? [...others, noradId].slice(-SATELLITE_FAVORITES_MAXIMUM) : others
}

// Returns the objects of the Sky marked as favorites of a profile, other than satellites, in the order they were marked.
export function skyFavorites(settings: Pick<ProfileSettings, 'skyFavorites'>): readonly SkyFavorite[] {
	return settings.skyFavorites ?? []
}

// Marks an object of the Sky as a favorite of the active profile, identified by its reference. A new favorite goes last;
// marking one again replaces how it is listed, in place; beyond SKY_FAVORITES_MAXIMUM the oldest are dropped.
export function addSkyFavorite(state: ProfileState, favorite: SkyFavorite) {
	const profile = activeProfile(state)
	const key = refKey(favorite.ref)
	const favorites = skyFavorites(profile.settings)
	const index = favorites.findIndex((e) => refKey(e.ref) === key)
	profile.settings.skyFavorites = index >= 0 ? favorites.map((e, i) => (i === index ? favorite : e)) : [...favorites, favorite].slice(-SKY_FAVORITES_MAXIMUM)
}

// Unmarks an object of the Sky as a favorite of the active profile by its reference; nothing changes when it is not one.
export function removeSkyFavorite(state: ProfileState, ref: SkyFavorite['ref']) {
	const profile = activeProfile(state)
	const key = refKey(ref)
	const favorites = skyFavorites(profile.settings)
	if (favorites.some((e) => refKey(e.ref) === key)) profile.settings.skyFavorites = favorites.filter((e) => refKey(e.ref) !== key)
}

// Returns how a profile shows civil times.
export function dateTimePreferences(settings: Pick<ProfileSettings, 'dateTime'>): DateTimePreferences {
	return settings.dateTime ?? DEFAULT_DATE_TIME_PREFERENCES
}

// Changes how the active profile shows civil times.
export function setDateTimePreferences(state: ProfileState, patch: Partial<DateTimePreferences>) {
	const profile = activeProfile(state)
	profile.settings.dateTime = { ...dateTimePreferences(profile.settings), ...patch }
}

// Returns the preferences of the Astro Weather tool of a profile.
export function astroWeatherPreferences(settings: Pick<ProfileSettings, 'astroWeather'>): AstroWeatherPreferences {
	return settings.astroWeather ?? DEFAULT_ASTRO_WEATHER_PREFERENCES
}

// Changes the preferences of the Astro Weather tool of the active profile.
export function setAstroWeatherPreferences(state: ProfileState, patch: Partial<AstroWeatherPreferences>) {
	const profile = activeProfile(state)
	profile.settings.astroWeather = { ...astroWeatherPreferences(profile.settings), ...patch }
}

// Changes the appearance of the astrometric aids of solved images of the active profile: the coordinates, grid, and
// other fields given replace their current values, a grid patch merging into the current grid.
export function setImageAstrometrySettings(state: ProfileState, patch: Partial<Omit<ImageAstrometrySettings, 'grid'>> & { readonly grid?: Partial<AstrometryGridSettings> }) {
	const profile = activeProfile(state)
	const current = imageAstrometrySettings(profile.settings)
	profile.settings.imageAstrometry = { ...current, ...patch, coordinates: { ...current.coordinates, ...patch.coordinates }, grid: { ...current.grid, ...patch.grid } }
}

// Shows or hides the Sky time bar in the active profile; hidden is kept as the absent default.
export function setSkyTimeBarVisible(state: ProfileState, visible: boolean) {
	const sky = activeProfile(state).settings.sky
	if ((sky.timeBar === true) === visible) return
	if (visible) sky.timeBar = true
	else delete sky.timeBar
}

// Shows or hides a star map layer in the active profile.
export function setSkyLayerVisible(state: ProfileState, layer: SkyLayerId, visible: boolean) {
	const profile = activeProfile(state)
	const display = (profile.settings.sky.display ??= { layers: {} })
	if (display.layers[layer] === visible) return
	display.layers[layer] = visible
}

// Sets the faintest star magnitude the star map draws in the active profile, kept within
// [MIN_MAGNITUDE_LIMIT, MAP_STAR_MAGNITUDE_LIMIT].
export function setSkyMagnitudeLimit(state: ProfileState, limit: number) {
	const profile = activeProfile(state)
	const display = (profile.settings.sky.display ??= { layers: {} })
	const value = Math.min(MAP_STAR_MAGNITUDE_LIMIT, Math.max(MIN_MAGNITUDE_LIMIT, limit))
	if (display.magnitudeLimit === value) return
	display.magnitudeLimit = value
}

// Draws every asteroid and comet on the star map of the active profile whatever its magnitude and the zoom, or only those
// within the limit of the zoom, kept as the absent default.
export function setSkyAllSmallBodiesVisible(state: ProfileState, visible: boolean) {
	const display = (activeProfile(state).settings.sky.display ??= { layers: {} })
	if ((display.allSmallBodies === true) === visible) return
	if (visible) display.allSmallBodies = true
	else delete display.allSmallBodies
}

// Returns the Sky's choice of framings of a profile, creating it hidden.
function framingOf(profile: Profile): SkyFramingSettings {
	return (profile.settings.sky.framing ??= { visible: false })
}

// Shows or hides the fields of view in the Sky of the active profile.
export function setFramingVisible(state: ProfileState, visible: boolean) {
	const framing = framingOf(activeProfile(state))
	if (framing.visible === visible) return
	framing.visible = visible
}

// Hides or shows one framing in the Sky of the active profile, which keeps drawing the others.
export function setFramingShownInSky(state: ProfileState, id: string, shown: boolean) {
	const framing = framingOf(activeProfile(state))
	const hidden = (framing.hidden ?? []).filter((each) => each !== id)
	framing.hidden = shown ? hidden : [...hidden, id]
}

// Chooses the framing the Observing Planner of the active profile judges targets against.
export function setPlannerFraming(state: ProfileState, id: string) {
	activeProfile(state).settings.plannerFramingId = id
}

// Returns a copy of telescope optics with only the fields the profile keeps.
function copyTelescopeOptics({ focalLength, focalMultiplier, aperture }: TelescopeOptics): TelescopeOptics {
	return { focalLength, focalMultiplier, aperture }
}

// Replaces the main telescope optics of the active profile's Equipment Setup; planning data only, never sent to a
// device.
export function setMainTelescopeOptics(state: ProfileState, optics: TelescopeOptics) {
	const profile = activeProfile(state)
	profile.settings.mainTelescope = copyTelescopeOptics(optics)
}

// Returns whether the GUIDE_CAMERA of the active Equipment Setup turns with its ROTATOR, as answered in the guiding form of
// that camera for the rotator assigned now; undefined when either role is empty, or the answer was given for another
// rotator, or never. A guide camera assigned anew has a form of its own, so the question is asked again for it.
export function guideCameraRotates(profile: Pick<Profile, 'connectionId' | 'equipment' | 'settings'>): boolean | undefined {
	const setup = activeSetup(profile)
	if (!setup.GUIDE_CAMERA || !setup.ROTATOR) return undefined
	const answer = guidingSettings(profile.settings, setup.GUIDE_CAMERA).rotation
	return answer?.rotator === setup.ROTATOR.equipmentId ? answer.rotates : undefined
}

// Answers, in the guiding form of the GUIDE_CAMERA of the active Equipment Setup and for its ROTATOR, whether the guide
// camera turns with the rotator. Ignored while either role is empty.
export function setGuideCameraRotates(state: ProfileState, rotates: boolean) {
	const profile = activeProfile(state)
	const setup = activeSetup(profile)
	if (!setup.GUIDE_CAMERA || !setup.ROTATOR) return
	setGuidingSettings(state, setup.GUIDE_CAMERA, { rotation: { rotator: setup.ROTATOR.equipmentId, rotates } })
}

// Replaces the guide telescope optics of the active profile's Equipment Setup, which guiding takes its pixel scale and
// calibration step from; never sent to a device.
export function setGuideTelescopeOptics(state: ProfileState, optics: TelescopeOptics) {
	const profile = activeProfile(state)
	profile.settings.guideTelescope = copyTelescopeOptics(optics)
}

// Forgets a removed saved connection in every profile: profiles that selected it lose their selection, and its equipment
// setup is dropped, because the removed entry can never be selected again. Forms and preferences belong to the equipment
// and stay.
export function forgetConnection(state: ProfileState, connectionId: string) {
	for (const profile of state.profiles) {
		const selected = profile.connectionId === connectionId
		const used = connectionId in profile.equipment
		if (!selected && !used) continue
		if (selected) delete profile.connectionId
		delete profile.equipment[connectionId]
	}
}

// Returns the Mount Remote Control binding of a protocol of a mount: the one entered last, or the default. mount is the
// equipment of the mount (deviceIdentity builds it for any device); absent gives the default.
export function mountRemoteBinding(settings: Pick<ProfileSettings, 'mountRemoteControl'>, mount: CameraIdentity | undefined, protocol: MountRemoteProtocol): Readonly<MountRemoteBinding> {
	return (mount && settings.mountRemoteControl?.[mount.equipmentId]?.[protocol]) ?? DEFAULT_MOUNT_REMOTE_BINDINGS[protocol]
}

// Remembers the Mount Remote Control binding of a protocol of a mount in the active profile. It never starts, stops, or
// rebinds a listener. Does nothing without a mount.
export function setMountRemoteBinding(state: ProfileState, mount: CameraIdentity | undefined, protocol: MountRemoteProtocol, binding: MountRemoteBinding) {
	if (!mount) return
	const profile = activeProfile(state)
	profile.settings.mountRemoteControl ??= {}
	nestedObject(profile.settings.mountRemoteControl, mount.equipmentId)[protocol] = { host: binding.host, port: binding.port }
}

// Returns the Meridian Flip Monitor settings of a mount: the ones applied last, or the defaults. mount is the equipment
// of the mount (deviceIdentity builds it for any device); absent gives the defaults.
export function meridianFlipSettings(settings: Pick<ProfileSettings, 'meridianFlipMonitor'>, mount: CameraIdentity | undefined): Readonly<MeridianFlipSettings> {
	return (mount && settings.meridianFlipMonitor?.[mount.equipmentId]) ?? DEFAULT_MERIDIAN_FLIP_SETTINGS
}

// Remembers the Meridian Flip Monitor settings of a mount in the active profile. It never enables, disables, or changes
// a running monitor. Does nothing without a mount.
export function setMeridianFlipSettings(state: ProfileState, mount: CameraIdentity | undefined, settings: MeridianFlipSettings) {
	if (!mount) return
	const profile = activeProfile(state)
	profile.settings.meridianFlipMonitor ??= {}
	profile.settings.meridianFlipMonitor[mount.equipmentId] = { ...settings }
}

// Returns the Meridian Flip Executor policy of a mount: the one edited last, or the defaults. mount is the equipment of the
// mount; absent gives the defaults.
export function meridianFlipExecutorPolicy(settings: Pick<ProfileSettings, 'meridianFlipExecutor'>, mount: CameraIdentity | undefined): Readonly<MeridianFlipExecutorPolicy> {
	return { ...DEFAULT_MERIDIAN_FLIP_EXECUTOR_POLICY, ...(mount && settings.meridianFlipExecutor?.[mount.equipmentId]) }
}

// Remembers fields of the Meridian Flip Executor policy of a mount in the active profile. It never arms, disarms, or changes a
// running execution. Does nothing without a mount.
export function setMeridianFlipExecutorPolicy(state: ProfileState, mount: CameraIdentity | undefined, patch: Partial<MeridianFlipExecutorPolicy>) {
	if (!mount) return
	const profile = activeProfile(state)
	profile.settings.meridianFlipExecutor ??= {}
	const policies = profile.settings.meridianFlipExecutor
	policies[mount.equipmentId] = { ...DEFAULT_MERIDIAN_FLIP_EXECUTOR_POLICY, ...policies[mount.equipmentId], ...patch }
}

// Returns the Safety preference of an observatory, its sources and policy: the one edited last, or the defaults. anchor is
// the equipment of its anchor (the mount, else the dome of the setup); absent gives the defaults.
export function safetyPreference(settings: Pick<ProfileSettings, 'safety'>, anchor: CameraIdentity | undefined): Readonly<SafetyPreference> {
	return { ...DEFAULT_SAFETY_PREFERENCE, ...(anchor && settings.safety?.[anchor.equipmentId]) }
}

// Remembers fields of the Safety preference of an observatory in the active profile. It never arms, disarms, or changes an
// armed observatory. Does nothing without an anchor.
export function setSafetyPreference(state: ProfileState, anchor: CameraIdentity | undefined, patch: Partial<SafetyPreference>) {
	if (!anchor) return
	const profile = activeProfile(state)
	profile.settings.safety ??= {}
	const preferences = profile.settings.safety
	preferences[anchor.equipmentId] = { ...DEFAULT_SAFETY_PREFERENCE, ...preferences[anchor.equipmentId], ...patch }
}

// Returns the dithering preferences of the Camera Acquisition form of a camera: the ones edited last, or the defaults.
export function ditherSettings(settings: Pick<ProfileSettings, 'cameras'>, camera: CameraIdentity | undefined): Readonly<CameraDitherSettings> {
	return acquisitionSettings(settings, camera).dither ?? DEFAULT_DITHER_SETTINGS
}

// Replaces fields of the dithering preferences of the Camera Acquisition form of a camera in the active profile.
export function setDitherSettings(state: ProfileState, camera: CameraIdentity | undefined, patch: Partial<CameraDitherSettings>) {
	setAcquisitionSettings(state, camera, { dither: { ...ditherSettings(activeProfile(state).settings, camera), ...patch } })
}

// Returns the guide pulse settings of the Mount dithers of a mount: the ones edited last over the defaults, so a field it
// never set reads as its default, or the defaults. mount is the equipment of the mount; absent gives the defaults.
export function mountDitherSettings(settings: Pick<ProfileSettings, 'mountDither'>, mount: CameraIdentity | undefined): Readonly<MountDitherSettings> {
	const stored = mount && settings.mountDither?.[mount.equipmentId]
	return stored ? { ...DEFAULT_MOUNT_DITHER_SETTINGS, ...stored } : DEFAULT_MOUNT_DITHER_SETTINGS
}

// Replaces fields of the guide pulse settings of the Mount dithers of a mount in the active profile. A running capture
// keeps the snapshot of its request. Does nothing without a mount.
export function setMountDitherSettings(state: ProfileState, mount: CameraIdentity | undefined, patch: Partial<MountDitherSettings>) {
	if (!mount) return
	const profile = activeProfile(state)
	const current = mountDitherSettings(profile.settings, mount)
	profile.settings.mountDither ??= {}
	profile.settings.mountDither[mount.equipmentId] = { ...current, ...patch }
}
