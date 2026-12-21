# Focus Offsets

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

A focus offset is the focuser displacement, in steps of one focuser, that keeps the image in focus through one filter of a wheel; a filter change moves the focuser by the difference of the offsets of the two filters.
The offsets are a relation of the Equipment Setup (`web/src/equipment/focusoffsets.ts`, `web/src/equipment/FocusOffsetsRelation.tsx`), kept in the profile.
The change itself is `api/src/focusoffsets.ts`, used by the wheel commands (`api/src/wheels.ts`), and the calibration from Auto Focus is `api/src/focusoffsetcalibration.ts`, with its section in the Auto Focus panel (`web/src/camera/FocusOffsetCalibrationSection.tsx`).

## Purpose

Filters of different thickness and passband move the plane of best focus, often by more than the critical focus zone.
With the offsets of a filter set known, a filter change keeps the focus, so the operator does not run Auto Focus after every change, Auto Focus can focus through a brighter filter and come back, and flats are taken at the focus of their filter.

## Relations

- A relation of the Equipment Setup (see the [Glossary](../ARCHITECTURE.md#glossary)), kept in the profile by the equipment of the Filter Wheel and of the Focuser, and synchronized as a preference (see [Persistence and State](persistence-and-state.md)); a calibration saves into it only when the operator saves.
- A filter change of [Equipment Control](equipment-control.md) applies them, holding the wheel and the setup's Focuser in one operation, and is refused while the setup's Main Camera is busy.
- The [Flat Wizard](flat-wizard.md) applies them with each change of its wheel, holding the focuser too.
- Camera Acquisition ([Capture Frames](capture-frames.md)) applies them when it changes to the filter chosen for its frames, before its first frame, holding the focuser only until the change stood.
- [Auto Focus](auto-focus.md) applies them to focus through a focus filter and return to the filter in place, and the [Meridian Flip Executor](meridian-flip-executor.md) inherits that through its Auto Focus settings.
- [Target Centering](target-centering.md) applies them to solve through a solve filter and return to the filter in place, changing the wheel alone when either offset is unknown; the Meridian Flip Executor inherits that through its Target Centering settings.
- The calibration runs [Auto Focus](auto-focus.md) and filter changes under one reservation of the camera, its focuser, and the wheel (see [Operation Lifecycle Rules](operation-lifecycle-rules.md)).
- Moves the focuser through the backlash-compensated mover of the focuser commands, whose reachability check refuses a target outside the travel before anything moves.

## Rules and Limitations

- Offsets are relative: only differences matter, and the change moves the focuser from where it stands, which assumes it is in focus for the filter in place.
- They are applied only inside a filter change, computed on the server from the slot the wheel reports once the change holds it; the tab sends the offsets it resolved when the change started.
- A slot without an offset is unknown, never zero: a change from or to it moves only the wheel.
- The [Dark Filter](dark-filter.md) of the setup never has an offset, even one saved before it was designated, so a change to it moves no focuser and a change from it keeps the focus of the filter in place before it; the calibration never measures it.
- An offset keeps the slot name it was entered for; once the wheel names the slot otherwise, it is unknown until entered again or kept for the new name.
- The wheel moves first, since it cannot be stopped; a focuser target outside the travel refuses the change before anything moves, and a focuser failure after the wheel moved names the new filter and leaves the error to the operator, without compounding at the next change.
- Offsets are in the logical counter of one focuser; another focuser has its own table, and a sync of the counter does not invalidate them. No conversion to microns, and no import from drivers; [Temperature Compensation](temperature-compensation.md) keeps the move of a filter change as an outside move.
- The calibration takes each offset as the best focus through the filter minus the mean of the reference before and after it, the median over the rounds; a failed Auto Focus loses its samples, and a failed filter change ends it.
- The simulated filter wheel moves the best focus of the simulated camera by a shift per filter, set in its Simulation properties and none by default, so the offsets measured against an unchanged simulator are noise around zero.
