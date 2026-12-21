import { errorMessage } from 'nebulosa/src/core/util'
import { AnnotationService, createAnnotationRoutes } from './annotations'
import { AstronomicalTimeService, createAstronomicalTimeRoutes } from './astronomicaltime'
import { EarthOrientationData, installEarthOrientation } from './astronomicaltime.eop'
import { AstroWeatherService, createAstroWeatherRoutes } from './astroweather'
import { AutoFocusSessions, createAutoFocusRoutes } from './autofocus'
import { AutoFocusHistoryStore } from './autofocushistory.store'
import { CalibrationLibrary, createCalibrationLibraryRoutes } from './calibrationlibrary'
import { CalibrationLibraryStore, DEFAULT_CALIBRATION_LIBRARY_DIRECTORY } from './calibrationlibrary.store'
import { CameraCooling, createCameraCoolingRoutes } from './cameracooling'
import { CameraCommands, createCameraRoutes } from './cameras'
import { CampaignService, CampaignStore, createCampaignRoutes } from './campaigns'
import { CaptureFilters } from './capturefilter'
import { CaptureFrameRegistry, createCaptureFrameRoutes } from './captureframes'
import { CameraCaptures, createCaptureRoutes } from './captures'
import { CloseApproachesService, createCloseApproachRoutes } from './closeapproaches'
import { findDevice } from './commands'
import { type ConnectionStatus, type ConnectRequest, connectionId, connections, createConnectionRoutes, savedConnectRequest } from './connection'
import { createAlpacaDiscoveryRoutes } from './connection.discovery'
import { SqliteOpenConnectionStore } from './connection.store'
import { type ConnectionGuardSources, connectionDependents, deviceDependents } from './connectionguard'
import { CoverCommands, createCoverRoutes } from './covers'
import { CaptureDarkFilters } from './darkfilter'
import { createDarkLibraryWizardRoutes, DarkLibraryWizardSessions } from './darklibrarywizard'
import { DarkLibraryWizardAnalyzer } from './darklibrarywizard.analysis'
import { createDarvRoutes, DarvSessions } from './darv'
import { DarvAnalyzer } from './darv.analysis'
import { AppDatabase, DEFAULT_DATABASE_FILE } from './database'
import { createDewHeaterRoutes, DewHeaterCommands } from './dewheaters'
import { CaptureDithering } from './dithering'
import { createDomeRoutes, DomeCommands } from './domes'
import { createDomeSlavingRoutes, DomeSlavingService } from './domeslaving'
import { DuplicateDevices } from './duplicates'
import { createEquipmentRoutes, deviceEquipmentLookup, EquipmentRegistry } from './equipment'
import { ServerEventDispatcher } from './events'
import { createExternalToolsRoutes, ExternalToolsStore } from './externaltools'
import { createFileRoutes } from './files'
import { createFlatPanelRoutes, FlatPanelCommands } from './flatpanels'
import { createFlatWizardRoutes, FlatWizardSessions } from './flatwizard'
import { FlatWizardAnalyzer } from './flatwizard.analysis'
import { createFocusCompensationRoutes, FocusCompensationService } from './focuscompensation'
import { FocuserBacklashStore } from './focuserbacklash'
import { createFocuserRoutes, FocuserCommands } from './focusers'
import { createFocusOffsetCalibrationRoutes, FocusOffsetCalibrations } from './focusoffsetcalibration'
import { createFrameMetricsRoutes, FrameMetricsService } from './framemetrics'
import { FrameMetricsAnalyzer } from './framemetrics.analysis'
import { createFramingRoutes, FramingService, FramingStore } from './framings'
import { createHipsCutoutRoutes, HipsCutouts } from './framings.hips'
import { createGuideOutputRoutes, GuideOutputCommands } from './guideoutputs'
import { createGuidingRoutes, GuidingSessions } from './guiding'
import { GuidingCalibrationStore } from './guidingcalibration.store'
import { errorResponse } from './http'
import { createImageRoutes, images } from './images'
import { createImageStackingRoutes, ImageStacking } from './imagestacking'
import { DEFAULT_IMAGE_STACKING_DIRECTORY, ImageStackingStore } from './imagestacking.store'
export type { StackingRejectionReason, StackingRelativeRejection, StackingRelativeSelection, StackingSelection } from './imagestacking.selection'
import { createImageStatisticsRoutes, ImageStatisticsService } from './imagestatistics'
import { createIndiRoutes, IndiPropertyService } from './indi'
import { IndiMessageService } from './indimessages'
import { createIPolarRoutes, IPolarSessions } from './ipolar'
import { createJupiterRoutes, JupiterPlannerService } from './jupiter'
import { JupiterGrsStore } from './jupiter.store'
import { createLiveStackingRoutes, LiveStacking } from './livestacking'
import { LiveStackingStore } from './livestacking.store'
import { createLunarEclipseRoutes, LunarEclipseService } from './lunareclipses'
import { createMatchedFlatsRoutes, MatchedFlatsSessions } from './matchedflats'
import { createMeridianFlipRoutes, MeridianFlipService } from './meridianflip'
import { createMeridianFlipExecutorRoutes, MeridianFlipExecutor } from './meridianflipexecutor'
import { createMeteorShowersRoutes, meteorShowerSkyAdapter, MeteorShowersService } from './meteorshowers'
import { MeteorShowerStore } from './meteorshowers.store'
import { createMinorBodyFinderRoutes, MinorBodyFinderService } from './minorbodyfinder'
import { MountLimits } from './mountlimits'
import { createPointingModelRoutes, PointingModels } from './mountpointing'
import { createPointingActivationRoutes, MountCorrections, PointingActivations } from './mountpointing.corrections'
import { PointingModelFitter } from './mountpointing.fit'
import { createMountPointingRoutes, MountPointingSessions } from './mountpointing.sessions'
import { PointingModelStore } from './mountpointing.store'
import { createMountRemoteControlRoutes, MountRemoteControlService } from './mountremotecontrol'
import { createMountRoutes, MountCommands } from './mounts'
import { MountSiteSync } from './mountsitesync'
import { createNightReportRoutes, NightReportService } from './nightreport'
import { createNotificationRoutes, NotificationService } from './notifications'
import { createNotificationForwardingRoutes, NOTIFICATION_SECRET_KEY_VARIABLE, NotificationForwarder } from './notifications.forwarding'
import { NotificationClassifier } from './notifications.rules'
import { CAMERA_SECRET_KEY_VARIABLE, CAMERA_SECRET_PURPOSE, createObservatoryCameraRoutes, ObservatoryCameraService } from './observatorycameras'
import { ObservatoryCameraStore } from './observatorycameras.store'
import { createObservingPlannerRoutes, ObservingPlannerService } from './observingplanner'
import { ObservingMinorBodyStore } from './observingplanner.minorbodies.store'
import { ObservingPlanStore } from './observingplanner.store'
import { createOnlineServicesRoutes, OnlineServices } from './onlineservices'
import { createOperationHistoryRoutes, OperationRecorder } from './operationhistory'
import { createOperationRoutes, OperationRegistry, within } from './operations'
import { createOrbitalMechanicsRoutes, OrbitalMechanicsService } from './orbitalmechanics'
import { createPlanetaryEventsRoutes, PlanetaryEventsService } from './planetaryevents'
import { createPlanetRoutes, PlanetPlannerService } from './planets'
import { createPlateSolvingRoutes, PlateSolvingService } from './platesolving'
import { createQuadIndexDownloadRoutes, DEFAULT_QUAD_INDEX_DIRECTORY, QuadIndexDownloads } from './platesolving.downloads'
import { createProfileSetupRoutes, type ProfileSetupSources, resolveProfileSetup } from './profilesetup'
import { createRotatorRoutes, RotatorCommands } from './rotators'
import { RotatorSenseStore } from './rotatorsense.store'
import { createSafetyRoutes, DEFAULT_SAFETY_OPTIONS, SafetyInterlocks, SafetyService } from './safety'
import { SqliteSafetyArmStore } from './safety.store'
import { createSatelliteRoutes, SatelliteService, satelliteSkyAdapter } from './satellites'
import { SatelliteAutoDownload } from './satellites.auto'
import { SatelliteEphemeris } from './satellites.ephemeris'
import { SatelliteStore } from './satellites.store'
import { SatelliteSync } from './satellites.sync'
import { createSaturnRoutes, SaturnPlannerService } from './saturn'
import { MasterSecretKey, systemSecretStorage } from './secret'
import { createSensorCharacterizationRoutes, SensorCharacterizationSessions } from './sensorcharacterization'
import { SensorCharacterizationAnalyzer } from './sensorcharacterization.analysis'
import { SensorCharacterizationStore } from './sensorcharacterization.store'
import { createSequencerRoutes, SequencerService } from './sequencer'
import { SequencerPlanStore, SequencerRunStore } from './sequencer.store'
import { annotationSky, createSkyApiRoutes, minorBodies, skyCatalog, skyLocator, spiceKernels, ssdRequests } from './sky'
import { fieldBodies } from './sky/fieldbodies'
import { createSolarEclipseRoutes, SolarEclipseService } from './solareclipses'
import { createSpiceKernelRoutes, SpiceKernelLibrary } from './spicekernels'
import { SpiceKernelStore } from './spicekernels.store'
import { createStarProfileRoutes, StarProfileService } from './starprofile'
import { createStarDetectionRoutes, StarDetectionService } from './stars'
import { createStreakDetectionRoutes, StreakDetectionService } from './streaks'
import { createTargetCenteringRoutes, TargetCenteringSessions } from './targetcentering'
import { createTppaRoutes, TppaSessions } from './tppa'
import { TrainedFlatStore } from './trainedflats.store'
import { createWeatherRoutes, WeatherCommands } from './weather'
import { broadcast, listenClients, listenSockets, type ServerEvent, type WebSocketData, websocket } from './websocket'
import { createWheelRoutes, WheelCommands } from './wheels'
import { createWorkspaceRoutes, Workspace } from './workspace'
export type { ExecutorEligibility, FlipStrategyChoice, FlipTrigger, FlipVerification, FlipVerificationMode, MeridianFlipExecutorErrorCode, MeridianFlipExecutorPolicy, WcsEvidence } from './meridianflipexecutor.policy'
export type {
	MeridianFlipArm,
	MeridianFlipAutoFocus,
	MeridianFlipCentering,
	MeridianFlipExecuteRequest,
	MeridianFlipExecution,
	MeridianFlipExecutionRequest,
	MeridianFlipExecutionState,
	MeridianFlipExecutorEvent,
	MeridianFlipExecutorKey,
	MeridianFlipExecutorSnapshot,
	MeridianFlipOutcome,
	MeridianFlipSetup,
	MeridianFlipStep,
	MeridianFlipStepOutcome,
	MeridianFlipStepRecord,
	MeridianFlipTarget,
	PostFlipReadiness,
} from './meridianflipexecutor'

// HTTP routes and the WebSocket handler of the backend, mounted by the app server.

