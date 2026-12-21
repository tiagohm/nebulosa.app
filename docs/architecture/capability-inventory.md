# Capability Inventory

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

The status of every capability of Nebulosa, with the document that describes it.

Status:

- **Implemented**: works end to end.
- **Partial**: works, with the gap its line names.
- **Planned**: nothing exists yet.
- **Integration Required**: exists in `core`, not exposed by `api` and `web`.

Shell and workspace:

- **Shell, routes, workspaces, status bar**: Implemented ([UI Structure](ui-and-layout.md)).
- **About page**: Implemented.
- **Profiles**: Implemented ([Persistence and State](persistence-and-state.md)).
- **Connections (INDI, Alpaca, simulator)**: Implemented; the Alpaca servers on the network of the Nebulosa server can be discovered (IPv4 broadcast only); a lost connection is opened again until closed, and the open ones again at startup. An Alpaca client never reports its own loss, so only INDI connections reconnect by themselves.
- **Equipment Setup**: Implemented.
- **Equipment Identity**: Implemented ([Equipment Identity](equipment-identity.md)).
- **Observing sites**: Implemented ([Observing Sites and Time Zones](observing-sites-and-time-zones.md)).
- **Server file browser**: Implemented.
- **External tools settings**: Implemented ([External Tools](external-tools.md)).
- **Online service hosts and mirrors**: Implemented ([Online Services](online-services.md)).
- **Notifications**: Implemented ([Notifications](notifications.md)).

Devices and operations:

- **Device registry and identity**: Implemented.
- **Device capabilities and control states**: Implemented ([Equipment Control](equipment-control.md)).
- **Operations and arbitration**: Implemented ([Operation Lifecycle Rules](operation-lifecycle-rules.md)).
- **Equipment Control (manual device control)**: Implemented ([Equipment Control](equipment-control.md)).
- **Mount commands**: Implemented ([Equipment Control](equipment-control.md)).
- **Focuser, wheel, rotator, cover, flat panel, dew heater, dome, camera cooling**: Implemented ([Equipment Control](equipment-control.md)).
- **Focuser backlash compensation**: Implemented ([Equipment Control](equipment-control.md)).
- **Camera cooling ramp, stabilization, and warm-up**: Implemented ([Camera Cooling](camera-cooling.md)).
- **Filter focus offsets and their calibration from Auto Focus**: Implemented ([Focus Offsets](focus-offsets.md)).
- **Auto Focus history, start at the last focus, and the fit of the temperature coefficient**: Implemented ([Auto Focus](auto-focus.md)).
- **Camera settings of the focus and solve frames, the Auto Focus exposure per filter, and the solve filter of Target Centering**: Implemented ([Capture Frames](capture-frames.md), [Auto Focus](auto-focus.md), [Target Centering](target-centering.md)).
- **Temperature compensation of the focuser between frames**: Implemented, started by the operator ([Temperature Compensation](temperature-compensation.md)).
- **Dark filter for light-blocked frames**: Implemented ([Dark Filter](dark-filter.md)); camera shutter detection is not.
- **INDI properties**: Implemented ([INDI Properties](indi-properties.md)).
- **INDI messages**: Implemented ([INDI Messages](indi-messages.md)).
- **Mount pointing model**: Implemented ([Mount Pointing Model](mount-pointing-model.md)).
- **Mount remote control (LX200, Stellarium)**: Implemented ([Mount Remote Control](mount-remote-control.md)).
- **Meridian flip**: Implemented ([Meridian Flip](meridian-flip.md), [Meridian Flip Monitor](meridian-flip-monitor.md), [Meridian Flip Executor](meridian-flip-executor.md)).
- **Mount limits and custom horizon**: Partial, enforced on every slew and while tracking, with a limit past the meridian by pier side, and the horizon drawn by the [Sky Map](sky-map.md) and kept by the [Observing Planner](observing-planner.md); the other planners use a fixed minimum altitude ([Mount Limits](mount-limits.md)).
- **Observatory cameras**: Implemented ([Observatory Cameras](observatory-cameras.md)).
- **Alpaca server**: Integration Required, no `api` service and the Tools entry is planned.
- **Safety monitor and weather station devices**: Implemented, read in [Equipment Control](equipment-control.md); a weather station is never compared with a threshold by Nebulosa, and one whose driver judges its readings can be a source of [Safety](safety.md).
- **Safety shutdown and interlocks**: Implemented, armed by the operator over the safety sources chosen in the Safety tool, combined fail-closed, kept across a restart, and finishing a shutdown once a device it lost is back; the roll-off roof interlock, declared on the dome's equipment, is always in force ([Safety](safety.md)).
- **Dome slaving with geometry and the dome-ready gate**: Implemented, started by the operator ([Dome Slaving](dome-slaving.md)).
- **Power and GPS devices**: Integration Required, not managed by `api`; their INDI vectors are reachable through [INDI Properties](indi-properties.md).

Image documents and camera operations:

