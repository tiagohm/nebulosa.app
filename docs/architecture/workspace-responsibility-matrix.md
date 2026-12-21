# Workspace Responsibility Matrix

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

Where each feature lives in the UI, and the registry that declares it.

- Each feature has one owner screen, where it is configured and commanded. The commands that start, change, or stop an operation exist only there and, as Abort, in the status bar.
- The state of a feature may be shown on the screen of any moment that needs it, read-only, as a view that links to the owner, never as a second editor. A view holds no state of its own and fetches nothing the tab does not already mirror; the only commands it may repeat are the Stop of a Sequencer run and the Abort of an operation, the same ones the status bar sends.
- A feature's owner is the screen of the moment of the night it is used in (planning, preparing the rig, observing, reviewing), not of the resource it needs. The destinations of the rail are grouped by those moments: Plan (Sky, Planner, Sequencer), Prepare (Equipment), Observe (Tonight, Capture), Review (Darkroom), then Tools. Tools below predates this rule and still places some of its features by resource; a new feature follows the rule.
- Workspaces share services, not interfaces.
- A registry entry without an implementation is planned: listed with its reason, never selectable or openable, and no placeholder panel is created.
- Selecting a workspace, mode, tool, tab, or profile never starts, stops, or redirects an operation.
- The URL path is the source of truth for navigation (`web/src/shell/route.ts`); the destinations of the navigation rail are the entries of `WORKSPACE_IDS`, and a tool is only reached under the destination that owns it.

## Shell

- Responsibility: what every workspace shares, always mounted while navigating.
- Features: the Connections, Equipment Setup, and Profiles modals (modals of the shell, not routes, opened from the connection indicator, the profile menu, and the header of Equipment), the observing site menu ([Observing Sites and Time Zones](observing-sites-and-time-zones.md)), the notification bell ([Notifications](notifications.md)), and the status bar, the only global status surface ([UI Structure](ui-and-layout.md)).
- Registry: `WORKSPACES` (`web/src/shell/workspaces.ts`).

## Capture

- Responsibility: the camera tabs, one for each connected camera of the watched connection, with the frames its camera takes and its camera operations; the camera shown is part of the route. The files opened from the server are documents of Darkroom, in its Files tab; both are shown by the one shared viewer, with the same image tools, and the frame a camera tab shows opens there as a file.
- Image tools, of the viewer wherever it shows a document, here and in the Files tab of Darkroom: Image Inspector ([Image Statistics](image-statistics.md)), [Plate Solving](plate-solving.md), [Star Detection](star-detection.md), [Star Profile Inspector](star-profile-inspector.md), [Streak Detection](streak-detection.md), [Annotation](annotation.md).
- Camera operations: Camera Acquisition ([Capture Frames](capture-frames.md)), [Live Stacking](live-stacking.md), [Auto Focus](auto-focus.md), Mount Nudge, [Guiding](guiding.md), [DARV](darv.md), [TPPA](tppa.md), [iPolar](ipolar.md), Pointing Model Builder ([Mount Pointing Model](mount-pointing-model.md)), [Target Centering](target-centering.md), [Flat Wizard](flat-wizard.md), [Dark Library Wizard](dark-library-wizard.md), [Sensor Characterization](sensor-characterization.md).
- Registry: `IMAGE_TOOL_DEFINITIONS` (`web/src/images/tools.ts`), whose `category` tells an image tool from a camera operation.

Rules of the workspace:

- Every document is shown by the one shared viewer ([Shared Image](shared-image.md)); display settings, full screen, and save and download are controls of the viewer toolbar for every document, whatever tool is selected, and no panel repeats them.
- An image tool declares its outputs: a new rendering of the document, a new temporary document, or an analysis that leaves the pixels untouched.
- Camera operations are listed only on a camera tab and have no outputs: their frames reach the tab as the camera's latest frame, and a view of a session (such as a focus curve, a guiding graph, or a pointing map) or of the camera ([Frame Metrics](frame-metrics.md)) belongs to the bottom area of the tab. That area leads with the frame line, which says what the camera does now (the capture and its frame, the latest measurements against the median, the guiding RMS) and repeats no command, and shows the frames, the Frame Metrics, the focus curve, and the guiding graph as tabs; the guiding shown is the session of the tab's camera, else the Guide Camera's, and a new Auto Focus or a guiding calibration shows its tab once.
- The tool picker lists the camera operations in three sections in the order of the night, then the image tools: Align (DARV, TPPA, iPolar, the Pointing Model Builder), Capture (Acquisition, Auto Focus, Guiding, Target Centering, Mount Nudge, Live Stacking), Calibrate (the Flat and Dark Library Wizards, Sensor Characterization), and Analyze. A tab lists the operations the role of its camera can run: Guiding only for the Guide Camera, and Auto Focus, Target Centering, the Flat Wizard, Sensor Characterization, and the Pointing Model Builder only for the Main Camera; a camera without a role lists them all, and a tab asked for an operation it does not list shows Acquisition. It marks the tools whose operation runs on the camera of the tab, whatever tool is selected.
- The equipment of a camera operation is the `CameraOperationContext` of the tab (`web/src/images/cameracontext.ts`), read from the active equipment setup across the profile's connections: the setup's mount for every camera of the profile, the focuser, filter wheel, flat panel, and cover only for the main camera, and the guide output only for the guide camera.
- A missing assignment is reported by the operation's panel, which offers Equipment Setup, never replaced by another connected device.
- While no camera is connected, the workspace points at Equipment and, while the profile lacks something before its first frame, at Tonight, which lists what it lacks.
- The devices a camera operation uses are named as links to their page in Equipment Control.

## Sky

- Responsibility: exploration, planning, and contextual mount control.
- Features: the planetarium, search with favorites, the time bar, and mount center and follow ([Sky Map](sky-map.md)); the panel views Object Inspector (with the inspectors of the [Sun](sun-inspector.md), the [Moon](moon-inspector.md), artificial satellites, and the mount), Observer, Display, and Framing ([Framing](framing.md)).
- Registry: `SkyPanelView` (`web/src/sky/sky.ts`).

## Planner

- Responsibility: choosing what to shoot and when, before the night.
- Features, each a tab of its page header: Targets ([Observing Planner](observing-planner.md), with the asteroids and comets of the [Minor Body Finder](minor-body-finder.md) as a source of its Discover), Framing ([Framing](framing.md)), and Weather ([Astro Weather](astro-weather.md)). The targets Discover lists show the [Campaigns](campaigns.md) they would count toward, a view that opens the campaign in Darkroom.
- Registry: the `planner` entry of `WORKSPACE_TABS` (`web/src/shell/route.ts`), over `TOOL_DEFINITIONS`.

## Darkroom

- Responsibility: everything after the shutter closes.
- Features, each a tab of its page header: Nights ([Night Report](night-report.md)), [Campaigns](campaigns.md), Calibration ([Calibration Library](calibration-library.md)), Stacking ([Image Stacking](image-stacking.md)), and Files, the images opened from the server as documents of the shared viewer ([Shared Image](shared-image.md)) with the image tools, which come back after a reload ([Open Images](open-images.md)). A file another feature opens, such as a frame of a night or a master, opens there.
- Registry: the `darkroom` entry of `WORKSPACE_TABS` (`web/src/shell/route.ts`), over `TOOL_DEFINITIONS`.

## Tools