export type { AboutInfo } from './about'
export { createAboutRoutes } from './about'
export { unhandledErrorResponse } from './http'
export type { AnalysisJob, AnalysisJobState } from './analysis'
export type { AstronomicalTimeErrorCode, AstronomicalTimeInput, AstronomicalTimeQuality, AstronomicalTimeReference, AstronomicalTimeReferenceRequest, AstronomicalTimeRequest, AstronomicalTimeResult, CalendarReference, LeapSecondStatus, TimeScaleName, TimeScaleReading } from './astronomicaltime'
export type { AstroWeatherAstronomy, AstroWeatherErrorCode, AstroWeatherForecast, AstroWeatherMeteorology, AstroWeatherProvider, AstroWeatherSource, AstroWeatherSourceState } from './astroweather'
export type { AstroWeatherMoon, AstroWeatherNight, AstroWeatherNightRequest, AstroWeatherSunNight } from './astroweather.night'
export type { MeteorologyGrid, MeteorologySample } from './astroweather.openmeteo'
export type { AstronomicalSample, SevenTimerClass } from './astroweather.seventimer'
export type { EarthOrientationCoverage, EarthOrientationSource, EarthOrientationStatus } from './astronomicaltime.eop'
export { installInterpolatedNutation } from './astronomicaltime.nutation'
export type {
	AutoFocusCaptureSettings,
	AutoFocusEvent,
	AutoFocusFilter,
	AutoFocusFilterExposure,
	AutoFocusFilterRequest,
	AutoFocusHistory,
	AutoFocusLastFocus,
	AutoFocusRequest,
	AutoFocusReturnFilter,
	AutoFocusRunUpdate,
	AutoFocusSession,
	AutoFocusSessionSummary,
	AutoFocusSnapshot,
	AutoFocusStartResponse,
	AutoFocusState,
	AutoFocusVerification,
	FocusMeasurement,
} from './autofocus'
export type { TemperatureCoefficientFit, TemperatureFitFilter, TemperatureFitPoint } from './autofocushistory.fit'
export type { AutoFocusRunFilter, AutoFocusRunHeader } from './autofocushistory.store'
export type { FocusCurve, FocusCurveHyperbola, FocusCurveParabola, FocusCurveSeries, FocusCurveSeriesKind, FocusCurveTrendLines } from './autofocus.curve'
export type {
	CalibrationGroupDetail,
	CalibrationGroupSummary,
	CalibrationLibraryErrorCode,
	CalibrationLibraryEvent,
	CalibrationLibrarySnapshot,
	CalibrationMasterDetail,
	CalibrationMasterSummary,
	FlatFrameRegistration,
	ImportCandidate,
	ImportCandidatePage,
	ImportCommit,
	ImportRequest,
	MasterRequest,
	MasterRequestResult,
	RecipeValidation,
	ResolvePreview,
	StateCounts,
} from './calibrationlibrary'
export type { CalibrationKind, CalibrationMetadata, CalibrationRecipe, CalibrationTarget, CompatibilityFinding, EvidenceLevel, Evidenced, FindingCode, FindingSeverity, GroupReadiness, HeaderMetadata, MasterReference, OverridableField } from './calibrationlibrary.compatibility'
export type { CalibrationJobErrorCode, CalibrationJobState, CalibrationJobSummary, CalibrationJobType } from './calibrationlibrary.jobs'
export type { CalibrationCameraUsage, CalibrationMaster, CalibrationMasterDiagnostics, CalibrationSource, CalibrationSourceSummary, MasterCalibrationState, Page, ProductStatus, SourceFormat, SourceOrigin, SourceStatus } from './calibrationlibrary.store'
export type { IntegrationProgress } from './calibrationlibrary.analysis'
export type { CameraCoolRequest, CameraWarmRequest, CoolingPlan, WarmingPlan } from './cameracooling'
export type { CameraCoolerRequest, CameraTemperatureRequest } from './cameras'
export type {
	CaptureEvent,
	CaptureFormat,
	CaptureAdmission,
	CaptureAdmissionOptions,
	CaptureAdmitted,
	CaptureAim,
	CaptureControlRequest,
	CaptureDitherProgress,
	CaptureFrame,
	CaptureOutput,
	CaptureOutputMode,
	CapturePhase,
	CaptureRequest,
	CaptureSession,
	CaptureSettings,
	CaptureStartRequest,
	CaptureSnapshot,
	CaptureSnoop,
	CaptureSuspensionState,
	CaptureStartResponse,
} from './captures'
export type { CaptureFilter, CaptureFilterErrorCode, CaptureFilterProgress, CaptureFilterState } from './capturefilter'
export type { CaptureDarkFilter, CaptureDarkFilterErrorCode, CaptureDarkFilterProgress, CaptureDarkFilterState } from './darkfilter'
export type { CaptureDither, CaptureDitherErrorCode, GuidedCaptureDither, MountCaptureDither, PulseCaptureDither, SlewCaptureDither } from './dithering'
export type {
	CaptureFrameAvailability,
	CaptureFrameErrorCode,
	CaptureFrameEvent,
	CaptureFrameOpened,
	CaptureFrameOpenRequest,
	CaptureFrameOrigin,
	CaptureFramePage,
	CaptureFramesSnapshot,
	CaptureFrameSummary,
	CaptureFrameUnavailableReason,
	CaptureLeaseReconcileRequest,
	CaptureLeaseReconcileResponse,
	CaptureSourceSummary,
} from './captureframes'
export type { CloseApproach, CloseApproachErrorCode, CloseApproachFilters, CloseApproachHistoryFilters, CloseApproachPageResponse } from './closeapproaches'
export type {
	MinorBodyFinderClock,
	MinorBodyFinderEnrichment,
	MinorBodyFinderErrorCode,
	MinorBodyFinderFilters,
	MinorBodyFinderNight,
	MinorBodyFinderPage,
	MinorBodyFinderRequest,
	MinorBodyFinderRow,
	MinorBodyFinderSite,
	MinorBodyFinderSort,
	MinorBodyFinderUncertainty,
	MinorBodyFinderUncertaintyRequest,
	MinorBodyCatalogFilters,
	MinorBodyCatalogPage,
	MinorBodyCatalogRequest,
	MinorBodyCatalogRow,
	MinorBodyObservabilityRequest,
	MinorBodyObservabilityResponse,
} from './minorbodyfinder'
export type { ProvisionalDesignationPeriod } from 'nebulosa/src/adapters/orbits/mpc'
export type { CloseApproachBody, CloseApproachSort, CloseApproachSortField, ObservabilityMagnitudeKind, SmallBodyOrbitClass } from 'nebulosa/src/adapters/orbits/sbd'
export type { ConnectionCloseCause, ConnectionEntry, ConnectionErrorCode, ConnectionEvent, ConnectionRegistryEvent, ConnectionStatus, ConnectionType, ConnectRequest, RemoteConnectRequest, SavedConnectRequest } from './connection'
export type { ConnectionDependent, ConnectionDependentKind, ConnectionDependentsError } from './connectionguard'
export type { AlpacaDiscoveryErrorCode, DiscoveredAlpacaDevice, DiscoveredAlpacaServer } from './connection.discovery'
export type { CommandAccepted, CommandError, CommandErrorCode, CommandRequest } from './commands'
export type { EclipseDirection, EclipseLocation } from './eclipses'
export type { ApiError } from './http'
export type {
	LocalLunarEclipse,
	LocalLunarEclipseContact,
	LocalLunarEclipseDetails,
	LocalLunarEclipseSvgShape,
	LocalLunarEclipseVisibility,
	LocalLunarEclipseVisibilityKind,
	LocalLunarViewHandedness,
	LocalLunarViewOrientationMode,
	LunarEclipseContactKind,
	LunarEclipseContactPaths,
	LunarEclipseContactTime,
	LunarEclipseErrorCode,
	LunarEclipseInstantMap,
	LunarEclipseLocalView,
	LunarEclipseMap,
	LunarEclipseMapEvent,
	LunarEclipseObservableWindow,
	LunarEclipseSummary,
	LunarEclipseType,
	LunarEclipseViewOptions,
} from './lunareclipses'
export type {
	CentralLineSide,
	HybridEclipseKind,
	LocalCentralPhaseKind,
	LocalEclipseContactKind,
	LocalSolarEclipse,
	LocalSolarEclipseContact,
	LocalSolarEclipseDetails,
	LocalSolarEclipseSvgShape,
	LocalSolarEclipseVisibility,
	LocalSunMotion,
	LocalViewHandedness,
	LocalViewOrientationMode,
	LocalVisibilityKind,
	SolarEclipseErrorCode,
	SolarEclipseExtreme,
	SolarEclipseLocalView,
	SolarEclipseMap,
	SolarEclipseMapPoint,
	SolarEclipsePathKind,
	SolarEclipsePaths,
	SolarEclipsePointKind,
	SolarEclipseSummary,
	SolarEclipseType,
	SolarEclipseViewOptions,
} from './solareclipses'
export type {
	CameraCapabilities,
	CameraRange,
	CameraSensor,
	CoverState,
	DeviceEvent,
	DeviceRange,
	DeviceStateBase,
	DeviceStateEvent,
	DeviceStateMap,
	DeviceStates,
	DeviceSummary,
	DewHeaterState,
	SafetyMonitorState,
	WeatherState,
	DomeMeasurements,
	DomeState,
	FlatPanelState,
	FocuserState,
	GuideOutputState,
	ManagedDeviceType,
	MountSite,
	TemperatureSourceType,
	MountState,
	MountTime,
	RotatorState,
	WheelState,
} from './devices'
export type { DewHeaterDutyCycleRequest } from './dewheaters'
export type { WeatherUpdatePeriodRequest } from './weather'
export type { DomeAltitudeRequest, DomeBacklashRequest, DomeMotionEvent, DomeMotionRequest, DomeMotionSession, DomeMotionStartResponse, DomeMoveByRequest, DomeShutterRequest, DomeSlavingRequest, DomeSlewRequest, DomeSpeedRequest, DomeSyncRequest } from './domes'
export type {
	ExternalToolCapability,
	ExternalToolCheck,
	ExternalToolCheckCode,
	ExternalToolCheckStatus,
	ExternalToolConfig,
	ExternalToolConfigStatus,
	ExternalToolDefinition,
	ExternalToolEvent,
	ExternalToolField,
	ExternalToolId,
	ExternalToolSaveRequest,
	ExternalToolState,
	ExternalToolTestRequest,
	TimeoutLimits,
} from './externaltools'
export type { OnlineRequest, OnlineRequestOptions, OnlineServiceConfig, OnlineServiceDefinition, OnlineServiceEvent, OnlineServiceHost, OnlineServiceId, OnlineServiceSaveRequest, OnlineServiceState, OnlineServiceUrlKind } from './onlineservices'
export type { LeasedPhase, LeasedSession, LeasedStartResponse, LeaseOptions } from './leases'
export type { CreateDirectoryRequest, DirectoryListing, FileEntry, FileErrorCode, FilePlace, FilePlaces } from './files'
export type { FlatPanelIntensityRequest, FlatPanelLightRequest } from './flatpanels'
export type { FocuserBacklashConfig, FocuserBacklashMode } from './focuserbacklash'
export type { FocuserBacklashErrorCode, FocuserBacklashEvent, FocuserBacklashSaveRequest, FocuserBacklashState, FocuserDirection, FocuserMoveRequest, FocuserMoveToRequest, FocuserReverseRequest, FocuserSyncRequest } from './focusers'
export type { GuidePulseRequest, GuideRateRequest } from './guideoutputs'
export type {
	IndiClientMessage,
	IndiDeviceEvent,
	IndiDeviceSummary,
	IndiErrorCode,
	IndiPropertyDefinedEvent,
	IndiPropertyRemovedEvent,
	IndiPropertyUpdate,
	IndiPropertyUpdatedEvent,
	IndiServerEvent,
	IndiSnapshotEvent,
	IndiStreamEvent,
	IndiStreamHeader,
	IndiSubscriptionErrorCode,
	IndiSubscriptionErrorEvent,
	IndiWriteRequest,
} from './indi'
export type {
	IndiDeviceMessage,
	IndiGlobalMessageEvent,
	IndiGlobalMessagesSuppressedEvent,
	IndiMessageReceivedEvent,
	IndiMessagesClientMessage,
	IndiMessagesHeader,
	IndiMessagesServerEvent,
	IndiMessagesSnapshotEvent,
	IndiMessagesStreamEvent,
	IndiMessagesSubscriptionErrorCode,
	IndiMessagesSubscriptionErrorEvent,
} from './indimessages'
export type { IndiBlobElement, IndiBlobProperty, IndiDriver, IndiLightElement, IndiLightProperty, IndiNumberElement, IndiNumberProperty, IndiProperty, IndiPropertyChangeKind, IndiPropertyType, IndiSwitchElement, IndiSwitchProperty, IndiTextElement, IndiTextProperty } from 'nebulosa/src/devices/indi/properties'
export type {
	MountCoordinate,
	MountGoToRequest,
	MountNudgeDirection,
	MountNudgeEvent,
	MountNudgePhase,
	MountNudgeRequest,
	MountNudgeSession,
	MountNudgeStartResponse,
	MountSiteRequest,
	MountSlewRateRequest,
	MountSlewRequest,
	MountSlewResponse,
	MountSyncRequest,
	MountTimeRequest,
	MountTrackingRequest,
	MountTrackModeRequest,
} from './mounts'
export type {
	MeridianAvailability,
	MeridianFlipErrorCode,
	MeridianFlipEvent,
	MeridianFlipKey,
	MeridianFlipMonitor,
	MeridianFlipSettings,
	MeridianFlipSettingsRequest,
	MeridianFlipSnapshot,
	MeridianFlipTransition,
	MeridianMechanicalAssessment,
	MeridianMonitorReason,
	MeridianMountView,
	MeridianTiming,
	MeridianTimingPhase,
	MeridianTimingQuality,
	MeridianTransitionKind,
} from './meridianflip'
export type { DomeSlaving, DomeSlavingEnableRequest, DomeSlavingEndReason, DomeSlavingEvent, DomeSlavingPhase, DomeSlavingSnapshot } from './domeslaving'
export type { DomeSlavingGeometry } from './domeslaving.policy'
export type { FocusCompensation, FocusCompensationEnableRequest, FocusCompensationEndReason, FocusCompensationEvent, FocusCompensationPhase, FocusCompensationSnapshot } from './focuscompensation'
export type { CompensationReference } from './focuscompensation.policy'
export type {
	SafetyAction,
	SafetyArm,
	SafetyArmRequest,
	SafetyDevices,
	SafetyErrorCode,
	SafetyEvent,
	SafetyPolicy,
	SafetyPolicyRequest,
	SafetyRestoringArm,
	SafetySnapshot,
	SafetySource,
	SafetySourceRef,
	SafetySourceType,
	SafetyStep,
	SafetyStepKind,
	SafetyStepState,
	SafetyTransition,
	SafetyTransitionKind,
} from './safety'
export type { SafetySourceReading, SafetyState } from './safety.policy'
export type { MountLimitsStoppedEvent } from './mountlimits'
export type { EnclosureDeclaration, MountLimitDeclaration } from './equipment'
export type { HorizonPoint } from './workspace'
export type {
	SequencerErrorCode,
	SequencerEvent,
	SequencerPlanDetail,
	SequencerPlanSaved,
	SequencerPlanSaveRequest,
	SequencerPlansSnapshot,
	SequencerProgressResetRefusal,
	SequencerProgressResetRequest,
	SequencerRunsSnapshot,
	SequencerRunStarted,
	SequencerStartRefusal,
	SequencerStopRequest,
	SequencerWindowsRequest,
} from './sequencer'
export type { SequencerAcknowledgement, SequencerIssue, SequencerIssueCode, SequencerRelations, SequencerStartRequest, SequencerValidationReport } from './sequencer.validation'
export type { SequencerInterval, SequencerMoonStretch, SequencerNightWindows, SequencerTargetNight } from './sequencer.windows'
export type { SequencerLogEntry, SequencerNoticeKind, SequencerRunEvent, SequencerRunLife, SequencerRunSnapshot } from './sequencer.runner'
export type { SequencerActionKind, SequencerForecast, SequencerForecastEvent, SequencerForecastTrigger, SequencerGuidingFacts, SequencerTimedAutoFocus } from './sequencer.policy'
export type {
	LocalTime,
	SequencerArrival,
	SequencerAutoFocusSettings,
	SequencerAutoFocusTriggers,
	SequencerBlock,
	SequencerCaptureSettings,
	SequencerCenteringSettings,
	SequencerDither,
	SequencerEnd,
	SequencerFilterExposure,
	SequencerFlatsFilter,
	SequencerGuidingSettings,
	SequencerOrdering,
	SequencerOrientation,
	SequencerPlan,
	SequencerPlanFile,
	SequencerPolicies,
	SequencerSettings,
	SequencerStart,
	SequencerTarget,
	SequencerTargetWindow,
	SequencerTriggers,
	SequencerWaitUntil,
} from './sequencer.plan'
export type { SequencerBlockProgress, SequencerFailure, SequencerFilterSummary, SequencerOpened, SequencerPlanSummary, SequencerProgressLoss, SequencerRunRecord, SequencerRunState, SequencerRunSummary, SequencerTargetOutcome, SequencerTargetSummary } from './sequencer.store'
export type { ProfileEquipmentRole, ProfileRoleResolution, ProfileSetupResolution } from './profilesetup'
export type { FramingCutoutErrorCode, FramingCutoutRequest } from './framings.hips'
export type { HipsSurveyCatalog } from './framings.surveys'
export type {
	Framing,
	FramingCamera,
	FramingCameraRole,
	FramingDocument,
	FramingDuplicateRequest,
	FramingErrorCode,
	FramingEvent,
	FramingField,
	FramingFieldRequest,
	FramingOptics,
	FramingOpticsSource,
	FramingSaveRequest,
	FramingSensor,
	FramingSetupOptics,
	FramingsSnapshot,
	FramingTelescope,
	FramingTelescopeSource,
} from './framings'
export type {
	Campaign,
	CampaignDecisionsRequest,
	CampaignDocument,
	CampaignEntry,
	CampaignErrorCode,
	CampaignEvent,
	CampaignFilterTotal,
	CampaignFrameDecision,
	CampaignFrameEntry,
	CampaignFramePage,
	CampaignFrameState,
	CampaignGoal,
	CampaignGoalProgress,
	CampaignMatchAim,
	CampaignMatchRequest,
	CampaignMatchResult,
	CampaignNight,
	CampaignPace,
	CampaignProgress,
	CampaignSaveRequest,
	CampaignStackRequest,
	CampaignStackResult,
	CampaignsSnapshot,
	CampaignSummary,
} from './campaigns'
export type { CampaignDecision, CampaignMembershipReason, CampaignOptics } from './campaigns.match'
export type { NightFrame, NightGoal, NightGroup, NightList, NightReport, NightReportErrorCode, NightRun, NightStatistic, NightSummary } from './nightreport'
export type { MountRemoteClient, MountRemoteControlEvent, MountRemoteErrorCode, MountRemoteKey, MountRemoteProtocol, MountRemoteServer, MountRemoteSnapshot, MountRemoteStartRequest } from './mountremotecontrol'
export type { ObservatoryCamera, ObservatoryCameraErrorCode, ObservatoryCameraEvent, ObservatoryCameraSaveRequest, ObservatoryCameraSecretKeyState, ObservatoryCameraStream, ObservatoryCameraStreamCode, ObservatoryCameraStreamState, ObservatoryCamerasSnapshot, RtspTransport } from './observatorycameras'
export type {
	ObservingCandidate,
	ObservingConstraints,
	ObservingDiscoveryPage,
	ObservingDiscoveryRequest,
	ObservingMinorBodyRefresh,
	ObservingMode,
	ObservingPlan,
	ObservingPlanDocument,
	ObservingPlanDuplicateRequest,
	ObservingPlanEvent,
	ObservingPlanItem,
	ObservingPlanItemPreview,
	ObservingPlanPreview,
	ObservingPlanPreviewRequest,
	ObservingPlanSaveRequest,
	ObservingPlansSnapshot,
	ObservingScheduleConflict,
	ObservingScheduleConflictCode,
	ObservingPlannerErrorCode,
	ObservingPlannerPresets,
	ObservingReasonCode,
	ObservingSample,
	ObservingScore,
	ObservingStatus,
	ObservingSummary,
	ObservingTargetRef,
	ObservingWindow,
	PlannerEphemerisProvenance,
	PlanningBodyCode,
	PlanningSite,
	ScheduleItemDiagnostics,
	ScheduleTotals,
	TargetAnalysis,
	TargetAnalysisRequest,
} from './observingplanner'
export type { GatewayCode, GatewayState, GatewayStatus, SourceCode } from './observatorycameras.gateway'
export type { SecretKeyStatus } from './secret'
export type { ForwardedNotification, NotificationForwardingErrorCode, NotificationForwardingSaveRequest, NotificationForwardingSettings } from './notifications.forwarding'
export type { WhepErrorCode } from './observatorycameras.whep'
export type { OperationDevice, OperationEvent, OperationKind, OperationProgress, OperationRecord, OperationState } from './operations'
export type { OperationHistoryPage, OperationRun, OperationRunDevice, OperationRunState } from './operationhistory'
export type {
	OrbitalMechanicsErrorCode,
	OrbitalMechanicsLimits,
	OrbitalMechanicsReference,
	OrbitCenterPayload,
	OrbitCompareNode,
	OrbitCompareRequest,
	OrbitCompareResponse,
	OrbitDefinitionPayload,
	OrbitElementsPayload,
	OrbitMarkerPayload,
	OrbitResolveRequest,
	OrbitResolveResponse,
	OrbitSolveRequest,
	OrbitSourcePayload,
	OrbitStateTable,
	OrbitSolveResponse,
	OrbitTrajectoryRequest,
	OrbitTrajectoryResponse,
	OrbitVector,
	OrbitWarning,
} from './orbitalmechanics'
export type { OrbitPreset, OrbitPresetSource } from './orbitalmechanics.presets'
export type { ClassicalElements, ConicClass, OrbitAngle, OrbitDiagnostics, ReferencePlane, UndefinedAngleReason } from 'nebulosa/src/astronomy/orbits/mechanics'
export type { ConicMarkerKind } from 'nebulosa/src/astronomy/orbits/sampling'
export type { RotatorMoveByRequest, RotatorMoveToRequest, RotatorReverseRequest, RotatorSyncRequest } from './rotators'
export type {
	SatelliteAutoDownloadRequest,
	SatelliteDetails,
	SatelliteElementSourceRequest,
	SatelliteEphemerisRequest,
	SatelliteEphemerisResponse,
	SatelliteErrorCode,
	SatelliteGroundTrackRequest,
	SatelliteGroundTrackResponse,
	SatelliteGroupStatus,
	SatelliteImportRequest,
	SatelliteImportResponse,
	SatellitePassesRequest,
	SatellitePassesResponse,
	SatellitePositionRequest,
	SatellitePositionResponse,
	SatelliteRefreshResponse,
	SatellitesChangedEvent,
	SatelliteSourcesSnapshot,
	SatelliteTrackEntry,
	SatelliteTracksRequest,
	SatelliteTracksResponse,
} from './satellites'
export type { RejectedRecord, SatelliteRecordError } from './satellites.elements'
export type {
	SpiceCatalogItem,
	SpiceCatalogSystem,
	SpiceKernelCoverage,
	SpiceKernelDetails,
	SpiceKernelDownloadRequest,
	SpiceKernelErrorCode,
	SpiceKernelEvent,
	SpiceKernelBatchBody,
	SpiceKernelBatchGenerateRequest,
	SpiceKernelGenerateRequest,
	SpiceKernelGenerationSource,
	SpiceElementList,
	SpiceElementsObject,
	SpiceElementsPreview,
	SpiceElementsIntegrateRequest,
	SpiceKernelImportResponse,
	SpiceKernelJob,
	SpiceKernelJobFailure,
	SpiceKernelJobKind,
	SpiceKernelJobState,
	SpiceKernelJobUnit,
	SpiceKernelLibrarySnapshot,
	SpiceKernelReadiness,
	SpiceKernelRecord,
	SpiceKernelSettingsRequest,
	SpiceKernelSourceKind,
	SpiceKernelState,
	SpiceKernelSummary,
	SpiceKernelUpdateRequest,
	SpiceSegmentRecord,
	SpiceBody,
	SpiceBodiesResponse,
	SpiceBodyInterval,
	SpiceBodyPreferenceRequest,
	SpiceBodySegment,
	SpiceChainLink,
	SpiceEvaluation,
	SpiceEvaluationMiss,
	SpiceEvaluationRequest,
	SpiceEvaluationResult,
	SpiceSegmentUsage,
	SpiceKernelSegment,
} from './spicekernels'
export type { SatelliteElementsRef, SatelliteEphemerisRow, SatelliteGroundTrack, SatelliteOrbitSummary, SatellitePassPoint, SatellitePassPrediction, SatellitePosition, SatelliteQuality, SatelliteQualityReason, SatelliteSuitability, SatelliteTrack, SatelliteVisiblePart } from './satellites.ephemeris'
export type { SatelliteCatalogMetadata, SatelliteElementKind, SatelliteObjectType, SatelliteProvider, SatelliteSearchPage, SatelliteSourceState, SatelliteSummary } from './satellites.store'
export type { SatelliteRefreshErrorCode } from './satellites.sync'
export type { PlanetaryFallbackReason, PlanetaryKernelReadiness, PlanetaryReadinessReport, PlanetarySourceErrorCode, PlanetarySourceMiss } from './planetary.source'
export type { KernelMoons, KernelMoonState, KernelOrbitRequest, MoonFacts, MoonOrbit, MoonOrbitOutline } from './planetary.moons'
export type { PlanetEventVisibility, PlanetNight, PlanetVisibilityStatus } from './planetary.visibility'
export type { PlanetaryEventsErrorCode, PlanetaryEventsSearch } from './planetaryevents'
export type {
	MeteorCatalogOrigin,
	MeteorCatalogSourceSummary,
	MeteorShowerActivityNow,
	MeteorShowerDetail,
	MeteorShowerListPage,
	MeteorNightShower,
	MeteorShowerListRequest,
	MeteorShowersCalendar,
	MeteorShowersCalendarEntry,
	MeteorShowersCalendarRequest,
	MeteorShowersChangedEvent,
	MeteorShowersErrorCode,
	MeteorShowersNight,
	MeteorShowerSort,
	MeteorShowersSources,
	MeteorShowerSummary,
	MeteorSkyRadiantsRequest,
	MeteorVisualSummary,
} from './meteorshowers'
export type {
	MeteorActivityCurve,
	MeteorActivityProfileCurve,
	MeteorActivityRequest,
	MeteorActivitySample,
	MeteorActivityState,
	MeteorIauOccurrence,
	MeteorModelledWindow,
	MeteorNightRanking,
	MeteorNightsRequest,
	MeteorRadiantPath,
	MeteorRadiantPathPoint,
	MeteorRadiantPathRequest,
	MeteorRankedNight,
	MeteorRateAssumptions,
	MeteorRateModel,
	MeteorNightSample,
	MeteorNoWindowReason,
	MeteorObservingNight,
	MeteorObservingRequest,
	MeteorObservingSupport,
	MeteorObservingWindow,
	MeteorRadiantDirection,
	MeteorShowerOccurrence,
	MeteorShowerStateEntry,
	MeteorShowerStates,
	MeteorShowerStatesRequest,
	MeteorSkyRadiant,
	MeteorSkyRadiants,
	MeteorVisualOccurrence,
} from './meteorshowers.astronomy'
export type { MeteorShowerActivity, MeteorShowerSolution, MeteorShowerStatus, MeteorSolarLongitudeInterval } from 'nebulosa/src/astronomy/meteors/types'
export type { MeteorShowerFilter, MeteorShowerGap, MeteorShowerIdentity, MeteorSolutionSelection } from './meteorshowers.catalog'
export type { MeteorCatalogFailureCode } from './meteorshowers.store'
export type { MeteorActivityProfileEntry, MeteorAnnualEvent, MeteorAnnualEventConfidence, MeteorAnnualEventKind, MeteorAnnualEventRelation, MeteorCalendarDay, MeteorPredictedZhr, MeteorDataBasis, MeteorVisualEntry, MeteorVisualSource, MeteorVisualSourceId } from './meteorshowers.visual'
export type {
	ClosestEarthApproachEvent,
	GreatestBrightnessEvent,
	GreatestElongationEvent,
	HalfIlluminationEvent,
	OppositionEvent,
	PlanetaryAppulseEvent,
	PlanetaryBodyCircumstances,
	PlanetaryConjunctionEvent,
	PlanetaryEvent,
	PlanetaryEventBody,
	PlanetaryEventKind,
	PlanetaryEventQuantity,
	PlanetaryEventsBodyOrigin,
	PlanetaryEventsConvention,
	PlanetaryEventSeries,
	PlanetaryEventSeriesCurve,
	PlanetaryEventSeriesRequest,
	PlanetaryEventsSearchRequest,
	PlanetaryEventsSignature,
	PlanetaryEventsSource,
	PlanetaryEventsSourceMiss,
	QuadratureEvent,
	SolarConjunctionEvent,
	StationEvent,
} from './planetaryevents.astronomy'
export type { PlanetaryAtEvent, PlanetaryBodyHorizontal, PlanetaryEventsVisibility, PlanetaryEventsVisibilityRequest, PlanetaryEventVisibility, PlanetaryObservingWindow, PlanetaryVisibilityEvent, PlanetaryVisibilityProfile, PlanetaryVisibilityReason, PlanetaryVisibilityStatus } from './planetaryevents.visibility'
export type { PlanetErrorCode } from './planets'
export type {
	AnalyticalPlanetSource,
	PlanetApparition,
	PlanetApparitionRequest,
	PlanetCentralMeridian,
	PlanetDisk,
	PlanetElongation,
	PlanetElongations,
	PlanetElongationsRequest,
	PlanetFallbackReason,
	PlanetFeatures,
	PlanetHeliacalPhase,
	PlanetInfo,
	PlanetLongitudeConvention,
	PlanetMoons,
	PlanetMoonState,
	PlanetScope,
	PlanetSignature,
	PlanetSiteNight,
	PlanetSource,
	PlanetSourceReport,
	PlanetSourceRequest,
	PlanetSpan,
	PlanetState,
	PlanetStateRequest,
	PlanetTrack,
	PlanetTrackMoon,
	PlanetTrackRequest,
	PlanetVisibilityPhaseKind,
	PlanetWindows,
	PlanetWindowsRequest,
	PlannerMoon,
	PlannerPlanet,
} from './planets.astronomy'
export type { SaturnErrorCode, SaturnEvents } from './saturn'
export type {
	SaturnElongation,
	SaturnElongations,
	SaturnElongationsRequest,
	SaturnFallbackReason,
	SaturnMoon,
	SaturnMoonsState,
	SaturnMoonState,
	SaturnRingEvent,
	SaturnRingModel,
	SaturnRings,
	SaturnRingTimeline,
	SaturnRingTimelineRequest,
	SaturnScope,
	SaturnShadow,
	SaturnSignature,
	SaturnSource,
	SaturnSourceMiss,
	SaturnSourceReport,
	SaturnSourceRequest,
	SaturnStateRequest,
	SaturnTrack,
	SaturnTrackMoon,
	SaturnTrackRequest,
} from './saturn.astronomy'
export type { SaturnEvent, SaturnEventContacts, SaturnEventKind, SaturnEventsRequest, SaturnEventVisibility, SaturnNight, SaturnVisibilityReason, SaturnVisibilityStatus } from './saturn.events'
export type { WheelFocusOffset, WheelMoveRequest, WheelNamesRequest } from './wheels'
export type { FilterFocusOffsets } from './focusoffsets'
export type { FocusOffsetCalibrationEvent, FocusOffsetCalibrationRequest, FocusOffsetCalibrationResult, FocusOffsetCalibrationRun, FocusOffsetCalibrationSession, FocusOffsetCalibrationSnapshot, FocusOffsetCalibrationStartResponse, FocusOffsetCalibrationState, FocusOffsetRunState } from './focusoffsetcalibration'
export type { StarAcceptance, StarDetectionErrorCode, StarDetectionEvent, StarDetectionJob, StarDetectionJobState, StarDetectionOrigin, StarDetectionRequest, StarDetectionResult, StarDetectionSettings, StarDetectionSnapshot, StarDetectionSummary, StarMeasurement } from './stars'
export type { TemperatureSource } from './temperature'
export type { TrainedFlat, TrainedFlatKey } from './trainedflats.store'
export type { StarProfileCut, StarProfileMeasured, StarProfileMeasurement, StarProfileNoStar, StarProfileNoStarReason, StarProfilePreview, StarProfileRequest, StarProfileResult } from './starprofile.analysis'
export type { StarProfileErrorCode } from './starprofile'
export type {
	AnnotationBodies,
	AnnotationBodyLayer,
	AnnotationBodySource,
	AnnotationCatalog,
	AnnotationCenter,
	AnnotationCounts,
	AnnotationErrorCode,
	AnnotationEvent,
	AnnotationField,
	AnnotationImageContext,
	AnnotationJob,
	AnnotationJobState,
	AnnotationKind,
	AnnotationLayer,
	AnnotationMotion,
	AnnotationObject,
	AnnotationObservation,
	AnnotationRequest,
	AnnotationResult,
	AnnotationSite,
	AnnotationSiteSource,
	AnnotationSnapshot,
	AnnotationSummary,
	AnnotationTimeOrigin,
	AnnotationWcs,
} from './annotations'
export type { SampleTileHeader } from './imagesamples'
export type { ImageStatisticsErrorCode, ImageStatisticsEvent, ImageStatisticsJob, ImageStatisticsJobState, ImageStatisticsReport, ImageStatisticsRequest, ImageStatisticsSnapshot, ImageStatisticsSummary, PlaneStatistics, StatisticsBackground, StatisticsHistogram, StatisticsNumericLimits } from './imagestatistics'
export type { StreakContextSources, StreakDetectionErrorCode, StreakDetectionEvent, StreakDetectionJob, StreakDetectionJobState, StreakDetectionRequest, StreakDetectionResult, StreakDetectionSnapshot, StreakDetectionSummary, StreakDetectorSettings } from './streaks'
export type { QuadIndexBand, QuadIndexBandItem, QuadIndexDownloadsEvent, QuadIndexDownloadsSnapshot, QuadIndexErrorCode, QuadIndexInstallState, QuadIndexJob, QuadIndexJobState, QuadIndexSource, QuadIndexSourceId } from './platesolving.downloads'
export type { PlateSolutions, PlateSolveErrorCode, PlateSolveJob, PlateSolveJobState, PlateSolveOrigin, PlateSolveOutcome, PlateSolveRequest, PlateSolveResult, PlateSolveSnapshot, PlateSolveStage, PlateSolveSummary, PlateSolvingEvent } from './platesolving'
export type { PlateSolveHint, PlateSolveHints, PlateSolveHintSource, PlateSolveStrategy, ResolvedPlateSolveHints } from './platesolving.hints'
export type { EphemerisAttempt, EphemerisHorizonsReason, EphemerisKernelReason, EphemerisKernelsUsed, EphemerisMode, EphemerisProvenance, EphemerisSkipReason, EphemerisSourceKind, EphemerisUnavailableCode } from './ephemeris.chain'
export type { SkyEvents, SkyObserver, SkyPosition, SkyPositionKernels, SkyPositionSource } from './sky/ephemeris'
export type { SolarActiveRegion, SunActiveRegionsErrorCode, SunActiveRegionsResponse } from './sky/activeregions'
export type { MoonAlmanacRequest, MoonAlmanacResponse, MoonApsisEvent, MoonAppearance, MoonPhaseEvent, MoonPhaseName, MoonPrincipalPhase, MoonSurfacePoint } from './sky/moon'
export type { LunarFeatureCategory, LunarFeatureRow, MoonFeatureCatalog, MoonFeatureCatalogSource } from './sky/moon.features'
export type { SunImageChannel, SunImageErrorCode, SunImageSize } from './sky/sdo'
export type { SolarAstronomicalNight, SolarDailyState, SolarSeasonEvent, SolarSeasonKind, SolarTwilightCrossings, SunAlmanacRequest, SunAlmanacResponse, SunEvent, SunEventKind, SunEventsRequest, SunEventsResponse, SunLocalDay, SunLocalNight, SunPhysicalData, TimeSpan } from './sky/sun'
export type {
	MinorBody,
	MinorBodyAlternateOrbit,
	MinorBodyDetails,
	MinorBodyDetailsResponse,
	MinorBodyDiscovery,
	MinorBodyOrbitDetails,
	MinorBodyParameter,
	MinorBodyPublishedValue,
	MinorBodyRadarObservation,
	MinorBodySatellite,
	MinorBodySearchResponse,
	MinorBodyVirtualImpactor,
	SkyBodiesRequest,
	SkyBodyPosition,
	SkyMinorBodiesRequest,
	SkyMinorBodyPosition,
	SkyNaturalSatellitePosition,
	SkyNaturalSatellitesRequest,
	SkyCatalogClass,
	SkyCatalogEntry,
	SkyCatalogObject,
	SkyCatalogPage,
	SkyCatalogQuery,
	SkyConstellation,
	SkyConstellations,
	SkyDeepSkyData,
	SkyObjectCategory,
	SkyObjectRef,
	SkyPositionRequest,
	SkyPositionResponse,
	SkySearchResult,
	SkyStarData,
	SolarSystemBodyCode,
} from './sky/types'
export type {
	Binning,
	DisplayDebayer,
	DisplayScnr,
	DisplaySettings,
	DisplayStretch,
	ImageAcquisition,
	ImageCapture,
	ImageErrorCode,
	ImageFormat,
	ImageInfo,
	ImageClaimRequest,
	ImageOpenRequest,
	ImageOrigin,
	ImageProperties,
	ImageProvenance,
	ImageRect,
	LiveStackingProvenance,
	LiveStackingProvenanceStack,
	RenderRequest,
	RenderResult,
	SampleConversion,
	SaveFormat,
	SaveRequest,
	SaveResult,
	Stretch,
} from './images'
export type {
	CohortTarget,
	ImageStackingErrorCode,
	ImageStackingEvent,
	ImageStackingSnapshot,
	LightMasterKind,
	StackingCohort,
	StackingCohortPatch,
	StackingCompositeDetail,
	StackingCompositeSummary,
	StackingCompositionIssue,
	StackingCompositionIssueCode,
	StackingCompositionValidation,
	StackingFilterGroup,
	StackingFinding,
	StackingFindingCode,
	StackingFindingSeverity,
	StackingFrameSummary,
	StackingImportCandidate,
	StackingImportCommit,
	StackingImportRequest,
	StackingJobState,
	StackingJobSummary,
	StackingMasterCandidate,
	StackingPreflight,
	StackingPreflightGroup,
	StackingProductDetail,
	StackingProductStatus,
	StackingProductSummary,
	StackingProjectDetail,
	StackingProjectSummary,
	StackingSourceDetail,
	StackingRunRequest,
	StackingSourcePatch,
	StackingValidation,
} from './imagestacking'
export type { IntegrationPlan } from './imagestacking.integration'
export type { StackingRole } from './imagestacking.sources'
export type {
	StackingCalibration,
	StackingCohortDecision,
	StackingComposite,
	StackingCompositeDiagnostics,
	StackingComposition,
	StackingCompositionLuminance,
	StackingCompositionSource,
	StackingFrameAnalysis,
	StackingFrameNormalization,
	StackingProduct,
	StackingProductDiagnostics,
	StackingProductSource,
	StackingProject,
	StackingProjectAnalysis,
	StackingRecipe,
	StackingRegistration,
	StackingSettings,
	StackingSourceSummary,
} from './imagestacking.store'
export type { JupiterErrorCode, JupiterGrsResponse } from './jupiter'
export type {
	JupiterDisk,
	JupiterEvent,
	JupiterEventContacts,
	JupiterEventKind,
	JupiterEvents,
	JupiterEventsRequest,
	JupiterEventVisibility,
	JupiterFallbackReason,
	JupiterGrsMarker,
	JupiterGrsQuality,
	JupiterGrsStatus,
	JupiterGrsTransit,
	JupiterKernelReadiness,
	JupiterMoonState,
	JupiterNight,
	JupiterSignature,
	JupiterSource,
	JupiterSourceMiss,
	JupiterSourceReport,
	JupiterSourceRequest,
	JupiterState,
	JupiterStateRequest,
	JupiterTrack,
	JupiterTrackMoon,
	JupiterTrackRequest,
	JupiterVisibilityReason,
	JupiterVisibilityStatus,
} from './jupiter.astronomy'
export type { JupiterGrsEvent, JupiterGrsModel, JupiterGrsSaveRequest, JupiterGrsSettings } from './jupiter.store'
export type {
	LiveCohortAcquisition,
	LiveSkipReason,
	LiveStackingCapture,
	LiveStackingCohort,
	LiveStackingCounters,
	LiveStackingErrorCode,
	LiveStackingEvent,
	LiveStackingFieldSummary,
	LiveStackingProductDetail,
	LiveStackingSession,
	LiveStackingSkips,
	LiveStackingSnapshot,
	LiveStackingStartRequest,
	LiveStackingState,
	LiveStackingView,
	LiveStackingViewTarget,
} from './livestacking'
export type { LiveCompositionSource, LiveExportTarget, LiveStackingComposition, LiveStackingRecipe } from './livestacking.engine'
export type { FrameMetricsCamera, FrameMetricsCounters, FrameMetricsEvent, FrameMetricsSample, FrameMetricsSnapshot } from './framemetrics'
export type { FrameMetrics } from './framemetrics.analysis'
export type { LiveCalibrationFallback, LiveFilterCalibration, LiveMasterKind, LiveStackingCalibration } from './livestacking.groups'
export type { LiveProductCohort, LiveStackingProduct } from './livestacking.store'
export type { DarvCaptureSettings, DarvEvent, DarvFinishRequest, DarvMeasurement, DarvMeasurementRequest, DarvMeasurementState, DarvMeasurementTrails, DarvRequest, DarvSession, DarvSessionState, DarvSessionSummary, DarvSnapshot, DarvStartResponse } from './darv'
export type { DarvErrorEstimate, DarvMeasurementResult, DarvMeasurementStatus, DarvTrail } from './darv.analysis'
export type {
	DarkLibraryWizardAttempt,
	DarkLibraryWizardCaptureSettings,
	DarkLibraryWizardContinueRequest,
	DarkLibraryWizardErrorCode,
	DarkLibraryWizardEvent,
	DarkLibraryWizardGroupRun,
	DarkLibraryWizardGroupState,
	DarkLibraryWizardPendingStep,
	DarkLibraryWizardRequest,
	DarkLibraryWizardSession,
	DarkLibraryWizardSessionSummary,
	DarkLibraryWizardSnapshot,
	DarkLibraryWizardStartResponse,
	DarkLibraryWizardState,
} from './darklibrarywizard'
export type {
	SensorCharacterizationCaptureSettings,
	SensorCharacterizationContinueRequest,
	SensorCharacterizationErrorCode,
	SensorCharacterizationEvent,
	SensorCharacterizationPendingStep,
	SensorCharacterizationRequest,
	SensorCharacterizationSessionSummary,
	SensorCharacterizationSnapshot,
	SensorCharacterizationStartResponse,
	SensorCharacterizationState,
	SensorFlatLevelRun,
	SensorGainSetting,
	SensorLightSource,
	SensorPointRun,
} from './sensorcharacterization'
export type { SensorCharacterizationRecord, SensorOperatingPointKey } from './sensorcharacterization.store'
export type { SensorCharacterization, SensorDiagnostic, SensorPlaneCharacterization } from 'nebulosa/src/imaging/analysis/sensor/characterization'
export type {
	MatchedFlatsAdmission,
	MatchedFlatsAdmitted,
	MatchedFlatsConfigurationRequest,
	MatchedFlatsConfigurationRun,
	MatchedFlatsConfigurationState,
	MatchedFlatsEvent,
	MatchedFlatsFilter,
	MatchedFlatsPlan,
	MatchedFlatsPlanConfiguration,
	MatchedFlatsPlanFilter,
	MatchedFlatsRequest,
	MatchedFlatsSessionSummary,
	MatchedFlatsSnapshot,
	MatchedFlatsStartResponse,
	MatchedFlatsState,
} from './matchedflats'
export type { LightConfiguration, LightConfigurationFilter } from './matchedflats.policy'
export type { FrameCaptureSettings, LightFrameRecord } from './captureframes'
export type { DarkFrameNote, DarkLightSuspicion, DarkPlaneMeasurement, DarkRejectionCode, DarkTemperatureTrace } from './darklibrarywizard.analysis'
export type { DarkFrameRecord, DarkFrameVerdict, DarkGroup, DarkGroupProgress, DarkPlanCapture, DarkProtection, DarkThermalPolicy } from './darklibrarywizard.plan'
export type {
	FlatWizardAdmission,
	FlatWizardAdmitted,
	FlatWizardAttempt,
	FlatWizardCaptureSettings,
	FlatWizardErrorCode,
	FlatWizardContinueRequest,
	FlatWizardEvent,
	FlatWizardFilter,
	FlatWizardFilterRun,
	FlatWizardFilterState,
	FlatWizardPendingStep,
	FlatWizardPlaneLevel,
	FlatWizardRequest,
	FlatWizardSearch,
	FlatWizardSequenceResult,
	FlatWizardSession,
	FlatWizardSessionSummary,
	FlatWizardSnapshot,
	FlatWizardStartResponse,
	FlatWizardState,
	FlatWizardTrainedValues,
	FlatWizardVerdict,
} from './flatwizard'
export type {
	GuidingCalibrationCandidates,
	GuidingCalibrationList,
	GuidingCalibrationPatch,
	GuidingCalibrationPolicy,
	GuidingCalibrationFailureSummary,
	GuidingCalibrationProgress,
	GuidingCalibrationSummary,
	GuidingCameraSettings,
	GuidingClientSettings,
	GuidingCommand,
	GuidingCommandAccepted,
	GuidingCommandStatus,
	GuidingDarkCalibration,
	GuidingDarkCandidates,
	GuidingDarkChange,
	GuidingDarkRequest,
	GuidingDitherRequest,
	GuidingEventRecord,
	GuidingExposureRequest,
	GuidingFrameOverlay,
	GuidingMountContext,
	GuidingErrorCode,
	GuidingPage,
	GuidingPauseRequest,
	GuidingRestoreCalibrationRequest,
	GuidingResumeRequest,
	GuidingRms,
	GuidingServerEvent,
	GuidingSessionCalibration,
	GuidingSessionSummary,
	GuidingSnapshot,
	GuidingStartGuidingRequest,
	GuidingStartRequest,
	GuidingStartResponse,
	GuidingTargetRequest,
	GuidingTelemetryAxis,
	GuidingTelemetryPhase,
	GuidingTelemetrySample,
} from './guiding'
export type { GuidingCalibrationCandidate, GuidingCalibrationEntry, GuidingCalibrationEvidence, GuidingCalibrationRejection, StoredGuidingCalibration } from './guidingcalibration'
export type { GuidingCalibrationHeader } from './guidingcalibration.store'
export type { GuidingWatchdogCriterion, GuidingWatchdogCriterionState, GuidingWatchdogStatus, GuidingWatchdogThresholds, GuidingWatchdogUnknown } from './guidingwatchdog'
export type { PointingErrorCode, PointingFitModelRequest, PointingFitState, PointingModelDetail, PointingModelEvent, PointingModelPatch, PointingModelsSnapshot } from './mountpointing'
export type { PointingFitStrategy, PointingGate, PointingOfflineMetrics, PointingSampleResidual } from './mountpointing.fit'
export type { CorrectionRefusal, PointingActivateRequest, PointingActivation, PointingActivationEvent, PointingActivationsSnapshot, PointingCorrectionAudit } from './mountpointing.corrections'
export type { EquatorialPosition, PointingSite } from './mountpointing.frames'
export type {
	MountPointingVerifyRequest,
	MountPointingCaptureSettings,
	MountPointingEvent,
	MountPointingPlanPreviewRequest,
	MountPointingPlanRequest,
	MountPointingRequest,
	MountPointingSessionSummary,
	MountPointingSnapshot,
	MountPointingStartResponse,
	MountPointingState,
	MountPointingStep,
} from './mountpointing.sessions'
export type { PointingAcquisitionState, PointingModelExport, PointingModelFile, PointingModelSummary, PointingMountIdentity, PointingOpticsFingerprint, PointingPlanRecord, PointingRevision, PointingSampleRecord, PointingVerification } from './mountpointing.store'
export type { TppaAlignment, TppaAltitudeCorrection, TppaAttempt, TppaAzimuthCorrection, TppaCaptureSettings, TppaEvent, TppaGeometry, TppaOverlay, TppaPoint, TppaRequest, TppaSession, TppaSessionSummary, TppaSnapshot, TppaStartResponse, TppaState } from './tppa'
export type { DarkEvidence, DarkRejection } from './calibrationdark'
export type {
	IPolarAltitudeCorrection,
	IPolarAttempt,
	IPolarAzimuthCorrection,
	IPolarCalibrationSummary,
	IPolarCaptureSettings,
	IPolarDarkCode,
	IPolarDarkRequest,
	IPolarDarkState,
	IPolarDarkStatus,
	IPolarErrorCode,
	IPolarEvent,
	IPolarMeasurementSummary,
	IPolarOverlay,
	IPolarPose,
	IPolarRejectionSummary,
	IPolarRequest,
	IPolarSession,
	IPolarSessionSummary,
	IPolarSite,
	IPolarSnapshot,
	IPolarStartResponse,
	IPolarState,
} from './ipolar'
export type {
	TargetCenteringAttempt,
	TargetCenteringCaptureSettings,
	TargetCenteringEvent,
	TargetCenteringFilterChange,
	TargetCenteringGuidingRestoration,
	TargetCenteringMode,
	TargetCenteringOutcome,
	TargetCenteringRefusal,
	TargetCenteringRequest,
	TargetCenteringSenseSource,
	TargetCenteringSession,
	TargetCenteringSessionSummary,
	TargetCenteringSnapshot,
	TargetCenteringSolveFilter,
	TargetCenteringStartResponse,
	TargetCenteringState,
	TargetCenteringStep,
	TargetCenteringTarget,
} from './targetcentering'
export type { GuidingProfileCut, GuidingStarProfile } from './guidingprofile'
export type { NotificationCreatedEvent, NotificationDismissedEvent, NotificationEvent, NotificationIdsRequest, NotificationReadEvent, NotificationRecord, NotificationSnapshot } from './notifications'
export type { NotificationCameraTool, NotificationLevel, NotificationSource, NotificationTarget } from './notifications.rules'
export type { ClientMessage, ServerEvent } from './websocket'
export type {
	DeviceResolution,
	DeviceResolutionStatus,
	Equipment,
	EquipmentBindRequest,
	EquipmentCreateFields,
	EquipmentCreateRequest,
	EquipmentErrorCode,
	EquipmentEvent,
	EquipmentFields,
	EquipmentIdentity,
	EquipmentKind,
	EquipmentMergeRequest,
	EquipmentProfileRequest,
	EquipmentSaveRequest,
	EquipmentSiteSyncRequest,
	EquipmentSensor,
	EquipmentSnapshot,
	EquipmentUnlinkRequest,
	EquipmentUsage,
	MountSiteSyncSetting,
} from './equipment'
export type { CameraModel, CameraModelCatalog, TelescopeModel, TelescopeModelCatalog } from './equipmentcatalog.models'
export type {
	ObservingSite,
	ObservingSiteSaveRequest,
	ProfileCameraForm,
	ProfilePreferenceKey,
	ProfileRecord,
	ProfileSaveRequest,
	SavedConnection,
	SavedConnectionSaveRequest,
	WorkspaceAssignment,
	WorkspaceErrorCode,
	WorkspaceEvent,
	WorkspaceMountBinding,
	WorkspaceSnapshot,
	WorkspaceValue,
	WorkspaceValueSaveRequest,
} from './workspace'
export { closeSockets } from './websocket'
export { websocket }

