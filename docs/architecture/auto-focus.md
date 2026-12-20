# Auto Focus

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

Auto Focus finds the best focuser position for one camera by sweeping the focuser, measuring the stars of a frame at each position, and fitting a curve to them.
The session lives in `api/src/autofocus.ts` and runs the toolkit's auto focus runner, which owns the sampling, the fitting, and the best position.
The web tool is a camera operation of the Capture camera tabs (`web/src/images/AutoFocusTool.tsx`, `web/src/camera/AutoFocusPanel.tsx`).

## Purpose

Focus shifts over a night, and soft stars cost every later frame, solve, and guide step.
Auto Focus gives the operator, and the automations that run unattended, a measured best focus instead of a visual guess, verified by one more frame taken there.

## Relations

- Holds the camera, the focuser, and the filter wheel it snoops in one operation for the whole session (see [Operation Lifecycle Rules](operation-lifecycle-rules.md)); the mount is not held.
- Moves the focuser through the backlash-compensated mover of the focuser commands, and can move it back to the start after a stop.
- Takes its frames through the shared camera capturer with the camera settings of the focus frames of the camera (those of Camera Acquisition, with the gain, offset, binning, or readout mode the role overrides) and its own exposure time, snooping the setup's mount, filter wheel, and rotator into them.
- Measures each frame with [Star Detection](star-detection.md), using the profile's detection settings.
- Records every frame in the [Capture Frames](capture-frames.md) registry so the camera tab shows it; frames are auxiliary and never saved as captures.
- Focuses through a focus filter with the [Focus Offsets](focus-offsets.md) of the Equipment Setup when asked, changing the wheel to it and back; the [Dark Filter](dark-filter.md) is never one, and the panel warns while the wheel stands at it.
- The [Meridian Flip Executor](meridian-flip-executor.md) composes it inside its reservation after a flip, and the calibration of the [Focus Offsets](focus-offsets.md) runs it through each filter.
- An [Equipment Control](equipment-control.md) stop of either device cancels it, and its outcome raises a [notification](notifications.md).
- Reads the thermometer of the Temperature compensation relation of the Equipment Setup at every sample (the focuser's probe, another device's, or the Weather Station), and the altitude of the snooped mount when it ends.
- Saves every run that completed or failed in the Auto Focus history of the operational database, by the [equipment](equipment-identity.md) of its focuser (see [Persistence and State](persistence-and-state.md)); the panel lists it, and the operator excludes a run from what reads it.

## Rules and Limitations

- Nothing of the curve is fitted in `api` or `web`; the toolkit's runner is the only judge of it. The temperature coefficient of a focuser is fitted in `api` from the history with the toolkit's robust regression, one change per °C shared by every filter, with an intercept per filter so the focus offsets never pass for a drift, from the runs that read the kind of thermometer of the newest one; it needs several runs through filters focused more than once, over a span of temperature within one filter, and it is saved into the Temperature compensation relation only when the operator asks.
- A caller inside the process can admit a session under a reservation that holds the camera, the focuser, and the snooped wheel; every operation of the session, the move back and the return to the filter in place included, then runs inside it.
- Focusers that only move relatively are refused.
- The web refuses a run whose first pass would leave the travel the focuser reports; a sweep that later extends past it fails. The session names that cause and a rejected curve apart from other failures, and says whether the focuser stands at its start position afterwards.
- One frame per position, no repeated samples.
- A filter of the setup's wheel may have an exposure of its own, used when the session focuses through it, its focus filter or else the filter in place; it keeps the name of the slot it was entered for, and a slot named otherwise takes the exposure of the form. The server chooses it as the session starts, so a session a caller asked for earlier, such as the refocus of the [Meridian Flip Executor](meridian-flip-executor.md), takes the exposure of the filter in place then. The calibration of the focus offsets runs every filter with the exposure of the form.
- The filter wheel is moved only to focus through a focus filter: both the focus filter and the filter in place need an offset, the wheel returns to the filter in place once the session ends, the focuser taking off the steps the change to the focus filter applied, all of them or the part a stop let it apply, and a stop returns it only when it restores the start position; a session a caller's drain or revocation cancels puts the start position, when it restores on stop, and the filter in place back before it releases them, which a reservation given up for good refuses and the session records.
- A slew during a session goes unnoticed, since the mount is not held.
- Sessions live in memory and do not survive a restart; only the outcome of a run that completed or failed is kept, never its frames, and a stopped run is not kept.
- A focuser, or a wheel, without equipment records nothing against it: a focuser without one keeps no history, and a run through a wheel without one matches no later start.
- Starting at the last focus moves the focuser, before the sweep, to the best focus of the newest kept run of the same focuser through the same filter of the same wheel, corrected to the present temperature only by the coefficient of the relation and only when the run read the same kind of thermometer; the sweep, and the start position a failure or a stop restores, the move to it included, are then that position. A run whose corrected position, or its backlash compensated move, is outside the travel, or no matching run, leaves the focuser where it stands.