- Responsibility: standalone utilities that need no camera or document and that no other destination owns ([Tools Integration](tools-integration.md)).
- Features: [Calculator](calculator.md), [Astronomical Time Converter](astronomical-time-converter.md), [Solar Eclipse Map](solar-eclipse-map.md), [Lunar Eclipse Map](lunar-eclipse-map.md), [Close Approaches](close-approaches.md), [Orbital Mechanics Explorer](orbital-mechanics-explorer.md), [Jupiter Observing Planner](jupiter-observing-planner.md), [Saturn Observing Planner](saturn-observing-planner.md), [Planet Observing Planner](planet-observing-planner.md), [Planetary Events](planetary-events.md), [Meteor Showers](meteor-showers.md), [Artificial Satellites](artificial-satellites.md), [SPICE Kernel Library](spice-kernel-library.md).
- Registry: `TOOL_DEFINITIONS` and `TOOL_GROUPS` (`web/src/tools/tools.ts`).

## Sequencer

- Responsibility: building the plans of a night and starting their runs.
- Features: the plans of the [Sequencer](sequencer.md), each built in the tabs of its page header: Targets (the list of its targets beside the chosen one, with its blocks), Night (its start and end, with what a run would do tonight), Settings (the settings of the tools and the policies), and Progress (its frames, the reports of its runs, and their history). The header checks the plan, tells the verdict, and starts a run; a run going on is watched in [Tonight](tonight.md), and stopped from there, from the header, or from the status bar.
- Registry: the `sequencer` entry of `WORKSPACE_IDS` (`web/src/shell/route.ts`).

## Tonight

- Responsibility: the console of the night, and the screen the application opens on ([Tonight](tonight.md)).
- Features: none of its own. It shows, read-only, the Sequencer run going on or the night run by hand with its latest frame, its readings against the median of the night, guiding, and the conditions; the first light checklist of a profile that lacks a site, a connection, or a camera; the outcome of the run that just ended; and the plans that could run tonight. Its only commands are the Stop of the run it follows and the Abort of an operation.
- Registry: the `tonight` entry of `WORKSPACE_IDS` (`web/src/shell/route.ts`), whose state is chosen by `tonightView` (`web/src/tonight/tonight.ts`).

## Equipment

- Responsibility: preparing the rig: is it ready, and how is it set up. Its page header has four tabs: Overview, the readiness of the rig and the devices of its roles; Devices, the manual control of every device of the profile's open connections ([Equipment Control](equipment-control.md)); Setup, the Equipment Setup of the active profile ([Equipment Identity](equipment-identity.md)), a page whose primary action is Connect all; and Observatory, the tools that guard, follow, serve, and correct the rig, as a list and the view of the one chosen: [Safety](safety.md), [Meridian Flip](meridian-flip.md), [Mount Remote Control](mount-remote-control.md), the [Mount Pointing Model](mount-pointing-model.md), the [Observatory Cameras](observatory-cameras.md), and the planned Alpaca Server.
- Features: the controls of each managed device type, among them [Camera Cooling](camera-cooling.md), the [INDI Properties](indi-properties.md) of every device the INDI server reports, managed or not, and the [INDI Messages](indi-messages.md) of its drivers.
- Registry: `EQUIPMENT_TABS` and `OBSERVATORY_TOOLS` (`web/src/shell/route.ts`), over `TOOL_DEFINITIONS`, and `CONTROLS` (`web/src/equipment-control/DeviceDetail.tsx`).

## Settings

- Responsibility: settings of the server instance and of the active profile, a page opened from the top bar.
- Features: External Tools ([External Tools](external-tools.md)), Online Services ([Online Services](online-services.md)), Observing Sites ([Observing Sites and Time Zones](observing-sites-and-time-zones.md)), and Ephemeris Sources ([Ephemeris Chain](ephemeris-chain.md)), kept by the server instance; Date & Time and Status Bar, kept by the profile.
- Registry: `SETTINGS_SECTION_IDS` (`web/src/shell/route.ts`).

## About

- Responsibility: the identity of the running distribution and the credits of what it uses, shown even when the server cannot be reached.
- Registry: `CREDIT_GROUPS` (`web/src/about/about.ts`) for the credits.