// Whether the operational database is locked against every other process while the server runs: in production only,
// so a second server on the same data directory is refused, while in development a database browser can read and write it
// beside the server.
const EXCLUSIVE_DATABASE = process.env.NODE_ENV === 'production'

// Operational database of the server, opened by the app before it serves; a test that only imports this module opens
// nothing.
const database = new AppDatabase(DEFAULT_DATABASE_FILE, EXCLUSIVE_DATABASE)

// Online services the server queries, each asked at its custom URL or else its built-in hosts in turn; every request
// of an online service goes through it.
const onlineServices = new OnlineServices(database, broadcast)

// Every request of the process to JPL goes through the online services, so their custom URLs are honored.
ssdRequests.useOnline(onlineServices.request)

// Saved connections, observing sites, and profiles of the operators, shared by every tab and browser; the observatory
// cameras of a deleted site become shared by every site, and the inventory follows the equipment a profile uses, which
// its equipment setups and its removal change.
const workspace = new Workspace(database, (event) => {
	broadcast(event)
	if (event.type === 'observingSite:removed') {
		observatoryCameras.siteRemoved(event.id)
		equipment.siteRemoved(event.id)
	}
	if (event.type === 'profile:removed') equipment.profileChanged(event.id)
	else if (event.type === 'profile:updated') equipment.profileChanged(event.profile.id)
})

