# Equipment Control

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

Equipment Control is the manual control of the Equipment destination of the rail, where the rig is prepared: its Devices tab lists the devices of the active profile's open connections, by connection, one entry per physical device, with the controls of each interface, read-only diagnostics, and the INDI views of the devices an INDI server reports, and its Overview tab says whether the rig is ready. The destination frames two more tabs it does not own: Setup, the Equipment Setup ([Equipment Identity](equipment-identity.md)), and Observatory, the tools that guard and serve the rig (`web/src/equipment-control/EquipmentWorkspace.tsx`).
It lives in `web/src/equipment-control/`, and every command goes through `api` under the shared command contract of `api/src/commands.ts`.

## Purpose

It is the operator's place for direct manual control and inspection of each device: connecting, cooling, moving, parking, stopping, and seeing what a driver reports, including devices no other feature manages.

## Relations

- Commands follow the command contract: settings answer once the driver reports them, and motions run as operations under the [Operation Lifecycle Rules](operation-lifecycle-rules.md); held manual motions such as a mount nudge or a dome rotation share the leases of `api/src/leases.ts`.
- Reads the device managers of the toolkit through `DeviceRegistry`, including its `ThermometerManager` for sensor temperatures.
- Hosts the controls of [Camera Cooling](camera-cooling.md) on the page of a camera.
- Hosts the [INDI Properties](indi-properties.md) and [INDI Messages](indi-messages.md) views of a device.
- Device links of the camera operations, [Mount Remote Control](mount-remote-control.md), the [Mount Pointing Model](mount-pointing-model.md), the status bar, and [Notifications](notifications.md) open a device here.
- Its Overview shows the readiness of the rig (the site, the connections, the devices of the setup connected, the cooling, what asks for attention, Safety), each item opening what fixes it, over the devices of the roles of the active profile's Equipment Setup ([Equipment Identity](equipment-identity.md)), with the live reading each device header shows, and the connected devices of no role; choosing one shows it in Devices. It is a view: it connects and commands nothing.
- Its manual Flip only moves the mount and links to [Meridian Flip](meridian-flip.md).
- The server sends a mount the [observing site](observing-sites-and-time-zones.md), and with it the clock, that the operator chose for its equipment ([Equipment Identity](equipment-identity.md)) each time it connects (`api/src/mountsitesync.ts`), through the same commands as the controls, and warns of a failure through [Notifications](notifications.md); the controls and the status bar say while it is on.
- A filter change of the setup's Filter Wheel applies the [Focus Offsets](focus-offsets.md) of the setup, moving its Focuser too, unless the operator unchecks it for that change; a change to the [Dark Filter](dark-filter.md) carries none.

## Rules and Limitations

- Opening the page, switching devices, or reloading never connects, disconnects, or commands anything.
- Nothing is sent to a mount on connect unless the operator turned it on for that mount; then only what differs is sent, the site by the toolkit's `sameSite` and the clock when it was off by a few seconds when the mount reported it, or has another offset, never while an operation holds the mount, which is checked again once when an operation of it ends, and once its equipment resolves for a mount that resolved to none yet. A driver that keeps another site is warned about once, not sent it again. The clock suspends the pointing corrections, as a sent clock always does; some drivers re-initialize on a new site.
- The overview of the roles is not a status surface: it raises nothing and the status bar stays the only global status.
- Command controls are disabled while a command of the device is in flight or an operation holds it; stop buttons never are.
- Fields that type a request follow the value the device reports until the operator edits them, so a command never starts from a value read when the page opened.
- Disconnecting a device asks first while an operation holds it or it reports an activity a disconnection would leave out of reach (a motion, tracking, a cooler on).
- A stop never waits for a lease: it cancels whatever holds the physical device and stops its motion; a filter wheel has no abort, and a guide pulse stop never cancels another operation of the mount.
- The mount type is unknown until reported, and only alt-azimuth is evidence against a polar alignment.
- Drivers differ: Alpaca mounts only go home, Alpaca domes cannot unpark or rotate manually, Alpaca focusers have no sync or reverse, and Alpaca rotators have no home.
- Pier side and the INDI Alignment Subsystem are shown read-only, and power and GPS devices are not managed; all of them can still be written in INDI Properties.
- A safety monitor reads safe only on an explicit safe status: an unknown, warning, or alert status, and a disconnected monitor, read as unsafe. It may be a device of its own or the safety status of another device, such as a dome or a weather station, which exists only while that device is connected. It fills no role of the Equipment Setup: the Safety tool chooses it as a source.
- A dome follows the mount either by its driver's slaving or by [Dome Slaving](dome-slaving.md) of Nebulosa, never both; while either runs, its motions are refused from the controls.
- A focuser follows the temperature by [Temperature Compensation](temperature-compensation.md) of Nebulosa, started from its controls; its manual moves stay allowed and are kept.
- A safety monitor reading unsafe commands nothing by itself; only an armed [Safety](safety.md) shuts the observatory down, and while armed it refuses opening the guarded dome when unsafe and the roll-off roof and mount motions its interlocks forbid, which the controls show as refusals.
- A weather station shows only what it reports, never compared with a threshold by Nebulosa; when its driver judges its critical sensors against its own limits, the station also shows that judgement as safe or unsafe, which keeps its last value when a read fails. That judgement feeds [Safety](safety.md) when the Safety tool chooses the station as a source, and its turn to unsafe is a [notification](notifications.md) whether Safety is armed or not.
