# Architecture

This document explains what Nebulosa is made of, why each part exists, and how the parts relate.
It holds the core every change needs (the glossary, the layer map, the shared rules, how a feature is added) and an index of the documents under `docs/architecture/`, one per feature or cross-cutting reference.
What each document holds, and when a change updates it, is ruled by the Architecture Reference of [`AGENTS.md`](../AGENTS.md): what a feature is, why it exists, its relations, and its rules and limitations, never layout, styles, routes, payloads, constants, or other detail the code already states.

Reading order for a new contributor: the [Glossary](#glossary), the [Architecture Map](#architecture-map), and the [Shared Rules](#shared-rules), then [Adding a Feature](#adding-a-feature), then the [Workspace Responsibility Matrix](architecture/workspace-responsibility-matrix.md) and the document of each feature the change touches.

## Glossary

- **Connection**: an open INDI, Alpaca, or simulator client on the server (`api/src/connection.ts`).
  Saved connections are workspace data the server keeps; open ones are server state shared by every tab.
  A lost connection of a saved connection is opened again until it is back or closed on request, under the same id, and the saved connections open when the server stopped are opened again at startup; only the connection comes back, never the work that ended with it.
  Closing one on request, for every tab and profile, is refused while work depends on it (operations, reservations, Safety arms, and long-lived followers on its devices) until the operator, shown that work, confirms it (`api/src/connectionguard.ts`); disconnecting one of its devices on request, by its route or its INDI `CONNECTION` switch, is guarded the same way over the whole physical device.
- **Device**: one interface a connection reports (camera, mount, focuser, …), identified at run time by connection id and device id.
  Several interfaces of one physical device share a hardware id.
- **Profile**: the workspace of an operator, describing one rig: the saved connections its devices live on, its equipment setup, and its preferences, kept by the server (`api/src/workspace.ts`) for every tab and browser and edited in the tab (`web/src/profile/`).
  Which profile is active is the tab's own.
- **Equipment setup** and **role**: the assignment, in a profile, of equipment to operational roles (`EquipmentRole` in `web/src/equipment/roles.ts`: main and guide camera, mount, focuser, filter wheel, rotator, guide output, dome, cover, flat panel), one setup per profile whatever connection each equipment is reached through.
  Roles only choose equipment in the UI; the device of a role is the interface of its type of the device that resolves to that equipment, searched on the open connections the profile uses (`api/src/profilesetup.ts` resolves it for the server), and every command still names the exact device, each by its own connection.
  The one exception is the safety sources of [Safety](architecture/safety.md), chosen in the Safety tool rather than by a role, since Safety only reads them; the devices a shutdown commands still come from the equipment setup.
  A **relation** is a setting of the equipment setup that ties two of its parts together, such as the telescope a camera looks through or the rotator a guide camera turns with (`RELATIONS` in `web/src/equipment/relations.ts`); a new setting between devices of the setup is added there, not to the panel of a tool.
- **Equipment**: the app-owned identity of a physical device, shared by every profile, which a device of the open connections resolves to once the operator linked it and every persisted record refers to (see [Equipment Identity](architecture/equipment-identity.md)).
- **Operation**: a server-owned piece of device work holding devices under the `OperationRegistry` (`api/src/operations.ts`), observed by every tab.
- **Reservation**: a hold on several devices under which a caller inside the process composes tools (see [Operation Lifecycle Rules](architecture/operation-lifecycle-rules.md)); a manual command of a reserved device is refused as busy.
- **Session**: the record of a multi-step operation of one service (a capture, an Auto Focus run, a held mount nudge), with its own events.
- **Image document**: decoded pixels in the server's `ImageStore`, addressed by an image id; files, camera frames, and derived images are all documents.
- **Camera tab**: the permanent tab of Capture for one connected camera, showing its frames and hosting its camera operations.
- **Plan**, **run**, **block**, and **order mode**: a plan of the [Sequencer](architecture/sequencer.md) is the operator's document of one night: what to do at its start and end, and its targets, each with blocks of exposures (a filter, an exposure, a binning, and a count of frames) taken in an order mode (sequential, round-robin, or balanced); a run is one execution of a plan under one reservation, and the progress of each block is kept across runs.
- **Lease**: a hold a client keeps on a server resource (a capture frame's document, a held motion) that the server releases when the client goes away.

## Architecture Map

- **`core/`** (the `nebulosa` toolkit): algorithms and device protocols (INDI and Alpaca clients, orchestration, the capture runner, solvers, star detection, ephemerides); never application state, HTTP, or UI.
- **`api/`**: runtime services (connections, devices, operations, image documents, sky queries, the workspace, the operational database), their HTTP routes, and the event WebSocket; never presentation state.
- **`web/`**: presentation (workspaces, the active profile, selection, view state) and mirrors of server state fed by HTTP and events; never operations, device arbitration, or scientific pixels.
- **`app/`**: wires `api` and `web` into one `Bun.serve` and owns the build; never business logic.
- **`bin/`**: development scripts that generate the bundled catalogs and assets; nothing imports it.

## Shared Rules

- **The server owns the work.**
  Device work, sessions, and image analyses run on the server, so they survive a reload and every tab sees the same state.
  A tab mirrors server state from `GET` snapshots plus the `/api/ws` event stream and refreshes its snapshots whenever its socket opens (see [Routes and Events](architecture/routes-and-events.md)).
- **One device, one holder.**
  Every operation acquires the devices it moves through the arbiter, and a manual command of a held device is refused as busy; a stop stays a safety command that cancels whatever holds the device (see [Operation Lifecycle Rules](architecture/operation-lifecycle-rules.md) and the [Device Resource Matrix](architecture/device-resource-matrix.md)).
- **The equipment setup is the source of truth.**
  The devices it assigns are the ones that physically work together: its guide output drives its mount, whatever device it is, and its cameras look through or guide for that mount.
  No feature second-guesses it, guesses a wiring, or adds protection against a setup assigned wrong; that is the operator's to fix.
  Safety chooses its sources itself, because it only reads them and never commands them; what it commands comes from the setup.
  A feature that moves the mount through a guide output holds both the guide output and the setup's mount until the motion is over.
- **One place in the UI.**
  Each feature has exactly one home in one workspace; workspaces share services, not interfaces (see the [Workspace Responsibility Matrix](architecture/workspace-responsibility-matrix.md) and [UI Structure](architecture/ui-and-layout.md)).
- **One operational database.**
  State that must survive a restart lives in the central database under the data directory, never in files or databases of a service's own; in development a change of a stored shape discards the old data instead of migrating it (see [Persistence and State](architecture/persistence-and-state.md)).
- **Computation stays where it belongs.**
  Algorithms and protocols belong to the toolkit, their use to `api`, and the web never runs toolkit code that needs Bun, the filesystem, or native libraries.

## Adding a Feature

1. **Toolkit first.**
   A missing algorithm or protocol belongs to `nebulosa.ts` (`core/`), not to this repository.
2. **Server service.**
   A class in its own `api/src/<name>.ts` taking its collaborators in the constructor, with a `create<Name>Routes(service)` factory composed in `api/src/index.ts`.
   Device work runs as an operation; a capability other tools may compose admits a `ToolInvocation` (see [Operation Lifecycle Rules](architecture/operation-lifecycle-rules.md)); persisted state goes into the central database.
3. **Contract.**
   Payload, state, and event types exported from `api/src/index.ts`, imported by the web with `import type`.
4. **Web mirror.**
   A `valtio` store fed by a snapshot and the events, registered once in `SERVER_STORES` (`web/src/main.tsx`).
5. **One place in the UI.**
   An entry in the registry of its workspace (see the [Workspace Responsibility Matrix](architecture/workspace-responsibility-matrix.md)).
6. **Preferences.**
   Per-operator form values go into the profile; per-device forms are keyed by the equipment of the device, never by a role (see [Persistence and State](architecture/persistence-and-state.md)).
7. **Credits.**
   An external service, dataset, published method, protocol, or bundled program it starts using gets its entry in `CREDIT_GROUPS` (`web/src/about/about.ts`).
8. **The documents.**
   A document of its own under `docs/architecture/`, listed below, its line in the [Capability Inventory](architecture/capability-inventory.md), and its place in the [Workspace Responsibility Matrix](architecture/workspace-responsibility-matrix.md) and, when it holds devices, the [Device Resource Matrix](architecture/device-resource-matrix.md).

## Documents

### Foundations

- [Capability Inventory](architecture/capability-inventory.md)
- [Workspace Responsibility Matrix](architecture/workspace-responsibility-matrix.md)
- [UI Structure](architecture/ui-and-layout.md)
- [Routes and Events](architecture/routes-and-events.md)
- [Operation Lifecycle Rules](architecture/operation-lifecycle-rules.md)
- [Device Resource Matrix](architecture/device-resource-matrix.md)
- [Persistence and State](architecture/persistence-and-state.md)
- [Test Baseline](architecture/test-baseline.md)

### Equipment

- [Equipment Identity](architecture/equipment-identity.md)
- [Equipment Control](architecture/equipment-control.md)
- [Camera Cooling](architecture/camera-cooling.md)
- [Focus Offsets](architecture/focus-offsets.md)
- [Dark Filter](architecture/dark-filter.md)
- [INDI Properties](architecture/indi-properties.md)
- [INDI Messages](architecture/indi-messages.md)
- [External Tools](architecture/external-tools.md)
- [Online Services](architecture/online-services.md)
- [Observatory Cameras](architecture/observatory-cameras.md)
- [Safety](architecture/safety.md)
- [Dome Slaving](architecture/dome-slaving.md)
- [Temperature Compensation](architecture/temperature-compensation.md)
- [Notifications](architecture/notifications.md)

### Capture and image documents

- [Shared Image](architecture/shared-image.md)
- [Overlay](architecture/overlay.md)
- [Capture Frames](architecture/capture-frames.md)
- [Open Images](architecture/open-images.md)
- [Star Detection](architecture/star-detection.md)
- [Star Profile Inspector](architecture/star-profile-inspector.md)
- [Streak Detection](architecture/streak-detection.md)
- [Image Statistics](architecture/image-statistics.md)
- [Annotation](architecture/annotation.md)
- [Plate Solving](architecture/plate-solving.md)

### Camera Operations

- [Auto Focus](architecture/auto-focus.md)
- [TPPA](architecture/tppa.md)
- [iPolar](architecture/ipolar.md)
- [DARV](architecture/darv.md)
- [Flat Wizard](architecture/flat-wizard.md)
- [Matched Flats](architecture/matched-flats.md)
- [Dark Library Wizard](architecture/dark-library-wizard.md)
- [Sensor Characterization](architecture/sensor-characterization.md)
- [Live Stacking](architecture/live-stacking.md)
- [Frame Metrics](architecture/frame-metrics.md)
- [Target Centering](architecture/target-centering.md)
- [Guiding](architecture/guiding.md)

### Mount

- [Mount Pointing Model](architecture/mount-pointing-model.md)
- [Mount Limits](architecture/mount-limits.md)
- [Meridian Flip Monitor](architecture/meridian-flip-monitor.md)
- [Meridian Flip Executor](architecture/meridian-flip-executor.md)
- [Meridian Flip](architecture/meridian-flip.md)
- [Mount Remote Control](architecture/mount-remote-control.md)

### Calibration and Stacking

- [Calibration Library](architecture/calibration-library.md)
- [Image Stacking](architecture/image-stacking.md)
- [Campaigns](architecture/campaigns.md)
- [Night Report](architecture/night-report.md)

### Sky

- [Sky Map](architecture/sky-map.md)
- [Sun Inspector](architecture/sun-inspector.md)
- [Moon Inspector](architecture/moon-inspector.md)
- [Framing](architecture/framing.md)
- [World Map](architecture/world-map.md)
- [Observing Sites and Time Zones](architecture/observing-sites-and-time-zones.md)

### Ephemerides and Planning

- [Ephemeris Chain](architecture/ephemeris-chain.md)
- [SPICE Kernel Library](architecture/spice-kernel-library.md)
- [Eclipse Ephemeris](architecture/eclipse-ephemeris.md)
- [Solar Eclipse Map](architecture/solar-eclipse-map.md)
- [Lunar Eclipse Map](architecture/lunar-eclipse-map.md)
- [Close Approaches](architecture/close-approaches.md)
- [Minor Body Finder](architecture/minor-body-finder.md)
- [Planetary Events](architecture/planetary-events.md)
- [Meteor Showers](architecture/meteor-showers.md)
- [Artificial Satellites](architecture/artificial-satellites.md)
- [Orbital Mechanics Explorer](architecture/orbital-mechanics-explorer.md)
- [Observing Planner](architecture/observing-planner.md)
- [Jupiter Observing Planner](architecture/jupiter-observing-planner.md)
- [Saturn Observing Planner](architecture/saturn-observing-planner.md)
- [Planet Observing Planner](architecture/planet-observing-planner.md)
- [Astro Weather](architecture/astro-weather.md)
- [Calculator](architecture/calculator.md)
- [Astronomical Time Converter](architecture/astronomical-time-converter.md)
- [Tools Integration](architecture/tools-integration.md)

### Sequencer

- [Sequencer](architecture/sequencer.md)
- [Tonight](architecture/tonight.md)
- [Capture–Sequencer Compatibility Report](architecture/capture-sequencer-compatibility-report.md)
