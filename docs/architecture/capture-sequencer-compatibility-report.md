# Capture–Sequencer Compatibility Report

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

The composition boundary the [Sequencer](sequencer.md) follows, and how ready the services it calls are.

## Composition Boundary

- The engine is an `api` service that orchestrates the tools as they are ([Sequencer](sequencer.md)): it decides when and why a tool runs, and calls the same application services the manual screens call, never `CameraCapturer` or a commander directly.
- It takes each light frame as a capture of one frame under its reservation, so every tool that needs the camera runs between two frames, and it pauses no capture.
- How a tool operates its equipment (capabilities, device commands, resources, cleanup, progress, outcome) stays in the service that owns it; a direct `CameraCapturer` or commander call belongs only inside such a service, for its own procedure.
- Each tool stays usable on its own and never knows the sequencer.
- A caller composes tools under one reservation of the `ResourceArbiter`, which is the only arbitration: no second lock, queue, or busy flag (see [Operation Lifecycle Rules](operation-lifecycle-rules.md)).
- A command's outcome is what its service returns for the exact request it admitted, never a response that only accepted it, an event, a notification, or the latest session of a camera, which a newer session replaces.
- Nothing survives the process: a crash, stop, or reload ends every run, and nothing is checkpointed, replayed, or resumed; saved frames stay on disk, and a person starts a new run. Connections and Safety come back by themselves; a run does not.
- A device lost during a run may come back, since its connection is opened again: a sequencer's recovery from a disconnected device can wait for it, bounded, before it skips or aborts.
- Plans, the progress of their blocks, and the runs are kept in tables of their own (`api/src/sequencer.store.ts`), written only through their stores.
- A run resolves its connection and device ids when it starts and keeps them; changing the active profile in a tab never redirects it.
- Acquisition exists once, in `CameraCapturer`, which every camera operation but guiding exposes through; every acquisition snoops the managed devices of the equipment setup into the frame headers, reading them, never acquiring them, and a saved frame's file carries its object and the snooped devices' keywords whatever connection each is on, so a sequenced frame describes itself without the database.
- A running capture can be paused for a tool of the process at a frame boundary, lending its camera to the tool's reservation, and then taken back, resumed, or left paused for the operator (see [Capture Frames](capture-frames.md)).
- A capture that dithers keeps its own cadence, so an orchestrator dithering between capture blocks sends none itself.
- Events a sequencer run will need are added by the sequencer service and published through the same dispatcher (see [Routes and Events](routes-and-events.md)).

## Readiness

- **Operation registry and device commands**: ready.
- **Camera Acquisition**: ready; the manual routes answer through the same admission, which takes the [Dark Filter](dark-filter.md) of DARK and BIAS frames under the caller's reservation of the wheel.
- **Auto Focus**: ready ([Auto Focus](auto-focus.md)).
- **Guiding**: ready ([Guiding](guiding.md)); under a reservation, pause, resume, and dither have no test of their own, since they need a calibrated run on the simulator.
- **Target Centering**: ready ([Target Centering](target-centering.md)).
- **Mount and filter wheel**: ready for a goto, a meridian flip, park, unpark, a move home, the tracking and its rate, and a filter change, with or without the [Focus Offsets](focus-offsets.md) the caller resolved when its run started.
  The read-only [Meridian Flip Monitor](meridian-flip-monitor.md) already offers what a caller deciding a flip reads.
- **Meridian Flip Executor**: admitted under a reservation that holds every device it commands, flipping between the caller's frames inside it and releasing nothing ([Meridian Flip Executor](meridian-flip-executor.md)); guiding admitted under the same reservation is suspended and restored inside it.
- **Dome, cover, flat panel, rotator, focuser**: ready for every motion, the shutter, the driver's slaving of the dome, and the light and brightness of the panel.
- **Temperature compensation**: admitted under a reservation that holds the focuser, moving it inside it, and ended once that reservation is released ([Temperature Compensation](temperature-compensation.md)).
- **Dome slaving**: admitted under a reservation that holds the dome, following inside it, and ended once that reservation is released ([Dome Slaving](dome-slaving.md)).
- **Camera cooling**: ready for the cooler, the setpoint, and a [Camera Cooling](camera-cooling.md) cooling or warm-up.
- The device settings (sync, reversal, park and home positions, speed, backlash, site, clock) and the held manual motions stay manual until a caller needs them; a stop is a safety command and takes no reservation.
- **Server events**: ready; the Sequencer publishes its plans, progress, and runs.
- **TPPA, iPolar, DARV, Mount Pointing Model**: future; only their routes start them, and TPPA, iPolar, and DARV need a person adjusting the mount.
- **Flat Wizard**: admitted under a reservation, unattended: with a flat panel, and a wheel for several filters, so no manual step waits for a person.
- **Matched Flats**: admitted under a reservation that holds every device of its run, which then reserves and releases nothing, so a run of the night can take the flats of its lights at its end.
- **Dark Library Wizard**: future; its manual steps wait for a person, which unattended automation cannot assume.
- **Plate solving, stacking**: future; not needed until the sequencer itself, and read-only and analysis services need no operation contract.

## Gaps

- `api/src/composition.test.ts` proves the composition with direct calls of the services and with a run of the Sequencer over the simulator's camera, wheel, and mount, two targets through four filters whose frames name their object, filter, pointing, and pier side; part of it runs only with `RUN_ALL_TESTS`. Guiding, Auto Focus, and Target Centering inside a run are proven with fakes of their services only, since they need a calibrated and plate-solved simulator.
- The physical exclusivity of a camera and its integrated filter wheel is not simulated, since the simulator's devices are separate hardware; the arbiter's own tests cover shared keys.
