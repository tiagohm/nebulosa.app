# Safety

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

Safety watches the safety sources of an observatory, the safety monitors and weather stations that judge safety themselves, and, once the observatory has read unsafe for a delay, shuts it down in order. It takes the guarded devices back from whatever holds them, then parks the mount, closes the cover, closes the dome or roll-off roof, and may warm the cameras up.

It is `SafetyService` (`api/src/safety.ts`), a long-lived service of the server. Its decisions from the readings, what each source reads, how the sources combine, and how the observatory moves between safe and unsafe, are the pure functions of `api/src/safety.policy.ts`. In the web, the Safety tool (`web/src/tools/safety/`) chooses its sources, arms it, and shows it, and the status bar shows its state while it is armed.

## Purpose

An unattended night needs one authority that closes the observatory when rain or clouds come, whatever is running at the time. Safety is that authority. It works with or without a sequencer.

## Relations

- **What it watches**:
    - its sources: any device that implements the safety judgement of the toolkit, a safety monitor (`safetyMonitor`) or a weather station that judges its readings (`weather`), managed in [Equipment Control](equipment-control.md); it reads them and holds none;
    - the age of the readings of a weather station, from the toolkit;
    - their connection, through the events of the server.
- **What it commands**: the devices of the Equipment Setup it was armed with:
    - the mount, through the mount commands;
    - the dome or roll-off roof, through the dome commands;
    - the cover, through the cover commands;
    - the cameras, through [Camera Cooling](camera-cooling.md).
- **Preemption**:
    - It stops the guiding sessions of the guarded cameras through [Guiding](guiding.md).
    - It cancels the operations and revokes the reservations holding the guarded devices through the operation registry, the coordinator, and the arbiter. This includes captures, Auto Focus, the wizards, Target Centering, the [Meridian Flip Executor](meridian-flip-executor.md), and a caller that holds a reservation with nothing running inside it.
- **Arming**: the web sends the sources the operator checked in the Safety tool, the devices of the setup's roles, and the policy. The sources and the policy are a preference of the profile, keyed by the equipment of the anchor (the mount, else the dome of the setup); the warm-up comes from the cooling form of the main camera. The sources are the one exception to the rule that the Equipment Setup chooses equipment: Safety only reads them, so it chooses them itself, while the devices it commands still come from the setup.
- **Interlocks**: the dome and mount commands of [Equipment Control](equipment-control.md) and the writes of [INDI Properties](indi-properties.md) ask them before moving a dome or mount.
- **Roll-off roof**: declared on the equipment of the dome in the Inventory ([Equipment Identity](equipment-identity.md)), with the mounts under it; the interlocks and the shutdown read it from there.
- **Notifications**: its transitions become [Notifications](notifications.md).
- **Persistence**: an arm is kept in the operational database by the equipment of its devices and sources (`api/src/safety.store.ts`), written when armed, when its policy changes, and deleted when disarmed; see [Persistence and State](persistence-and-state.md).
- **Equipment**: every guarded device and source must resolve to equipment ([Equipment Identity](equipment-identity.md)); equipment an arm guards or reads cannot be deleted, and a merge moves the arm to the equipment kept.

## Rules and Limitations

- **Arming**:
    - Safety is armed explicitly for one observatory, anchored to the mount it guards, or the dome when it guards no mount; it needs one of them, and an anchor, by its connection and device, is armed once.
    - Its sources and the devices it guards may each be on any open connection, such as an Alpaca safety monitor beside an INDI mount; each is read or commanded on its own.
    - It needs at least one source, each connected and judging; a weather station and the safety monitor its driver publishes are the same physical source and cannot both be chosen.
    - A source may be watched by several arms, such as two piers under one roof.
    - Every guarded device and source must be linked to equipment, since the arm is kept by equipment.
    - A restart of the server restores it, waiting until its anchor and the devices its policy commands are present again, then guarding them under their new runtime ids; a source still missing reads unavailable, so unsafe. One still waiting after the restore window is reported unprotected.
    - A tab, a profile, or a reload never arms or disarms it.
