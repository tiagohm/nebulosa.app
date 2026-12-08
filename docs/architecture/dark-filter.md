# Dark Filter

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

The dark filter is the slot of the setup's Filter Wheel the operator designates as holding an opaque blank, which the light-blocked frames of the Main Camera move the wheel to and back from.
The designation is a relation of the Equipment Setup (`web/src/equipment/darkfilter.ts`, `web/src/equipment/DarkFilterRelation.tsx`), kept in the profile.
Camera Acquisition goes through it for its DARK and BIAS frames with `api/src/darkfilter.ts`, composed by `api/src/captures.ts`, and the [Dark Library Wizard](dark-library-wizard.md) uses it as one of its light protections.

## Purpose

Most cooled CMOS cameras have no mechanical shutter, so their darks and biases need something outside the camera to block the light.
An opaque blank in the wheel is the one barrier the application can operate by itself, which makes darks and biases possible with nobody at the telescope, and returning to the imaging filter afterwards removes the forgotten cap.

## Relations

- A relation of the Equipment Setup (see the [Glossary](../ARCHITECTURE.md#glossary)), kept in the profile by the equipment of the Filter Wheel, without a focuser, and synchronized as a preference (see [Persistence and State](persistence-and-state.md)).
- Camera Acquisition (see [Capture Frames](capture-frames.md)) reserves the wheel from its admission to its end, moves it with the commander of the wheel commands, and lends it with the camera when a tool pauses the capture; a caller composing tools admits it under a reservation that holds the wheel.
- The [Dark Library Wizard](dark-library-wizard.md) takes its dark slot from the designation.
- [Focus Offsets](focus-offsets.md) give the slot no offset, and Equipment Control changes to it without one.
- The [Flat Wizard](flat-wizard.md), the focus filter of [Auto Focus](auto-focus.md), the solve filter of [Target Centering](target-centering.md), and the calibration of the focus offsets never use it.
- Camera Acquisition for light frames, Auto Focus, [Target Centering](target-centering.md), [TPPA](tppa.md), and the Flat Wizard warn while the wheel stands at it.
- The [Meridian Flip Executor](meridian-flip-executor.md) does not refocus after a flip that paused a capture of light-blocked frames, and refuses a flip whose solve or focus filter is the dark filter, as Target Centering and Auto Focus do.

## Rules and Limitations

- The designation is the operator's assertion, never inferred: a slot whose name says it is dark is only proposed, and nothing proves the blank is opaque.
- It is used only for the DARK and BIAS frames of the Main Camera; a light or flat frame through it is refused.
- The designation keeps the slot name it was made for; once the wheel names the slot otherwise it is stale and unusable until designated again or kept for the new name, and the server refuses a stale request before anything moves.
- The moves never apply focus offsets nor hold or move the focuser, so the focus after the darks is the focus of the filter in place before them.
- Camera Acquisition checks the wheel before every frame, moving it back once when it left, and a frame that ended with the wheel away from the slot fails the capture, since it may hold light.
- The previous slot is restored once the capture ended, and before a drain of the caller's reservation resolves when the drain ends the capture; a reservation given up for good refuses it, and a restore that fails is reported with the outcome and never fails a capture that succeeded.
- Camera Acquisition makes no claim about light leaks and analyzes nothing; most wheels are not light-tight, and only the Dark Library Wizard examines its frames for light.
- A wheel built into the camera cannot move beside the capture's hold of the camera, so Camera Acquisition refuses it; the Dark Library Wizard can use it.
- The camera's own shutter is not modelled, so the dark filter is offered whether or not the camera has one; a session lost to a restart leaves the wheel at the dark filter, which the warnings of the light-taking tools show.
