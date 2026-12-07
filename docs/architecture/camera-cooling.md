# Camera Cooling

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

Camera Cooling brings a camera sensor to a temperature and keeps it there long enough to be trusted, and warms it before its cooler is switched off.
A cooling ramps the setpoint from the reported sensor temperature to a target at a rate, then waits until the readings stay inside a tolerance for a hold time; a warm-up ramps the setpoint up to a warm target, waits for the sensor to reach it, and then switches the cooler off.
The service is `api/src/cameracooling.ts`, with its pure decisions in `api/src/cameracooling.policy.ts`; its controls are in the camera page of Equipment Control (`web/src/equipment-control/controls/CameraControls.tsx`).

## Purpose

A setpoint command only tells the driver where to go: the sensor gets there over minutes, and frames taken before it settles cannot be matched with their darks.
A sensor cooled or warmed too fast can be stressed by the thermal change, and a cooler switched off on a cold sensor lets it warm on its own and gather condensation.
A cooled camera is the first step of an imaging night and a warmed one the last, so both must be available to the operator and to the automation that composes a session.

## Relations

- Sends the cooler and setpoint commands through the commander of the camera commands (`api/src/cameras.ts`), whose immediate cooler and setpoint commands stay beside it.
- Reads the sensor temperature through the `ThermometerManager` of the toolkit, and follows its updates to know the age of a reading and a temperature Alert.
- Runs every cooling and warm-up as an operation holding the camera (see [Operation Lifecycle Rules](operation-lifecycle-rules.md) and the [Device Resource Matrix](device-resource-matrix.md)), admissible under the reservation of a caller composing tools (see the [Capture–Sequencer Compatibility Report](capture-sequencer-compatibility-report.md)).
- The [Dark Library Wizard](dark-library-wizard.md) cools the camera to each group's target with the same ramp and wait, inside its own session.
- Equipment Control hosts its controls; the form is kept in the profile by the equipment of the camera (see [Persistence and State](persistence-and-state.md)).
- The status bar interrupts a cooling or warm-up through its own stop, and a failure raises a [notification](notifications.md).

## Rules and Limitations

- The temperature is the one the sensor reports; a command is only dispatched, and readings alone decide.
- The operation holds the camera from the first setpoint to the end of the wait, so no exposure starts meanwhile, as every cooling change waits for the end of an exposure.
- The timeout of a wait counts from the moment the target was commanded, so a slow ramp never consumes it.
- A warm-up never switches off the cooler of a sensor that did not reach the warm target: a timeout or a failure leaves it on at the last setpoint. A cooler already off is left alone.
- A stop ends only the cooling or warm-up of its camera, never a capture, and leaves the setpoint where the ramp left it.
- No ambient temperature is read, so the warm target is the operator's estimate of it.
- A driver that silently stops reporting temperature looks like a stable sensor; a temperature Alert fails the wait while it stands.
- Nothing survives a restart: the driver keeps the last setpoint, and nothing resumes the ramp.
