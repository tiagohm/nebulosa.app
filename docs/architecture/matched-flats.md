# Matched Flats

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

Matched Flats takes, after a night of captures, the flats each configuration of the saved lights of a camera needs, unattended. A configuration is a group of lights with the same binning, gain, offset, readout mode, rotator, and mechanical angle, together with the filters they went through.

It is `MatchedFlatsSessions` (`api/src/matchedflats.ts`), with the pure grouping in `api/src/matchedflats.policy.ts`. In the web, it is the Flats for the Lights section of the [Flat Wizard](flat-wizard.md) panel (`web/src/camera/MatchedFlatsSection.tsx`).

## Purpose

A flat corrects the vignetting and dust of the optical train its lights saw, and a rotator turned since the lights moves them. Taking the right flats by hand after a night means:

- remembering every filter, binning, gain, and angle used;
- turning the rotator back to each angle;
- running the Flat Wizard once per configuration.

Matched Flats reads that from the saved frames and does it in one unattended run.

## Relations

- **What it reads:**
    - the saved lights of the camera's captures, with what their capture used, from [Capture Frames](capture-frames.md), by the [equipment](equipment-identity.md) of the camera;
    - for each filter, the flat masters the [Calibration Library](calibration-library.md) already matches, so the operator leaves out what is done.
- **What it holds:** one reservation for the whole run, over the camera, the filter wheel, the focuser of the [Focus Offsets](focus-offsets.md), the flat panel, the cover, and the rotator of the Equipment Setup (see [Operation Lifecycle Rules](operation-lifecycle-rules.md)). A caller inside the process can admit a run under a reservation of its own that holds those devices; the run then reserves and releases nothing.
- **What it moves:** the rotator, through the rotator commander, back to the mechanical angle of each configuration.
- **What takes the flats:** for each configuration, one [Flat Wizard](flat-wizard.md) session admitted under the reservation, with the camera settings of the configuration and the form settings of each filter of the same name. The wizard moves the wheel with the focus offsets, lights the panel, closes the cover, trains its values, and registers the flats in the library.
- **Notifications:** an end that completed or failed becomes a [Notification](notifications.md).
- **Persistence:** runs live in memory, the latest one per camera.

## Rules and Limitations

- **The lights it knows:** only the lights saved after their captures recorded what they used; older ones match no configuration and are counted apart.
- **Rotator angle of the flats:** each Flat Wizard session snoops the rotator it turned, so its flats record the angle of their lights.
- **Configurations:**
    - Lights are grouped by mechanical angle, across north too, so that each lies within a quarter of a degree of the angle of its configuration, the mean of theirs, and the flats taken there stay within the half degree the library matches them with; lights at the same angle are never split.
    - The angle is the one the rotator reported, so a sync of the rotator since the lights changes what it means.
    - Only the rotator is restored: the focus follows the focus offsets of each filter, as in the Flat Wizard.
- **Unattended:** a run needs a flat panel, and a cover it is given must open and close. A configuration taken at a rotator angle needs the setup's rotator. A filter the wheel no longer names is left out, and a configuration with none is skipped. Under a caller's reservation, a configuration through several filters without a wheel is refused before anything moves.
- **Flats in the library:** the master count of a filter is of masters at the configuration's angle; masters that record no angle, such as older ones or imported files without one, are counted apart, since they may have been taken at another angle.
- **Stop and failure:** a stop ends the Flat Wizard session or the turn in progress and the run. A cancellation of that session or turn from outside the run, such as its own Abort, a server stop, or a caller or [Safety](safety.md) cancelling the reservation, ends the run the same way. A configuration that failed is recorded and the run goes on. The rotator is left at the last angle.