// Inventory of the physical devices, shared by every profile, which each list the equipment they use, and the resolution
// of every device of the open connections to its equipment, the identity every persisted record refers to. A deleted
// equipment is forgotten by the captured frames, the cameras of the captured frames follow the devices their equipment
// resolves to, the profiles a deletion or a merge changed are published again, a device in conflict is blocked at the
// arbiter (duplicates), and the notifications hear of it.
const equipment = new EquipmentRegistry(database, {
	device: ({ connectionId, deviceId }) => connections.devices.get(connections.client(connectionId), deviceId),
	connection: (connectionId) => connections.status(connectionId),
	connectionDevices: (connectionId) => {
		const client = connections.client(connectionId)
		return client ? connections.devices.list(client).flatMap(({ id }) => connections.devices.get(client, id) ?? []) : []
	},
	listener: (event) => {
		broadcast(event)
		duplicates.consume(event)
		notifications.consume(event)
		// A device that resolves may be what a restored arm of Safety waits for, or a mount the site sync waits for.
		if (event.type === 'equipment:resolved') {
			safety.consume(event)
			mountSiteSync.consume(event)
		}
		if (event.type === 'equipment:removed') {
			captureFrames.equipmentRemoved(event.id, event.mergedInto)
			campaigns.equipmentRemoved()
		}
		if (event.type === 'equipment:resolved' || event.type === 'equipment:released') captureFrames.equipmentChanged()
	},
	profilesChanged: (ids) => workspace.publishProfiles(ids),
})
connections.devices.identify(equipment)
connections.listen((event) => equipment.deviceChanged(event))

