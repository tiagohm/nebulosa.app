# Safety

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

Safety watches the safety monitor of an observatory, or a weather station that judges its own readings, and, once the monitor has read unsafe for a delay, shuts the observatory down in order. It takes the guarded devices back from whatever holds them, then parks the mount, closes the cover, closes the dome or roll-off roof, and may warm the cameras up.

It is `SafetyService` (`api/src/safety.ts`), a long-lived service of the server. Its decisions from the readings are the pure reducer `api/src/safety.policy.ts`. In the web, the Safety tool (`web/src/tools/safety/`) arms it and shows it, and the status bar shows its state while it is armed.

## Purpose

An unattended night needs one authority that closes the observatory when rain or clouds come, whatever is running at the time. Safety is that authority. It works with or without a sequencer.

## Relations

- **What it watches**:
    - a safety monitor (`safetyMonitor`), or a weather station (`weather`) that judges its readings, managed in [Equipment Control](equipment-control.md) and assigned to the safety monitor role of the Equipment Setup;
    - its connection, through the events of the server.
- **What it commands**: the devices of the Equipment Setup it was armed with:
    - the mount, through the mount commands;
    - the dome or roll-off roof, through the dome commands;
    - the cover, through the cover commands;
    - the cameras, through [Camera Cooling](camera-cooling.md).
- **Preemption**:
    - It stops the guiding sessions of the guarded cameras through [Guiding](guiding.md).
    - It cancels the operations and revokes the reservations holding the guarded devices through the operation registry, the coordinator, and the arbiter. This includes captures, Auto Focus, the wizards, Target Centering, the [Meridian Flip Executor](meridian-flip-executor.md), and a caller that holds a reservation with nothing running inside it.
- **Arming**: the web sends the monitor, the devices of the setup's roles, and the policy. The policy is a preference of the profile, keyed by the safety monitor's equipment; the warm-up comes from the cooling form of the main camera.
- **Interlocks**: the dome and mount commands of [Equipment Control](equipment-control.md) and the writes of [INDI Properties](indi-properties.md) ask them before moving a dome or mount.
- **Roll-off roof**: declared on the equipment of the dome in the Inventory ([Equipment Identity](equipment-identity.md)), with the mounts under it; the interlocks and the shutdown read it from there.
- **Notifications**: its transitions become [Notifications](notifications.md).
- **Persistence**: nothing of an arm is persisted.

## Rules and Limitations

- **Arming**:
    - Safety is armed explicitly, once per physical safety monitor; a weather station and the safety monitor its driver publishes are the same one.
    - A weather station that does not judge its readings cannot be armed.
    - A restart of the server leaves it disarmed, and nothing re-arms it.
    - A tab, a profile, or a reload never arms or disarms it.
- **Reading the monitor**:
    - Only an explicit safe status reads safe; a weather station reads safe only while its driver judges its critical sensors safe, a judgement that keeps its last value when a read fails.
    - A disconnected or removed monitor reads unsafe, and so does the lost connection of an armed monitor.
    - A connection closed on request disarms the monitors it provided.
- **When a shutdown starts**:
    - The unsafe delay debounces the readings.
    - A shutdown starts once per unsafe episode.
    - An unsafe reading while recovering starts a new episode, which shuts down again.
- **What a shutdown takes over**: it may cancel any operation and revoke any reservation on the guarded devices, as a stop does, which ends [Dome Slaving](dome-slaving.md) of the dome; a revoked reservation is released even when nothing runs inside it, at once rather than once the operations it cancelled stopped, so a device of it nothing holds is free for the shutdown while another one still finishes a frame, and refuses whatever its holder asks afterwards. While its steps run, it holds the free devices under a reservation of its own.
- **Several arms**: shutdowns of arms that guard a device in common run one after the other and never take it from each other.
- **How its steps run**:
    - The steps run in order, and a failed one never stops the next.
    - The driver's slaving of the dome is switched off first, so the dome does not turn after the parking mount.
    - Each step first waits, for a bounded time, until its device comes to rest, such as a dome still turning.
    - Nothing is retried.
    - A device still held when the preemption times out is not commanded.
    - A step on a guarded device that is absent or disconnected is skipped and says so; the shutdown is then incomplete, since the hardware may still be open.
- **Roll-off roof**: a shutdown closes it only over mounts that report parked: by its shutter, or by parking when it has no shutter, as INDI roll-off drivers do. It never parks it otherwise.
- **Weather interlock, while armed**: opening the guarded dome's shutter, or unparking a declared roll-off roof, is refused while the state is not safe. Closing is never refused, and a device no armed monitor guards is not interlocked.
- **Mechanical interlock, always**: armed or not, and whoever sends the command, a reservation included:
    - a declared roll-off roof moves either way only while every mount under it that is connected reports parked; a connected mount that reports no park state counts as unparked;
    - a manual rotation of a declared roof moves the roof, opening it clockwise and closing it counterclockwise as INDI roll-off drivers do, and is judged as that opening or closing, the weather interlock included; rotating any other dome is never refused;
    - a mount under it unparks only under the roof connected and open;
    - a mount that is not connected is not judged.
- **Not interlocked**: the commands of a driver's own panel or of another client of the INDI server.

- **Safe again**: after an unsafe episode, the monitor must read safe for the safe delay before the state is safe. Nothing is reopened, unparked, or resumed.
- **Changing an armed monitor**: a policy change applies to an armed monitor only when sent, and a shutdown in progress keeps the policy it started with. The devices an arm guards are fixed when it is armed.
