# Dome Slaving

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

Dome slaving by Nebulosa turns a dome so its slit stays on the telescope of a German equatorial mount. The slit is computed from:

- where the mount points;
- the side of its pier;
- the site it reports;
- the geometry of the dome around it.

It holds the dome still while the Main Camera exposes, and makes every frame of that camera wait until the slit is on the telescope.

It is `DomeSlavingService` (`api/src/domeslaving.ts`), a service of the server, with the pure rules in `api/src/domeslaving.policy.ts`. In the web, it is started and stopped from the Slaving section of the dome in Equipment Control, with the geometry in the Dome geometry relation of the Equipment Setup.

## Purpose

Driver slaving computes the slit with the driver's own model, if any, and turns the dome whenever it likes, even during an exposure. An unattended night needs a dome that follows the real geometry of the tube, never moves during a frame, and is in place before every frame, whatever tool takes it.

## Relations

- **What it reads:**
    - the dome and the mount of the open connections, from [Equipment Control](equipment-control.md);
    - the geometry, a profile preference of the Dome geometry relation, keyed by the equipment of the dome and of the mount, and sent when slaving starts;
    - the toolkit's slit solution for a German equatorial mount.
- **What it moves:** the dome, through the toolkit's dome commander. It runs inside one operation that holds the dome while slaving runs.
- **The gate:** every frame of the capturer of [Capture Frames](capture-frames.md) passes through its dome-ready gate, those of [Auto Focus](auto-focus.md), [Target Centering](target-centering.md), plate solving, and the [Mount Pointing Model](mount-pointing-model.md) included.
- **Meridian flip:** the [Meridian Flip Executor](meridian-flip-executor.md) waits after a flip until it reports the dome ready.
- **Safety:** [Safety](safety.md) takes the dome back from it on unsafe, which ends it.
- **Notifications:** an end that was not asked for becomes a [Notification](notifications.md).
- **Persistence:** nothing of a running slaving is persisted.

## Rules and Limitations

- **Enabling:**
    - Slaving is enabled explicitly, once per physical dome, with the mount it follows and the camera it gates.
    - A restart of the server leaves it off.
    - A tab, a profile, or a reload never starts or stops it.
- **Exclusions:**
    - It excludes driver slaving.
    - It needs a dome that turns to an azimuth, and a mount that reports its site.
- **Manual commands:** while it runs, the dome is busy to manual commands.
- **Under a reservation:**
    - A caller inside the process, such as a sequence that holds the dome all night, can admit slaving under its reservation, which must hold the dome free of any operation.
    - Its operation then runs inside that reservation, so the dome stays busy to the caller's own commands too: closing the shutter needs slaving disabled first.
    - It ends, with no warning, soon after the reservation no longer holds the dome; until then it still holds the dome, so a caller admitting slaving again at once is refused as busy.
    - A caller pausing its other work drains its reservation preserving the slaving's root, as it preserves its guiding, so the dome keeps following through the pause; a drain that does not preserve it cancels it.
- **What ends it:** disabling it, Stop on the dome, a cancellation of its operation, Safety's shutdown, a disconnection or removal of the dome, or, for one admitted under a reservation, the release of that reservation.
- **During exposures:** the dome never moves while a gated camera exposes. A frame waits for the dome within the tolerance of the slit, and fails after a bounded wait.
- **When it stops following:** a mount that is parked, disconnected, or without a site leaves the dome where it is, and lets the frames go.
- **The geometry model:**
    - The geometry is that of a German equatorial mount whose axes meet at the displaced point, with the tube offset along the declination axis.
    - A mount whose tube is on its axes (fork, altazimuth) takes a zero offset.
    - A mount that reports no pier side is taken as on the west side.
    - The dome is a sphere and the slit a point: the width of the slit is not modelled.
- **Units:** the slit is computed at the host clock from the position of date the mount reports.