// What the resolution of a profile's setup reads: the open connection of a saved connection, which is the connection of
// its endpoint, and where each equipment is present or was last seen.
const profileSetupSources: ProfileSetupSources = {
	openConnection: (savedConnectionId) => {
		const saved = workspace.connection(savedConnectionId)
		const id = saved && connectionId(savedConnectRequest(savedConnectionId, saved))
		return id !== undefined && connections.status(id) ? id : undefined
	},
	presence: (equipmentId, type, connectionIds) => equipment.presence(equipmentId, type, connectionIds),
	lastSavedConnection: (equipmentId) => equipment.lastSavedConnection(equipmentId),
}

// Equipment a device of an open connection resolves to, or undefined.
function deviceEquipment(connectionId: string, deviceId: string) {
	return equipment.resolvedEquipment({ connectionId, deviceId })
}

// Equipment a device of an open connection resolves to, or claims while another device holds it, or undefined.
function claimedEquipment(connectionId: string, deviceId: string) {
	const device = connections.devices.get(connections.client(connectionId), deviceId)
	return device && equipment.claimedEquipmentOf(device, connectionId)
}

// What the guard of a connection close or a device disconnection reads, built when asked since the services it reads are
// created after the routes that ask it.
function guardSources(): ConnectionGuardSources {
	return { devices: connections.devices, client: (connectionId) => connections.client(connectionId), operations, safety, domeSlaving, focusCompensation, meridianFlip, mountRemoteControl, deviceName, claimedEquipment, holderConnection: (equipmentId) => equipment.holderConnection(equipmentId) }
}

// Name of a device of an open connection, or undefined: the name of its equipment, else the name its driver reports.
function deviceName(connectionId: string, deviceId: string) {
	const equipmentId = deviceEquipment(connectionId, deviceId)
	return (equipmentId !== undefined ? equipment.equipmentName(equipmentId) : undefined) ?? connections.devices.get(connections.client(connectionId), deviceId)?.name
}

// History of the notifications in memory, created from the events of the connections, the operations, and the sessions;
// its own events are broadcast directly, so they are never classified again.
const notifications = new NotificationService(
	(event) => {
		broadcast(event)
		notificationForwarder.consume(event)
	},
	{ classifier: new NotificationClassifier(deviceName) },
)

// Forwarding of the notifications to a webhook, whose URL is encrypted with the key of NEBULOSA_NOTIFICATION_SECRET_KEY,
// else of the operating system's credential storage.
const notificationForwarder = new NotificationForwarder(database, new MasterSecretKey(NOTIFICATION_SECRET_KEY_VARIABLE, process.env[NOTIFICATION_SECRET_KEY_VARIABLE], systemSecretStorage('notification-forwarding', DEFAULT_DATABASE_FILE), 'the first URL saved makes one'))

// History of the device operations: when each one started and how it ended.
const operationHistory = new OperationRecorder(database, deviceName, Date.now, deviceEquipment)

// Fan-out of the events of the connections, the operations, and the sessions: the broadcast first, then the operation
// history and the notification history, so a tab sees a change before the notification about it; a service of the process
// observing the others subscribes after them.
const events = new ServerEventDispatcher()
events.subscribe(broadcast)
events.subscribe((event) => operationHistory.consume(event))
events.subscribe((event) => notifications.consume(event))

// Publishes an event of the connections, the operations, or the sessions to every subscriber of events.
function publish(event: ServerEvent) {
	events.publish(event)
}

connections.listen(publish)

// Device operations of the process, published to every tab.
const operations = new OperationRegistry(connections.devices, publish)