- **Reading the sources**:
    - Each source judges itself against the limits set in its driver; Safety never compares a reading with a threshold.
    - The observatory reads safe only while it has a source and every source reads safe: a source that reads unsafe, is disconnected or removed, publishes no judgement, or, for a weather station, whose readings stopped arriving for longer than a bound derived from its update period, reads unsafe. A failed sensor never makes the observatory safe.
    - A plain safety status is sent only when it changes, so a safety monitor whose driver hangs while its connection stays open is not detected; a weather station has the liveness it lacks.
    - The lost connection of an arm reads unsafe until the connection is opened again; a connection closed on request disarms the arms on it, and its close is only made once the operator, told the arm depends on it, confirmed it.
    - A source gone from its connection is followed by its equipment when it appears on another.
- **When a shutdown starts**:
    - The unsafe delay debounces the combined reading of the sources; there is no delay per source.
    - A shutdown starts once per unsafe episode, and records the sources that tripped it.
    - An unsafe reading while recovering starts a new episode, which shuts down again.
- **What a shutdown takes over**: it may cancel any operation and revoke any reservation on the guarded devices, as a stop does, which ends [Dome Slaving](dome-slaving.md) of the dome; a revoked reservation is released even when nothing runs inside it, at once rather than once the operations it cancelled stopped, so a device of it nothing holds is free for the shutdown while another one still finishes a frame, and refuses whatever its holder asks afterwards. While its steps run, it holds the free devices under a reservation of its own.
- **Several arms**: shutdowns of arms that guard a device in common run one after the other and never take it from each other.
- **How its steps run**:
    - The steps run in order, and a failed one never stops the next.
    - The driver's slaving of the dome is switched off first, so the dome does not turn after the parking mount.
    - Each step first waits, for a bounded time, until its device comes to rest, such as a dome still turning.
    - A device still held when the preemption times out is not commanded.
    - A step on a guarded device that is absent or disconnected, or lost while it ran, is skipped and says so; the shutdown is then incomplete, since the hardware may still be open.
    - Such a step waits for its device: once it is back during the same unsafe episode, those steps run again in the shutdown order, under a reservation of their own, and the shutdown reports its outcome again. A step that fails for another reason, that still cannot run once its device is back, or once the observatory is safe again, is final.
- **Roll-off roof**: a shutdown closes it only over mounts that report parked: by its shutter, or by parking when it has no shutter, as INDI roll-off drivers do. It never parks it otherwise.
- **Weather interlock, while armed**: opening the guarded dome's shutter, or unparking a declared roll-off roof, is refused while the state is not safe. Closing is never refused, and a device no arm guards is not interlocked.
- **Mechanical interlock, always**: armed or not, and whoever sends the command, a reservation included:
    - a declared roll-off roof moves either way only while every mount under it that is connected reports parked; a connected mount that reports no park state counts as unparked;
    - a manual rotation of a declared roof moves the roof, opening it clockwise and closing it counterclockwise as INDI roll-off drivers do, and is judged as that opening or closing, the weather interlock included; rotating any other dome is never refused;
    - a mount under it unparks only under the roof connected and open;
    - a mount that is not connected is not judged.
- **Same hardware twice**: the interlocks judge a dome or mount reached through a second connection by the equipment it claims, so a duplicate of a guarded dome or of a declared roof is refused like the device itself.
- **Not interlocked**: the commands of a driver's own panel or of another client of the INDI server.

- **Safe again**: after an unsafe episode, every source must read safe for the safe delay before the state is safe. Nothing is reopened, unparked, or resumed.
- **Changing an armed observatory**: a policy change applies to an arm only when sent, and a shutdown in progress keeps the policy it started with. The sources and the devices an arm guards are fixed when it is armed.