- **Image documents (FITS, XISF)**: Implemented ([Shared Image](shared-image.md)).
- **Shared image viewer**: Implemented ([Shared Image](shared-image.md)).
- **Display pipeline, save and download**: Implemented ([Shared Image](shared-image.md)).
- **Overlays**: Partial, no region of interest overlay ([Overlays](overlay.md)).
- **Camera capture and frames**: Implemented ([Capture Frames](capture-frames.md)).
- **Camera tabs in Capture**: Implemented ([Capture Frames](capture-frames.md)).
- **Open files restored after a reload**: Implemented ([Open Images](open-images.md)).
- **Histogram and statistics**: Implemented ([Image Statistics](image-statistics.md)).
- **Star detection**: Implemented ([Star Detection](star-detection.md)).
- **Star Profile Inspector**: Implemented ([Star Profile Inspector](star-profile-inspector.md)).
- **Streak detection**: Implemented ([Streak Detection](streak-detection.md)).
- **Image annotation**: Implemented ([Annotation](annotation.md)).
- **Plate solving and WCS**: Implemented ([Plate Solving](plate-solving.md)).
- **Image processing**: Integration Required, the toolkit's single-image operations are not exposed; planned as a tool of Tools.
- **Auto focus**: Implemented ([Auto Focus](auto-focus.md)).
- **TPPA**: Implemented ([TPPA](tppa.md)).
- **iPolar**: Implemented ([iPolar](ipolar.md)).
- **DARV**: Implemented ([DARV](darv.md)).
- **Flat analysis and exposure**: Implemented ([Flat Wizard](flat-wizard.md)).
- **Flat panel brightness search, trained flat values, and unattended Flat Wizard admission**: Implemented ([Flat Wizard](flat-wizard.md)).
- **Flats matched to the night's lights, with the rotator restored**: Implemented, started by the operator or admitted under a caller's reservation ([Matched Flats](matched-flats.md)).
- **Dark acquisition**: Implemented ([Dark Library Wizard](dark-library-wizard.md)).
- **Sensor characterization**: Implemented ([Sensor Characterization](sensor-characterization.md)): conversion gain, read noise, full well, dark current, and linearity of one or more operating points per session, compared side by side.
- **Live stacking**: Implemented ([Live Stacking](live-stacking.md)).
- **Light frame metrics**: Implemented ([Frame Metrics](frame-metrics.md)).
- **Target Centering**: Implemented, with an optional orientation through the setup's rotator and an optional solve filter of the setup's wheel ([Target Centering](target-centering.md)).
- **Native guiding**: Implemented ([Guiding](guiding.md)).
- **Guiding watchdog**: Implemented, judged and notified; nothing acts on it yet ([Guiding](guiding.md)).
- **Calibration library**: Implemented ([Calibration Library](calibration-library.md)).
- **Image stacking**: Implemented ([Image Stacking](image-stacking.md)).
- **Night Report**: Implemented, nights by target, filter, and binning with their statistics and the goals of their campaigns, the night on one time axis against its dark hours, and the time of the Sequencer runs; a frame opens in the Files tab of Darkroom from the timeline ([Night Report](night-report.md)).
- **Campaigns**: Implemented, fields followed across nights by the aim their frames recorded, with goals, progress, nights, decisions, the Sequencer plan editor and progress, stacking in Image Stacking, and goal notifications; an Aim from the last centered target and campaigns of moving targets are not ([Campaigns](campaigns.md)).
- **Sequencer**: Implemented for one imaging train and one night, started by a person: plans, progress across runs, order modes, windows, Auto Focus, dithers, guiding restored, the meridian flip, failure policies, and several runs at once on disjoint setups ([Sequencer](sequencer.md)). Restarting after Safety, suggesting the order, grading frames, interleaved darks, and several trains are not.
- **Mosaic planning and night scheduling**: Integration Required.

Sky, ephemerides, and planning:

- **Planetarium, search, inspector, time, observer, favorites**: Implemented ([Sky Map](sky-map.md)).
- **Sun Inspector**: Implemented ([Sun Inspector](sun-inspector.md)).
- **Moon Inspector**: Implemented ([Moon Inspector](moon-inspector.md)).
- **Framings**: Implemented ([Framing](framing.md)).
- **HiPS surveys**: Partial, only the hips2fits cutouts of the Framing preview; HEALPix tiles are not read ([Framing](framing.md)).
- **Solar-system ephemerides**: Implemented ([Ephemeris Chain](ephemeris-chain.md)).
- **SPICE Kernel Library**: Implemented ([SPICE Kernel Library](spice-kernel-library.md)).
- **Lunar eclipses and map**: Implemented ([Lunar Eclipse Map](lunar-eclipse-map.md), [Eclipse Ephemeris](eclipse-ephemeris.md)).
- **Solar eclipses and map**: Implemented ([Solar Eclipse Map](solar-eclipse-map.md), [Eclipse Ephemeris](eclipse-ephemeris.md)).
- **Calculator formulas**: Implemented ([Calculator](calculator.md)).
- **Astronomical time conversion**: Implemented ([Astronomical Time Converter](astronomical-time-converter.md)).
- **Close approaches of small bodies**: Implemented ([Close Approaches](close-approaches.md)).
- **Observable asteroids and comets of a night, recent discoveries among them**: Implemented ([Minor Body Finder](minor-body-finder.md), in the Discover of the [Observing Planner](observing-planner.md)).
- **Two-body orbital mechanics**: Implemented ([Orbital Mechanics Explorer](orbital-mechanics-explorer.md)).
- **Astro Weather**: Implemented ([Astro Weather](astro-weather.md)).
- **Observing Planner**: Implemented ([Observing Planner](observing-planner.md)).
- **Jupiter Observing Planner**: Implemented ([Jupiter Observing Planner](jupiter-observing-planner.md)).
- **Saturn Observing Planner**: Implemented ([Saturn Observing Planner](saturn-observing-planner.md)).
- **Planet Observing Planner**: Implemented ([Planet Observing Planner](planet-observing-planner.md)).
- **Planetary Events**: Implemented ([Planetary Events](planetary-events.md)).
- **Meteor Showers**: Implemented ([Meteor Showers](meteor-showers.md)).
- **Artificial satellites**: Partial, mount tracking, brightness, and screening are not provided ([Artificial Satellites](artificial-satellites.md)).
- **World map**: Implemented ([World Map](world-map.md)).
- **Tools catalog**: Implemented ([Tools Integration](tools-integration.md)).