// Saved connections open now, opened again when the server starts, and the armed observatories Safety restores.
const openConnectionStore = new SqliteOpenConnectionStore(database)
const safetyArmStore = new SqliteSafetyArmStore(database)

// Block of the devices reached through a second connection while another one holds their equipment.
const duplicates = new DuplicateDevices(operations.arbiter)

// Pointing models in force on the mounts of the open connections, which suspend when a mount stops matching them.
const corrections = new MountCorrections(connections.devices.mounts, (event) => publish(event), spiceKernels)

// Interlocks on the dome, mount, and INDI property commands: the roll-off roof declared on the equipment of a dome, always,
// and the weather of an armed Safety, bound to it once it exists, since it commands them.
const safetyInterlocks = new SafetyInterlocks(connections.devices, (id) => connections.client(id), equipment)

// Limits of the mounts of the open connections, declared on their equipment and at the horizon of the saved site each
// reports, held before every slew, with the watcher that stops tracking at them.
const mountLimits = new MountLimits(
	connections.devices,
	(id) => connections.client(id),
	equipment,
	() => workspace.sites(),
	operations,
	publish,
)
events.subscribe((event) => mountLimits.consume(event))

// Mount commands and nudge sessions over the devices of the open connections, whose GoTos a model in force corrects.
const mounts = new MountCommands(connections.devices, (id) => connections.client(id), skyLocator, operations, broadcast, undefined, corrections, safetyInterlocks, mountLimits)

// Site and clock sent to a mount when it connects, for the mounts whose equipment the operator turned it on for, through
// the mount commands; its outcomes are published, and the notifications warn of the failed ones.
const mountSiteSync = new MountSiteSync({
	mount: (connectionId, deviceId) => findDevice({ devices: connections.devices, client: (id) => connections.client(id) }, connectionId, 'mount', deviceId),
	equipmentOf: (connectionId, deviceId) => equipment.resolvedEquipment({ connectionId, deviceId }),
	settingOf: (id) => equipment.siteSyncOf(id),
	site: (id) => workspace.site(id),
	available: (mount) => operations.available(mount),
	setSite: (connectionId, deviceId, request) => mounts.setSite(connectionId, deviceId, request),
	setTime: (connectionId, deviceId, request) => mounts.setTime(connectionId, deviceId, request),
	publish,
})
events.subscribe((event) => mountSiteSync.consume(event))

// LX200 and Stellarium listeners exposing the mounts of the open connections to planetarium programs, commanding them
// through the shared commander of the mount commands; a listener stops with its mount or connection.
const mountRemoteControl = new MountRemoteControlService(connections.devices, (id) => connections.client(id), mounts, operations, broadcast)
connections.listen((event) => mountRemoteControl.deviceChanged(event))

// Meridian Flip Monitors of the mounts of the open connections: they observe the mount telemetry and the motion
// operations through the dispatcher, after its other subscribers, and command nothing.
const meridianFlip = new MeridianFlipService(connections.devices, (id) => connections.client(id), operations, publish)
events.subscribe((event) => meridianFlip.consume(event))

// Pulse guiding of the guide outputs of the open connections.
const guideOutputs = new GuideOutputCommands(connections.devices, (id) => connections.client(id), operations)

// Focuser, filter wheel, and rotator commands over the devices of the open connections; focuser moves apply the
// backlash compensation saved for each focuser.
const focusers = new FocuserCommands(connections.devices, (id) => connections.client(id), operations, new FocuserBacklashStore(database), broadcast, equipment)
const wheels = new WheelCommands(connections.devices, (id) => connections.client(id), operations, focusers)
const rotators = new RotatorCommands(connections.devices, (id) => connections.client(id), operations)

// Rotation senses of the camera rotators that Target Centering and guiding learn, kept for the next session.
const rotatorSenses = new RotatorSenseStore(
	database,
	deviceEquipmentLookup(equipment, (device) => connections.devices.connectionOf(device)),
)

// Cover, flat panel, and dew heater commands over the devices of the open connections.
const covers = new CoverCommands(connections.devices, (id) => connections.client(id), operations)
const flatPanels = new FlatPanelCommands(connections.devices, (id) => connections.client(id), operations)
const dewHeaters = new DewHeaterCommands(connections.devices, (id) => connections.client(id), operations)

// Weather station commands over the devices of the open connections.
const weather = new WeatherCommands(connections.devices, (id) => connections.client(id), operations)

// Dome commands and manual rotation sessions over the devices of the open connections.
const domes = new DomeCommands(connections.devices, (id) => connections.client(id), operations, broadcast, undefined, safetyInterlocks)

// Cooling of the cameras of the open connections, arbitrated against their captures.
const cameras = new CameraCommands(connections.devices, (id) => connections.client(id), operations)

// Cooling ramps, stabilization, and warm-ups of the cameras of the open connections, with the commander of the camera
// commands, used by the Dark Library Wizard to cool the camera it holds.
const cameraCooling = new CameraCooling(connections.devices, (id) => connections.client(id), operations, cameras.commander)

// Directory and property streams of the INDI devices of the open connections; a stream reaches only the
// sockets that subscribed to it.
const indi = new IndiPropertyService(
	connections.devices,
	(id) => connections.client(id),
	operations,
	broadcast,
	undefined,
	corrections,
	safetyInterlocks,
	(id, deviceId) => deviceDependents(id, deviceId, guardSources()),
)
listenSockets(indi)

// The <message> elements of the INDI servers of the open connections: a global one becomes a notification through
// the server events, a device one is kept for the Messages view of that device and streamed only to the sockets
// that subscribed to it; a connection that closes drops what it kept.
const indiMessages = new IndiMessageService(connections.devices, (id) => connections.client(id), publish)
listenSockets(indiMessages)
connections.listen((event) => indiMessages.connectionChanged(event))

// Settings of the external programs and data, read by the services that use them; a change of MediaMTX restarts the
// gateway of the observatory cameras, and one of the built-in solver tells the index downloads whether their folder is
// searched.
const externalTools = new ExternalToolsStore(database, (event) => {
	broadcast(event)
	observatoryCameras.externalToolChanged(event)
	if (event.tool.id === 'nebulosa') void quadIndexes.changed().catch((error: unknown) => console.error('The quad index downloads could not be published', error))
})

// Downloadable quad index bands of the built-in solver, installed into its default index folder.
// A band installed or removed makes the next solves of the built-in solver search again, and checks its saved settings
// again so its state no longer reports the index files found before.
const quadIndexes = new QuadIndexDownloads(DEFAULT_QUAD_INDEX_DIRECTORY, { indexDirectory: async () => (await externalTools.get('nebulosa')).config.indexDirectory }, broadcast, {
	onIndexesChanged: () => {
		plateSolving.indexesChanged()
		void externalTools
			.get('nebulosa')
			.then(({ config }) => externalTools.check('nebulosa', config))
			.catch((error: unknown) => console.error('The built-in solver could not be checked', error))
	},
})

// IP cameras watching the observatory, relayed to the browsers by the MediaMTX gateway set in External Tools; their
// addresses are encrypted with the key of NEBULOSA_CAMERA_SECRET_KEY, else of the operating system's credential storage.
const observatoryCameras = new ObservatoryCameraService(
	new ObservatoryCameraStore(database),
	new MasterSecretKey(CAMERA_SECRET_KEY_VARIABLE, process.env[CAMERA_SECRET_KEY_VARIABLE], systemSecretStorage(CAMERA_SECRET_PURPOSE, DEFAULT_DATABASE_FILE), 'the first camera saved makes one'),
	async () => {
		const tool = await externalTools.resolve('mediamtx')
		return tool && { executable: tool.executable, timeout: tool.timeout }
	},
	broadcast,
)

// Star detection of the image documents, shared by the Images workspace and the captures.
const stars = new StarDetectionService(images, broadcast)
const plateSolving = new PlateSolvingService(images, externalTools, broadcast)

// Measurements of the stars a person points at in the image documents.
const starProfiles = new StarProfileService(images)

// Streak detection of the image documents, classified with the solutions and stars already found for each image.
const streaks = new StreakDetectionService(images, plateSolving, stars, broadcast)

// Histogram and statistics of the original samples of the image documents, scanned on the image worker.
const imageStatistics = new ImageStatisticsService(images, broadcast)

// Index of the captured frames of every camera, holding their documents for the Images workspace; the leases of a tab
// follow its event sockets, and cameras are republished when their connection state changes.
const captureFrames = new CaptureFrameRegistry(
	images,
	(event) => {
		broadcast(event)
		campaigns.frameChanged(event)
	},
	{
		database,
		connected: (connectionId, deviceId) => {
			const client = connections.client(connectionId)
			return !!client && !!connections.devices.camera(client, deviceId)?.connected
		},
		equipment,
	},
)
connections.listen((event) => captureFrames.deviceChanged(event))

// Campaigns, the fields an operator accumulates integration on, as views over the saved frames of their cameras, followed
// through the events of the registry; their events go through the dispatcher, so a goal reached becomes a notification.
const campaigns = new CampaignService({
	store: new CampaignStore(database),
	frames: captureFrames,
	stacking: {
		create: async (name) => (await imageStacking.createProject({ name })).projectId,
		sources: (projectId) => imageStacking.projectSourcePaths(projectId),
		import: (projectId, paths) => imageStacking.startImport(projectId, { paths, recursive: false }),
	},
	listener: publish,
})
listenClients(captureFrames)
listenClients(images)

// The Calibration Library, single owner of the calibration frames and masters, which needs no connection and holds no
// device; its automatic masters wait for the camera operations, and the guiding sessions read its master darks too.
const calibrationLibrary = new CalibrationLibrary(new CalibrationLibraryStore(database), publish, () => operations.running().some(({ kind }) => kind.startsWith('camera.')))

// Guiding sessions of the guide cameras of the open connections, dispatching their pulses through the commander of the
// guide output commands and previewing their frames in the image store and the capture frame registry.
const guiding = new GuidingSessions(connections.devices, (id) => connections.client(id), operations, guideOutputs.commander, images, captureFrames, new GuidingCalibrationStore(database), calibrationLibrary, publish, equipment, rotators, rotatorSenses)

// Safety of the observatories: arms watching their safety sources and the ordered shutdown of the devices they guard, which stops the
// guiding sessions on them and commands the mount, dome, cover, and camera cooling services.
const safety = new SafetyService(connections.devices, (id) => connections.client(id), operations, { mounts, domes, covers, cooling: cameraCooling, guiding }, safetyInterlocks, publish, DEFAULT_SAFETY_OPTIONS, safetyArmStore)
events.subscribe((event) => safety.consume(event))
safetyInterlocks.bind(safety)

// Automatic dithering of the camera captures, commanded to the guiding sessions, or moving the mounts with the commanders of
// the mount and guide output commands, refusing a GoTo dither the Meridian Flip Monitor or the geometry says could flip.
const dithering = new CaptureDithering(connections.devices, (id) => connections.client(id), operations, guiding, { mount: mounts.commander, guideOutput: guideOutputs.commander }, meridianFlip, undefined, mountLimits)

// Dark filters of the camera captures, moving the wheels with the commander of the wheel commands.
const darkFilters = new CaptureDarkFilters(connections.devices, (id) => connections.client(id), operations, wheels.commander)

// Filters of the camera captures, changed to with the filter changer of the wheel commands and its focus offsets.
const captureFilters = new CaptureFilters(connections.devices, (id) => connections.client(id), operations, wheels.changer)

// Camera captures over the devices of the open connections, their frames entering the image store, dithering between
// their frames, changing to the filter or blocking the light with the dark filter when their request asks for it, and
// failing a LIGHT capture whose mount the Mount Limits stopped.
const captures = new CameraCaptures(connections.devices, (id) => connections.client(id), operations, images, captureFrames, publish, undefined, dithering, darkFilters, mountLimits, captureFilters)

// Dome slaving by Nebulosa: the domes turned with their mounts, which hold every frame of the cameras they gate, whatever
// tool takes it, until the slit is on the telescope.
const domeSlaving = new DomeSlavingService(connections.devices, (id) => connections.client(id), operations, publish)
events.subscribe((event) => domeSlaving.consume(event))
captures.gateFrames((camera, _, signal) => domeSlaving.gate(camera, signal))

// Temperature compensation by Nebulosa: the focusers moved as the temperature changes, before the frames of the cameras
// they follow, once the dome is ready.
const focusCompensation = new FocusCompensationService(connections.devices, (id) => connections.client(id), operations, focusers, publish)
events.subscribe((event) => focusCompensation.consume(event))
captures.gateFrames((camera) => focusCompensation.gate(camera))

// Auto Focus sessions of the cameras of the open connections, taking their frames with the capturer of the captures,
// moving the focusers with their backlash compensation, and changing to and from a focus filter through the wheel commands,
// saving every run that completed or failed in the Auto Focus history by the equipment of its focuser.
const autoFocus = new AutoFocusSessions(connections.devices, (id) => connections.client(id), operations, captures.capturer, focusers.mover, wheels.changer, images, captureFrames, stars, publish, undefined, { store: new AutoFocusHistoryStore(database), equipment })

// TPPA sessions of the cameras of the open connections, rotating the mounts with the commander of the mount commands,
// taking their frames with the capturer of the captures, and solving them with the plate solving service.
const tppa = new TppaSessions(connections.devices, (id) => connections.client(id), operations, mounts.commander, captures.capturer, images, captureFrames, plateSolving, publish)

// iPolar sessions of the cameras of the open connections, rotating the mounts in automatic mode with the commander of
// the mount commands, taking their frames with the capturer of the captures, and solving them with the plate solving service,
// less the master dark of the Calibration Library a session pinned.
const ipolar = new IPolarSessions(connections.devices, (id) => connections.client(id), operations, mounts.commander, captures.capturer, images, captureFrames, plateSolving, calibrationLibrary, publish, undefined, equipment, spiceKernels)

// Fits the pointing models on a worker of its own.
const pointingModelFitter = new PointingModelFitter()

