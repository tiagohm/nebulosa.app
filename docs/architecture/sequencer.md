# Sequencer

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

The Sequencer runs one night unattended with one imaging train: it cools the camera and waits for the night, opens the observatory, visits the targets of a plan in order inside the window of each, slewing, centering, guiding, focusing, and taking exposure blocks, dithers, refocuses when due, restores lost guiding, flips at the meridian, and ends by parking, closing, taking the flats of its lights, and warming up.
It is `SequencerService` (`api/src/sequencer.ts`), with the plan model in `api/src/sequencer.plan.ts`, its persistence in `api/src/sequencer.store.ts`, the windows of the targets in `api/src/sequencer.windows.ts`, the pure decisions in `api/src/sequencer.policy.ts`, the validation of a start in `api/src/sequencer.validation.ts`, and the runner of one run in `api/src/sequencer.runner.ts`.

## Purpose

An operator writes a plan, presses Start, and goes to bed; the morning shows what each target got and why the night ended.
The progress of each block is kept across runs and nights, so a later run of the same plan skips what is complete.

## Relations

- Composes the tools through their `admit…` methods under one reservation of the arbiter per run, holding every device of the equipment setup the plan needs, and the filter wheel, focuser, and rotator whenever the setup has them (see [Operation Lifecycle Rules](operation-lifecycle-rules.md)): Camera Acquisition for each frame, [Auto Focus](auto-focus.md), [Target Centering](target-centering.md), [Guiding](guiding.md) and its dithers, the dithers of the mount ([Capture Frames](capture-frames.md)), the mount, the filter wheel with the [Focus Offsets](focus-offsets.md), the focuser, the cover, the dome, [Dome Slaving](dome-slaving.md), [Temperature Compensation](temperature-compensation.md), [Camera Cooling](camera-cooling.md), [Matched Flats](matched-flats.md), and the [Meridian Flip Executor](meridian-flip-executor.md).
- Reads the [Meridian Flip Monitor](meridian-flip-monitor.md) through the Executor's decision, the [Mount Limits](mount-limits.md), the resolution of the equipment setup of a profile (`api/src/profilesetup.ts`), the armed observatories of [Safety](safety.md), the enclosures of the [Equipment Identity](equipment-identity.md), and the plate solver's indexes ([Plate Solving](plate-solving.md)).
- Computes the windows of the targets with the visibility search of the toolkit and the night of the [Astro Weather](astro-weather.md), in the vocabulary of the [Observing Planner](observing-planner.md).
- Keeps its plans, the progress of their blocks, its runs, and the frames each run saved in the operational database ([Persistence and State](persistence-and-state.md)); a frame refers to its row of the capture frames.
- Publishes its plans, progress, and runs as server events, and the occurrences worth it (a start, an end, a failed target or Auto Focus, a flip in doubt, an end by Safety) as [Notifications](notifications.md), which the webhook forwards.
- [Safety](safety.md) revokes the reservation of a run when a shutdown needs its devices, and the run ends without its end: Safety already shuts the observatory down.
- Lives in the Sequencer workspace of the web (`web/src/sequencer/`), which mirrors the plans, their progress, and the runs, copies the settings of a plan from the forms of the active profile (`web/src/sequencer/settings.ts`), and resolves the hardware relations of the equipment setup when it starts a run (`web/src/sequencer/start.ts`); the status bar shows the runs that go on.

## Rules and Limitations

- A plan is self-contained and portable: it holds how each tool works, copied once from a profile and then its own, and the gain and offset of each block, a new block taking those of the camera's form, never a device id nor a hardware relation; focus offsets, the dark filter, the dome geometry, the temperature compensation, the focal lengths of the guide and main telescopes, and how the mount flips come from the setup when a run starts, resolved by the tab from the profile.
- Filters are named, never slotted, and compared as the focus offsets compare slot names.
- A plan is exported and imported as a file of its schema version; another version is refused, never migrated, and an import gets a new id while its targets and blocks keep theirs, without progress.
- Changing a block's filter, binning, or readout mode, or deleting it, drops its progress; the tab confirms it first. The progress of a running plan cannot be reset, since the run counts from what it started with.
- Editing a plan and following its progress are separate views; the editor never shows progress, saves each edit by itself shortly after it, and a run starts only from the plan as saved.
- A run freezes the plan it started with; edits apply to the next run, and a block changed meanwhile gets no progress for frames of its old settings.
- Each light frame is a capture of one frame, so the run decides before every frame: a stop or a Safety revocation, a lost device (waited for, bounded, then the night ends), the window closing before the frame would end, the meridian flip, guiding to restore, the filter, Auto Focus, a dither, then the frame.
- The night of a run is the Astro Weather night in progress until its sunrise, then the coming one, so a plan checked or started during the day is planned for the evening ahead.
- What a run expects next at its target (its next dither and Auto Focus, the flip, the change of target, and the end of the darkness) is read off its triggers and state at each snapshot, kept in memory only: the instants are estimates from the exposures and the measured overhead of the frames, without the time of the other actions, and nothing acts on them.
- Targets are taken in plan order, never a later one first; only the first stretch of a window that has not ended counts, and a target is never come back to.
- No frame starts that would carry the mount past the earlier of its firmware limit and its declared limit past the meridian, flip included; a flip that cannot be made, refused or failed before its motion was sent, leaves the target, and only one whose motion was sent and not established ends the night.
- A failed Auto Focus or dither only warns; a target that fails after its attempts is left, and the night goes on or ends as the plan says; a failed start, a lost device, a mount stopped at its limit, or a flip in doubt end the night with only the steps that are safe to command (park, close, let go).
- Without focus offsets, the first use of each filter focuses through it, and its focus is put back after a filter change, corrected for the temperature by the coefficient of the setup.
- A start is refused, with each remedy, when the setup lacks a device the plan needs or that device is not connected, a filter is not on the wheel or is the dark filter, a connected mount reports another site or is parked while the start does not unpark it, the start unparks the mount under a closed roll-off roof it does not open, Safety is not armed over an enclosure that has a safety source, or does not read the observatory safe and the start opens it before Safety would, the Meridian Flip Monitor of a flipping German mount is off, the solver has no index, the dithers contradict guiding, nothing is left to take, or the plan runs already; an enclosure without any safety source, and a start that opens the observatory with the Sun up, each need an acknowledgement of that run, never remembered.
- Several runs go on at once on disjoint setups, one per plan; a device held by another run refuses the start, and so does a roll-off roof one run would open or close over the mount of another, which would need an observatory coordinator.
- A stop now cuts the step in flight, which counts neither as done nor as failed, and the end it may run waits until the reservation is drained. A server that stops asks its runs to stop this way, without their end, before it cancels the operations, so no run admits new work afterwards; the runs end while the operations stop, within the same time limit.
- Nothing survives the process: a restart ends every run, recorded as interrupted, and nothing resumes it; a new run of the plan skips what its progress says is done.
- The history of the runs of a plan that ended can be deleted, with their links to the frames they saved; the files on disk and the progress of the plan stay.
- A frame taken as a capture of its own costs about half a second more than its exposure on the simulator, full frame; a real camera, whose driver may send its settings again with every capture, was not measured.
- Every frame is one operation in the history, which shortens its window for long nights.
- An Alpaca device that stops answering is not seen as lost; its frame times out instead.
