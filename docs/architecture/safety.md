# Safety

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

Safety watches the safety monitor of an observatory and, once the monitor has read unsafe for a delay, shuts the observatory down in order. It takes the guarded devices back from whatever holds them, then parks the mount, closes the cover, closes the dome or roll-off roof, and may warm the cameras up.

It is `SafetyService` (`api/src/safety.ts`), a long-lived service of the server. Its decisions from the readings are the pure reducer `api/src/safety.policy.ts`. In the web, the Safety tool (`web/src/tools/safety/`) arms it and shows it, and the status bar shows its state while it is armed.

## Purpose

An unattended night needs one authority that closes the observatory when rain or clouds come, whatever is running at the time. Safety is that authority. It works with or without a sequencer.

## Relations

- **What it watches**:
    - a safety monitor (`safetyMonitor`), managed in [Equipment Control](equipment-control.md);
    - its connection, through the events of the server.
- **What it commands**: the devices of the Equipment Setup it was armed with:
    - the mount, through the mount commands;
    - the dome or roll-off roof, through the dome commands;
    - the cover, through the cover commands;
    - the cameras, through [Camera Cooling](camera-cooling.md).
- **Preemption**:
    - It stops the guiding sessions of the guarded cameras through [Guiding](guiding.md).
    - It cancels the operations and reservations holding the guarded devices through the operation coordinator and the arbiter. This includes captures, Auto Focus, the wizards, Target Centering, and the [Meridian Flip Executor](meridian-flip-executor.md).
- **Arming**: the web sends the monitor, the devices of the setup's roles, and the policy. The policy is a preference of the profile, keyed by the safety monitor's equipment; the warm-up comes from the cooling form of the main camera.
- **Interlocks**: the dome and mount commands of [Equipment Control](equipment-control.md) and the writes of [INDI Properties](indi-properties.md) ask it before moving a guarded dome or mount.
- **Notifications**: its transitions become [Notifications](notifications.md).
- **Persistence**: nothing of an arm is persisted.
- **Weather station**: managed as a device, but Safety does not read it.

## Rules and Limitations

- **Arming**:
    - Safety is armed explicitly, once per physical safety monitor.
    - A restart of the server leaves it disarmed, and nothing re-arms it.
    - A tab, a profile, or a reload never arms or disarms it.
- **Reading the monitor**:
    - Only an explicit safe status reads safe.
    - A disconnected or removed monitor reads unsafe, and so does the lost connection of an armed monitor.
    - A connection closed on request disarms the monitors it provided.
- **When a shutdown starts**:
    - The unsafe delay debounces the readings.
    - A shutdown starts once per unsafe episode.
    - An unsafe reading while recovering starts a new episode, which shuts down again.
- **What a shutdown takes over**: it may cancel any operation and any reservation on the guarded devices, as a stop does, which ends [Dome Slaving](dome-slaving.md) of the dome. While its steps run, it holds the free devices under a reservation of its own.
- **How its steps run**:
    - The steps run in order, and a failed one never stops the next.
    - Nothing is retried.
    - A device still held when the preemption times out is not commanded.
- **Roll-off roof**: it closes only over a mount that reports parked: by its shutter, or by parking when it has no shutter, as INDI roll-off drivers do.
- **Interlocks while armed**: the manual commands and INDI writes that would do these things are refused:
    - opening the guarded dome's shutter, or unparking a roll-off roof, while the state is not safe;
    - moving a roll-off roof either way while the guarded mount does not report parked;
    - unparking the guarded mount under a roll-off roof that is not open.

    Closing a dome that is not a roll-off roof is never refused. A device no armed monitor guards, and the commands of a driver's own panel or of another client of the INDI server, are not interlocked.

- **Safe again**: after an unsafe episode, the monitor must read safe for the safe delay before the state is safe. Nothing is reopened, unparked, or resumed.
- **Changing an armed monitor**: a policy change applies to an armed monitor only when sent, and a shutdown in progress keeps the policy it started with. The devices an arm guards are fixed when it is armed.