// Mount pointing models, persisted under the home of the server and fitted on a worker of their own.
const pointingModels = new PointingModels(new PointingModelStore(database), pointingModelFitter, publish)

// Mount pointing sessions of the cameras of the open connections, slewing the mounts with the commander of the mount
// commands, so no model corrects them, taking their frames with the capturer of the captures, and solving them with the
// plate solving service.
const mountPointing = new MountPointingSessions(connections.devices, (id) => connections.client(id), operations, mounts.commander, captures.capturer, images, captureFrames, plateSolving, pointingModels, publish, undefined, spiceKernels, equipment, mountLimits)

// Activation of the models: the checks of the moment, and the routes of the models in force.
const pointingActivations = new PointingActivations(connections.devices, (id) => connections.client(id), corrections, pointingModels, operations, equipment)

// Analyzes the DARV frames on a worker of its own.
const darvAnalyzer = new DarvAnalyzer(images)

// DARV sessions of the cameras of the open connections, moving the mounts with the commander of the mount commands,
// taking their frames with the capturer of the captures, and analyzing them on a worker of their own.
const darv = new DarvSessions(
	connections.devices,
	(id) => connections.client(id),
	operations,
	mounts.commander,
	captures.capturer,
	images,
	captureFrames,
	darvAnalyzer,
	publish,
	undefined,
	(camera) => {
		const id = equipment.resolvedEquipment(camera)
		return id === undefined ? undefined : equipment.equipmentSensor(id)?.pixelSize
	},
)

// Projects of light frames for Image Stacking, which need no connection and hold no device. Imports never read the
// directories of Nebulosa: its stacks and the Calibration Library.
const imageStacking = new ImageStacking(new ImageStackingStore(database), publish, calibrationLibrary, [DEFAULT_IMAGE_STACKING_DIRECTORY, DEFAULT_CALIBRATION_LIBRARY_DIRECTORY], undefined, undefined, undefined, captureFrames)

// Live Stacking sessions of the cameras of the open connections, fed every light frame of their captures by the capture
// service, calibrated with the masters of the Calibration Library, and integrated on a worker of their own per session.
const liveStacking = new LiveStacking(captures, connections.devices, (id) => connections.client(id), calibrationLibrary, images, new LiveStackingStore(database), publish, { equipment })

// Frame Metrics of the light frames of the captures that ask for them, measured on workers of its own, or by Live Stacking
// for a frame it takes without masters, and recorded with their frames.
const frameMetrics = new FrameMetricsService(captures, captureFrames, publish, new FrameMetricsAnalyzer(), liveStacking)

// Measures Flat Wizard frames in DN on a worker of its own.
const flatWizardAnalyzer = new FlatWizardAnalyzer()

// Flat Wizard sessions of the cameras of the open connections, taking their frames with the capturer of the captures,
// changing the filters with their focus offsets through the wheel commands, driving the panels, and closing and opening
// the covers with the commanders of their commands, previewing and recording the frames in the capture frame registry,
// and measuring them in DN on a worker of their own.
const flatWizard = new FlatWizardSessions(
	connections.devices,
	(id) => connections.client(id),
	operations,
	captures.capturer,
	wheels.changer,
	flatPanels.commander,
	covers.commander,
	images,
	captureFrames,
	flatWizardAnalyzer,
	publish,
	undefined,
	(frame) => void calibrationLibrary.registerFlat(frame).catch((error: unknown) => console.error('A flat could not be registered', error)),
	(ended) => void calibrationLibrary.flatSessionEnded(ended).catch((error: unknown) => console.error('The calibration library could not build the flats of a session', error)),
	equipment,
	new TrainedFlatStore(database),
)

// Flats matched to the lights of the cameras of the open connections: the configurations of their saved lights, each taken
// by a Flat Wizard session under one reservation, the rotator turned back to the angle of its lights first.
const matchedFlats = new MatchedFlatsSessions(connections.devices, (id) => connections.client(id), operations, captureFrames, calibrationLibrary, flatWizard, rotators.commander, equipment, publish)

// Dark Library Wizard sessions of the cameras of the open connections, taking their frames with the capturer of the
// captures, cooling the cameras through Camera Cooling, moving the wheels, and driving the panels and covers with the commanders of their
// commands, measuring their frames in DN on a worker of their own, and handing the darks they publish to the Calibration Library.
const darkLibraryWizardAnalyzer = new DarkLibraryWizardAnalyzer()

const darkLibraryWizard = new DarkLibraryWizardSessions(
	connections.devices,
	(id) => connections.client(id),
	operations,
	captures.capturer,
	cameraCooling,
	wheels.commander,
	flatPanels.commander,
	covers.commander,
	images,
	captureFrames,
	darkLibraryWizardAnalyzer,
	publish,
	undefined,
	(frame) => void calibrationLibrary.registerDark(frame).catch((error: unknown) => console.error('A dark could not be registered', error)),
	(plan) => void calibrationLibrary.darkSessionEnded(plan).catch((error: unknown) => console.error('The calibration library could not build the darks of a session', error)),
	equipment,
)

// Sensor Characterization sessions of the cameras of the open connections: bias, flat, and dark frames of one operating
// point taken with the capturer of the captures, the panels and covers driven with the commanders of their commands, the
// frames characterized on a worker of their own, and the results kept per camera equipment.
const sensorCharacterizationAnalyzer = new SensorCharacterizationAnalyzer()

const sensorCharacterization = new SensorCharacterizationSessions(
	connections.devices,
	(id) => connections.client(id),
	operations,
	captures.capturer,
	cameraCooling,
	flatPanels.commander,
	covers.commander,
	images,
	captureFrames,
	sensorCharacterizationAnalyzer,
	new SensorCharacterizationStore(database),
	publish,
	undefined,
	equipment,
)

// Target Centering sessions of the cameras of the open connections, sending the first slew through the mount commands, so a
// model in force corrects it once, correcting with their commander from what the plate solving service measures, and taking
// their frames with the capturer of the captures.
const targetCentering = new TargetCenteringSessions(connections.devices, (id) => connections.client(id), operations, mounts, mounts.commander, captures.capturer, images, captureFrames, plateSolving, guiding, publish, undefined, rotators.commander, rotatorSenses, wheels.changer)

// Meridian Flip Executor of the mounts of the open connections: flips at the meridian passage the Monitor follows, composing the
// captures, guiding, mount commands, Target Centering, and Auto Focus, after the Monitor so it reads its state of each event.
const meridianFlipExecutor = new MeridianFlipExecutor(connections.devices, (id) => connections.client(id), operations, { monitor: meridianFlip, mounts, captures, guiding, targetCentering, autoFocus, domeSlaving, limits: mountLimits }, publish)
events.subscribe((event) => meridianFlipExecutor.consume(event))

// Calibrations of the focus offsets of the filters, changing the filters through the wheel commands and focusing through
// each with Auto Focus, under one reservation of the camera, its focuser, and the wheel.
const focusOffsetCalibrations = new FocusOffsetCalibrations(connections.devices, (id) => connections.client(id), operations, wheels, autoFocus, publish)

// Lunar eclipse queries of the Lunar Eclipse Map tool.
const lunarEclipses = new LunarEclipseService({ kernels: spiceKernels })

// Solar eclipse queries of the Solar Eclipse Map tool; their maps are computed on a worker.
const solarEclipses = new SolarEclipseService({ kernels: spiceKernels })

// Close approach queries of the Close Approaches tool, over the minor bodies and the JPL queue of the Sky.
const closeApproaches = new CloseApproachesService(minorBodies, ssdRequests, { kernels: spiceKernels })

// Stateless two-body analysis of the Orbital Mechanics Explorer.
const orbitalMechanics = new OrbitalMechanicsService({ minorBodies, kernels: spiceKernels })

// Forecasts of the Astro Weather tool, read from their public services and cached for every tab.
const astroWeather = new AstroWeatherService({ kernels: spiceKernels, online: onlineServices.request })

// Lists of the asteroids and comets observable on a night of the Minor Bodies tool, over the minor bodies and the JPL queue
// of the Sky and the nights of Astro Weather.
const minorBodyFinder = new MinorBodyFinderService({ queue: ssdRequests, minorBodies, night: (request) => astroWeather.night(request), kernels: spiceKernels })

// Target discovery and analysis of the Observing Planner, over the sky catalog and the nights of Astro Weather, and its
// night plans in the operational database, sent to every tab once saved.
const observingPlanner = new ObservingPlannerService({
	catalog: skyCatalog,
	night: (request) => astroWeather.night(request),
	store: new ObservingPlanStore(database),
	listener: broadcast,
	meteorShowers: (request) => meteorShowers.plannerAnalysis(request),
	minorBodies,
	kernels: spiceKernels,
	queue: ssdRequests,
	minorBodyStore: new ObservingMinorBodyStore(database),
})

// Framings of the Framing tool in the operational database, sent to every tab once saved, and the catalog objects of
// the field of their preview.
const framings = new FramingService({ store: new FramingStore(database), field: annotationSky.objects, listener: broadcast })

// Read-only predictions of the Jupiter Observing Planner over the SPICE kernels or the analytical theories, and the
// server's Great Red Spot model in the operational database, sent to every tab once saved.
const jupiterPlanner = new JupiterPlannerService({ kernels: spiceKernels, night: (request) => astroWeather.night(request), store: new JupiterGrsStore(database, broadcast) })
const saturnPlanner = new SaturnPlannerService({ kernels: spiceKernels, night: (request) => astroWeather.night(request) })
const planetaryEvents = new PlanetaryEventsService({ kernels: spiceKernels })

// Read-only predictions of the Planet Observing Planner (Mercury, Venus, Mars, Uranus, Neptune and Pluto) over the SPICE
// kernels or the analytical theories, with the site's windows over the nights of Astro Weather.
const planetPlanner = new PlanetPlannerService({ kernels: spiceKernels, night: (request) => astroWeather.night(request) })

// Meteor shower catalog of the IAU Meteor Data Center with its curated visual subset, its snapshots in the operational
// database, and the observing nights of a shower over the nights of Astro Weather; a refreshed catalog is sent to every tab.
const meteorShowers = new MeteorShowersService({ store: new MeteorShowerStore(database), night: (request) => astroWeather.night(request), kernels: spiceKernels, publish: broadcast })

// Earth orientation tables of the process, shared by the converter and, once installed, by every Time of the server.
const earthOrientation = new EarthOrientationData({ online: onlineServices.request })

// Conversions of the Astronomical Time Converter and the real-time reference of the status bar clock.
const astronomicalTime = new AstronomicalTimeService(earthOrientation)

// Artificial satellite catalog of the operational database, its CelesTrak downloads under the provider's fair-use
// rules, and the SGP4 predictions of the Artificial Satellites tool and the Sky.
const satelliteStore = new SatelliteStore(database)
const satelliteSync = new SatelliteSync(satelliteStore, () => satellites.changed(), { online: onlineServices.request })
const satellites = new SatelliteService(satelliteStore, satelliteSync, new SatelliteEphemeris((utc) => earthOrientation.coverage(utc), spiceKernels), broadcast)
const satelliteAutoDownload = new SatelliteAutoDownload(satellites)

// SPICE Kernel Library: the SPK files of the operational database and its directory, the runtime set the Sky ephemeris
// evaluates, and the curated downloads and Horizons generations, which share the JPL queue. Its events go through the
// dispatcher, so an acquisition that ends is also notified.
const spiceKernelLibrary = new SpiceKernelLibrary(new SpiceKernelStore(database), spiceKernels, publish, ssdRequests, {
	online: onlineServices.request,
	// The H and G of a generated body, read through the SBDB lookups of the Sky, for the magnitudes of the map.
	photometry: async (spkId, signal) => {
		const elements = (await minorBodies.body(spkId, signal))?.elements
		return elements?.h === undefined ? undefined : { h: elements.h, g: elements.g }
	},
})

// Plans of the Sequencer, the progress of their blocks, and the runs, which compose the tools under one reservation each and
// wake from their waits on the events of the devices and the meridian flip monitors.
const sequencerRuns = new SequencerRunStore(database)

// Night Report, read back from the saved frames, the campaigns they count toward, and the runs of the Sequencer.
const nightReport = new NightReportService({
	lights: (from, to) => captureFrames.lightsBetween(from, to),
	campaigns: (frames) => campaigns.campaignsOf(frames),
	goals: (campaignId) => campaigns.goals(campaignId) ?? [],
	paths: (frameIds) => captureFrames.paths(frameIds),
	runs: (from, to) => sequencerRuns.between(from, to),
	night: (request) => astroWeather.night(request),
})
const sequencer = new SequencerService(new SequencerPlanStore(database), sequencerRuns, publish, {
	services: {
		devices: connections.devices,
		client: (id) => connections.client(id),
		operations,
		captures,
		autoFocus,
		targetCentering,
		guiding,
		dithering,
		mounts,
		wheels,
		focusers,
		covers,
		domes,
		domeSlaving,
		focusCompensation,
		cooling: cameraCooling,
		matchedFlats,
		flip: meridianFlipExecutor,
		monitor: meridianFlip,
		limits: mountLimits,
		frameMetrics,
	},
	setup: (profileId) => {
		const profile = workspace.profile(profileId)
		return profile && resolveProfileSetup(profile, profileSetupSources)
	},
	night: (site, time) => astroWeather.night({ observer: site, timeZone: site.timeZone, time }),
	kernels: () => spiceKernels.current(),
	safety: () => safety.snapshot(),
	equipment: { resolvedEquipment: (device) => equipment.resolvedEquipment(device), enclosureOf: (id) => equipment.enclosureOf(id), domesCovering: (id) => equipment.domesCovering(id) },
	solverUsable: async () => {
		const indexes = await quadIndexes.snapshot()
		return !indexes.searched || indexes.bands.some((band) => band.installed !== 'missing')
	},
	limits: mountLimits,
})
events.subscribe((event) => sequencer.consume(event))

