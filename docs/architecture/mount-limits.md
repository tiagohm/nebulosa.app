# Mount Limits

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

Mount limits hold every mount to where it may point. Two sources set them:

- **Declared on the mount's equipment:** a minimum and maximum altitude, a declination range, and how far a German mount may track past the meridian.
- **The site's horizon:** the local horizon of obstructions of the observing site the mount stands at.

They are checked before every slew, and tracking is stopped once the mount goes past them.

They are `MountLimits` (`api/src/mountlimits.ts`), a service of the server, with the pure rules in `api/src/mountlimits.policy.ts`. In the web, the limits are edited with the mount's equipment in the Inventory, and the horizon with the site in Settings → Observing Sites.

## Purpose

A mount must not point at the pier, the trees, or the roof, whether a person or an unattended run commands it. The limits say where it may point, once, for every feature that moves it.

## Relations

- **What it reads:**
    - the declared limits of the [equipment](equipment-identity.md) a mount resolves to;
    - the horizon of the saved [observing site](observing-sites-and-time-zones.md) at the position the mount reports;
    - the toolkit's limit and horizon-mask evaluation, and its geodesic distance on the ellipsoid to match the site.
- **Who asks it before a slew:**
    - the mount commands, so every GoTo, flip, and Sky slew, and through them Mount Remote Control and the [Meridian Flip Executor](meridian-flip-executor.md);
    - [Target Centering](target-centering.md);
    - the GoTo dithers of Camera Acquisition;
    - the sessions of the [Mount Pointing Model](mount-pointing-model.md), whose plan also keeps inside the limits;
    - enabling tracking.
- **The watcher:** it watches every connected mount and stops its tracking through the mount manager, outside the arbiter.
- **Who asks it after a stop:** Camera Acquisition, before each frame of a LIGHT capture of the mount (see [Capture Frames](capture-frames.md)).
- **Notifications:** a stop at a limit becomes a [Notification](notifications.md).
- **The Meridian Flip Executor:** reads the limit past the meridian, so a flip ends before it (see [Meridian Flip Executor](meridian-flip-executor.md)).
- **Persistence:** the limits and the horizon are persisted with the equipment and the site; the service itself persists nothing.

## Rules and Limitations

- **Always in force:** the limits and the horizon apply whenever they are set, survive a restart, and need nothing enabled.
- **Which site:** the one the mount reports. Its horizon applies only when the reported position is within a kilometer of a saved site, which Send Active Site to Mount guarantees. The profile's active site is never used.
- **No site reported:** only the declination is judged for a mount that reports no site. A slew of such a mount with altitude limits is refused.
- **Minimum altitude:** the higher of the declared minimum (0° when absent) and the horizon at the azimuth of the target.
- **Units:** altitudes are geometric, without refraction; declinations are of date.
- **Crossing while tracking:** the watcher stops tracking once and notifies, as a stop is a safety command, and sends the stop once more, with a notification of its own, when the mount still tracks a while after it. Whatever holds the mount is not cancelled: the stop is remembered until the mount tracks again, and a LIGHT capture that snoops the mount fails before its next frame (see [Capture Frames](capture-frames.md)); guiding fails on its own. Nothing parks.
- **Re-enabling tracking:** enabling tracking where the mount points outside the limits is refused.
- **Not checked before moving:**
    - manual motions (nudges, TPPA, DARV, iPolar), which only the watcher catches while tracking;
    - a slew of a driver's own panel or of another client of the INDI server;
    - the path of a slew, only its target.
- **Past the meridian:**
    - It is judged by the side of the pier the mount reports: past the meridian is west of it on the west side, where the mount points east, and east of it on the east side.
    - It is not judged until a few seconds after the mount last moved, since a driver may report the side of the pier late after a slew.
    - It protects the pier when a flip does not happen: the watcher stops tracking beyond it, and re-enabling tracking there is refused.
    - A slew is never judged on it, since the mount chooses its side when it slews.
    - A negative limit stops the mount before the meridian, for a setup that collides earlier.
    - It needs a German equatorial mount that reports a site and its pier side; for any other, it is not judged, and the Inventory says why.
    - The firmware limit the operator enters for the Meridian Flip Executor is a separate value, never enforced here.