// Annotation of the image documents with the sky catalog, SkyBoT, and the solar-system bodies of the SPICE Kernel
// Library and the analytical theories, through the WCS of each image. The small bodies of the kernels are named as the
// library names them.
const annotations = new AnnotationService(images, plateSolving, { ...annotationSky, bodies: (query, signal) => fieldBodies(spiceKernels.current(), spiceKernelLibrary.bodyNames(), query, signal) }, broadcast, { online: onlineServices.request })

// Opens the operational database and brings its schema up to date, before anything is served, creates the Default
// profile when it has none, and records the operations and the pointing model acquisitions a previous run left running
// as interrupted; nothing resumes them. Throws an Error saying why it cannot be opened (another server uses it, the file
// is not a database, or its schema is newer than this server knows), leaving the file as it is; the app then stops.
export function startDatabase() {
	database.open()
	workspace.ensureProfile()
	operationHistory.interruptRunning()
	pointingModels.store.interruptRunning()
	sequencerRuns.interruptRunning()
}

// Closes the operational database, for a server about to stop.
export function closeDatabase() {
	database.close()
}

// Longest wait for the running operations to stop before the server exits, in milliseconds: within the 5 s Windows gives
// a console window that is being closed, leaving time to close the database.
const STOP_TIMEOUT = 3000

// Cancels every running device operation and waits, at most STOP_TIMEOUT in all, for each one to stop what it commanded
// and for the sessions to restore what they changed once their operations ended (a slew rate, the tracking, a flat panel
// light), so a server about to exit never leaves a device moving, such as a mount under a held nudge, whose driver keeps
// the motion once the connection closes, nor a light on. The runs of the Sequencer are asked to stop first, without their
// end, so none admits new work, such as a retried slew, once the operations were cancelled; their ends and the stop of the
// operations then share the whole STOP_TIMEOUT, so a run slow to end never takes the time of the other devices. Called by
// the app before it closes the database; never rejects.
export async function stopOperations() {
	// Each run takes its stop synchronously, before stopAll first awaits.
	const runs = within(sequencer.stopAll(), STOP_TIMEOUT, 'The Sequencer runs could not be stopped')
	await Promise.all([runs, operations.stop(STOP_TIMEOUT)])
}

// Services holding devices, sockets, listeners, timers, or workers, in the order a server stopping in place releases them:
// the sessions and commands before the registries they use, the image documents once nothing closes one any more, the
// connections last.
const RESOURCES: readonly Disposable[] = [
	sequencer,
	meridianFlipExecutor,
	liveStacking,
	frameMetrics,
	imageStacking,
	calibrationLibrary,
	guiding,
	darkLibraryWizardAnalyzer,
	sensorCharacterizationAnalyzer,
	flatWizardAnalyzer,
	darvAnalyzer,
	pointingModelFitter,
	captures,
	captureFrames,
	mountRemoteControl,
	observatoryCameras,
	meridianFlip,
	safety,
	domeSlaving,
	focusCompensation,
	mountLimits,
	indi,
	indiMessages,
	mounts,
	corrections,
	guideOutputs,
	focusers,
	wheels,
	rotators,
	covers,
	flatPanels,
	dewHeaters,
	weather,
	cameraCooling,
	cameras,
	domes,
	solarEclipses,
	satelliteAutoDownload,
	spiceKernelLibrary,
	spiceKernels,
	annotations,
	quadIndexes,
	plateSolving,
	starProfiles,
	stars,
	streaks,
	imageStatistics,
	images,
	operations,
	connections,
]

// Stops the server in place, as development does before a hot reload evaluates the server code again, which otherwise
// leaves the previous run alive beside the new one: its connections to the devices, the operations commanding them, the
// listeners on their ports, and the database. Cancels the running operations as stopOperations does, releases every
// service, closes every connection and the database, and resolves the requests of the connections that were open, so
// the next run can open them again. A service that fails to release is logged and the others still are. Never rejects.
export async function stopServer(): Promise<ConnectRequest[]> {
	const open = connections.list().map(connectRequestOf)
	await stopOperations()
	await stopObservatoryCameras()
	// A master or a stacking product being published is finished before the next run recovers them from the disk, and the
	// stacking jobs end before the masters they lease.
	await imageStacking.close()
	// A CelesTrak download in flight ends without counting as an attempt, so the next run may ask it again.
	await satelliteSync.close()
	await calibrationLibrary.close()

	for (const resource of RESOURCES) {
		try {
			resource[Symbol.dispose]()
		} catch (error) {
			console.error('A service could not be released', error)
		}
	}

	database.close()
	return open
}

// Returns the request that opens a connection again: its endpoint and its saved connection, without its id.
function connectRequestOf({ id: _, ...request }: ConnectionStatus): ConnectRequest {
	return request
}

// Opens again, one by one, the connections a previous run of the server in this process had open (requests, after a hot
// reload) and the saved connections open when the server last ran (open_connections), and keeps telling the store which
// saved connections are open. One that cannot be opened is logged, and a saved one is opened again until it is back or
// closed on request, as a lost connection is. Called by the app once it serves; never rejects.
export async function reopenConnections(requests: readonly ConnectRequest[]) {
	connections.persist(openConnectionStore)
	const saved = openConnectionStore.list().flatMap((id) => {
		const endpoint = workspace.connection(id)
		return endpoint ? [savedConnectRequest(id, endpoint)] : []
	})
	const all = [...requests, ...saved.filter((request) => !requests.some((other) => connectionId(other) === connectionId(request)))]

	for (const request of all) {
		try {
			await connections.connect(request)
		} catch (error) {
			console.error(`The connection to ${request.type === 'SIMULATOR' ? 'the simulator' : `${request.host}:${request.port}`} could not be opened again`, errorMessage(error))
			if (request.savedConnectionId !== undefined) connections.reconnect(request)
		}
	}
}

// Restores the observatories Safety had armed when the server last ran, each waiting for its devices to come back.
// Called by the app after startDatabase and before it serves.
export function startSafety() {
	safety.restore(safetyArmStore.list())
}

// Reads the cached Earth orientation tables and makes them the default of the toolkit, so the Sky, the mounts, and the pointing
// models read the same UT1 as the converter, and starts a refresh of old tables, so they are kept current even if nothing ever
// opens the converter or the clock. Called by the app before it serves; a test that only imports this module keeps the empty
// tables of the toolkit. Never waits on the network, and never rejects.
export async function startEarthOrientation() {
	await earthOrientation.prepare()
	installEarthOrientation(earthOrientation)
}

// Opens the Calibration Library, the projects of Image Stacking, and the saved stacks of Live Stacking in the background,
// so what a crash left of their products is finished before anyone opens the tools, checks the saved external tools,
// whose latest checks are kept in memory only, and clears what quad index downloads left in staging. Called by the app
// after startDatabase and before it serves; a test that only imports this module opens no file and starts no program.
// Never rejects: a request opens them again and reports its failure.
export function startStores() {
	void externalTools.checkSaved().catch((error: unknown) => console.error('The external tools could not be checked', error))
	void quadIndexes.start()
	void calibrationLibrary.ready().catch((error: unknown) => console.error('The calibration library could not be opened', error))
	void imageStacking.ready().catch((error: unknown) => console.error('The image stacking projects could not be opened', error))
	void liveStacking.ready().catch((error: unknown) => console.error('The live stacking products could not be opened', error))
}

// Opens the kernels of the SPICE Kernel Library in the background, after finishing what a previous run left (staged
// files, pending deletions) and checking their files; until then the Sky uses its other sources. Called by the app after
// startDatabase; a test that only imports this module opens no kernel. Never rejects.
export function startSpiceKernels() {
	void spiceKernelLibrary.start()
}

// Starts the automatic downloads of the CelesTrak groups an operator turned on: one run now, then every 6 hours, each
// group within its fair-use interval. Called by the app after startDatabase and identifyCelestrakClient; a test that only
// imports this module downloads nothing. Never rejects.
export function startSatelliteDownloads() {
	satelliteAutoDownload.start()
}

// Starts the MediaMTX gateway of the observatory cameras when any is enabled and MediaMTX is set in External Tools, and
// configures their paths; a stream is still read only while a browser watches it. Called by the app after startDatabase;
// a test that only imports this module starts nothing. Never rejects: a gateway that cannot start degrades only this feature.
export function startObservatoryCameras() {
	void observatoryCameras.start().catch((error: unknown) => console.error('The observatory cameras could not be started', error))
}

// Stops the gateway of the observatory cameras and waits for its process to end, so a server stopping (or replaced by a
// hot reload) never leaves it running. Never rejects.
export function stopObservatoryCameras() {
	return observatoryCameras.stop()
}

// Names the running version to JPL, as its fair-use policy asks of automated clients. Called by the app before it serves,
// since this package does not know the version of the distribution.
export function identifyJplClient(version: string) {
	ssdRequests.identify(version)
}

// Names the running version to CelesTrak in the User-Agent of the satellite catalog downloads. Called by the app before
// it serves, like identifyJplClient.
export function identifyCelestrakClient(version: string) {
	satelliteSync.identify(version)
}

// Bun.serve routes under /api/.
export const routes = {
	'/api/health': {
		GET: () => Response.json({ status: 'ok' }),
	},
	...createOperationRoutes(operations),
	...createOperationHistoryRoutes(operationHistory),
	...createNotificationRoutes(notifications),
	...createNotificationForwardingRoutes(notificationForwarder),
	...createConnectionRoutes(
		connections,
		(id) => workspace.connection(id),
		(id) => connectionDependents(id, guardSources()),
		(id, deviceId) => deviceDependents(id, deviceId, guardSources()),
	),
	...createAlpacaDiscoveryRoutes(),
	...createIndiRoutes(indi),
	...createMountRoutes(mounts),
	...createMountRemoteControlRoutes(mountRemoteControl),
	...createMeridianFlipRoutes(meridianFlip),
	...createSafetyRoutes(safety),
	...createDomeSlavingRoutes(domeSlaving),
	...createFocusCompensationRoutes(focusCompensation),
	...createMeridianFlipExecutorRoutes(meridianFlipExecutor),
	...createGuideOutputRoutes(guideOutputs),
	...createFocuserRoutes(focusers),
	...createWheelRoutes(wheels),
	...createRotatorRoutes(rotators),
	...createCoverRoutes(covers),
	...createFlatPanelRoutes(flatPanels),
	...createDewHeaterRoutes(dewHeaters),
	...createWeatherRoutes(weather),
	...createDomeRoutes(domes),
	...createCameraRoutes(cameras),
	...createCameraCoolingRoutes(cameraCooling),
	...createCaptureRoutes(captures),
	...createAutoFocusRoutes(autoFocus),
	...createFocusOffsetCalibrationRoutes(focusOffsetCalibrations),
	...createTppaRoutes(tppa),
	...createIPolarRoutes(ipolar),
	...createPointingModelRoutes(pointingModels),
	...createMountPointingRoutes(mountPointing),
	...createPointingActivationRoutes(pointingActivations),
	...createDarvRoutes(darv),
	...createFlatWizardRoutes(flatWizard),
	...createMatchedFlatsRoutes(matchedFlats),
	...createDarkLibraryWizardRoutes(darkLibraryWizard),
	...createSensorCharacterizationRoutes(sensorCharacterization),
	...createCalibrationLibraryRoutes(calibrationLibrary),
	...createImageStackingRoutes(imageStacking),
	...createLiveStackingRoutes(liveStacking),
	...createFrameMetricsRoutes(frameMetrics),
	...createGuidingRoutes(guiding),
	...createTargetCenteringRoutes(targetCentering),
	...createFileRoutes(),
	...createImageRoutes(images),
	...createExternalToolsRoutes(externalTools),
	...createOnlineServicesRoutes(onlineServices),
	...createQuadIndexDownloadRoutes(quadIndexes),
	...createObservatoryCameraRoutes(observatoryCameras),
	...createWorkspaceRoutes(workspace),
	...createProfileSetupRoutes((id) => {
		const profile = workspace.profile(id)
		return profile && resolveProfileSetup(profile, profileSetupSources)
	}),
	...createEquipmentRoutes(equipment),
	...createStarDetectionRoutes(stars),
	...createStarProfileRoutes(starProfiles),
	...createPlateSolvingRoutes(plateSolving),
	...createStreakDetectionRoutes(streaks),
	...createImageStatisticsRoutes(imageStatistics),
	...createAnnotationRoutes(annotations),
	...createCaptureFrameRoutes(captureFrames),
	...createSkyApiRoutes(satelliteSkyAdapter(satellites), meteorShowerSkyAdapter(meteorShowers), onlineServices.request),
	...createLunarEclipseRoutes(lunarEclipses),
	...createSolarEclipseRoutes(solarEclipses),
	...createCloseApproachRoutes(closeApproaches),
	...createMinorBodyFinderRoutes(minorBodyFinder),
	...createOrbitalMechanicsRoutes(orbitalMechanics),
	...createAstroWeatherRoutes(astroWeather),
	...createObservingPlannerRoutes(observingPlanner),
	...createFramingRoutes(framings),
	...createCampaignRoutes(campaigns),
	...createNightReportRoutes(nightReport),
	...createHipsCutoutRoutes(new HipsCutouts({ online: onlineServices.request })),
	...createJupiterRoutes(jupiterPlanner),
	...createSaturnRoutes(saturnPlanner),
	...createPlanetaryEventsRoutes(planetaryEvents),
	...createPlanetRoutes(planetPlanner),
	...createMeteorShowersRoutes(meteorShowers),
	...createAstronomicalTimeRoutes(astronomicalTime),
	...createSatelliteRoutes(satellites),
	...createSpiceKernelRoutes(spiceKernelLibrary),
	...createSequencerRoutes(sequencer),
	'/api/ws': {
		// Upgrades to the event WebSocket, attaching the client id the tab names itself with; Bun sends the handshake
		// response itself.
		GET: (req, server) => {
			const client = new URL(req.url).searchParams.get('client') || undefined
			return server.upgrade(req, { data: { client } satisfies WebSocketData }) ? undefined : errorResponse('WebSocket upgrade failed', 400, 'upgradeFailed')
		},
	},
} as Readonly<Bun.Serve.Routes<WebSocketData, string>>
