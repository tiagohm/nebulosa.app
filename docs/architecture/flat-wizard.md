# Flat Wizard

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

The Flat Wizard acquires FLAT frames for one camera, filter after filter: it searches the exposure that brings each filter to its target level with trial frames, or the brightness of the flat panel at a fixed exposure, then takes the final frames and keeps only the accepted ones.
The session lives in `api/src/flatwizard.ts` and measures every frame on a worker of its own (`api/src/flatwizard.analysis.ts`) in the digital numbers of the file.
The web tool is a camera operation of the Capture camera tabs (`web/src/images/FlatWizardTool.tsx`, `web/src/camera/FlatWizardPanel.tsx`).

## Purpose

Flats correct vignetting and dust, and each filter needs its own set at a well-exposed level.
The wizard removes the trial and error of finding that exposure and the bookkeeping of the frames, so the operator gets a homogeneous, verified set per filter ready for the Calibration Library.

## Relations

- Holds the camera, and the filter wheel, flat panel, and dust cover the request names, in one operation from start to end, including while it waits for the operator (see [Operation Lifecycle Rules](operation-lifecycle-rules.md)).
- A caller inside the process can admit a session under a reservation that holds those devices; every operation of the session, the cleanup of the panel and the cover included, then runs inside it. [Matched Flats](matched-flats.md) does so for each configuration of the night's lights, from the Flats for the Lights section of its panel.
- With the [Focus Offsets](focus-offsets.md) of the Equipment Setup, holds the setup's focuser too and applies them with each change of the wheel, so each filter is flat-fielded at the focus of its lights.
- Writes the focal length of the main telescope of the Equipment Setup into the flats of the Main Camera, as Camera Acquisition does into its frames ([Capture Frames](capture-frames.md)), so the [Calibration Library](calibration-library.md) groups them with the lights of the same optics.
- Never takes flats through the [Dark Filter](dark-filter.md) of the Equipment Setup, and warns while the wheel stands at it.
- Without a wheel or a panel, the operator changes the filter or readies the light, and only an explicit confirmation of that step resumes the session.
- Takes its frames through the shared camera capturer with its own camera settings, snooping the wheel into them, and shows each one through the [Capture Frames](capture-frames.md) registry.
- Registers every published flat in the [Calibration Library](calibration-library.md) against the equipment of the camera ([Equipment Identity](equipment-identity.md)); a camera not linked to an equipment is refused.
- When asked, hands the frames of each completed filter to the library at the end, which may queue a master flat per filter; the wizard builds no master itself.
- Opens the [Dark Library Wizard](dark-library-wizard.md) form prepared with matching dark-flats, moving nothing.
- Keeps the trained flat values in the operational database (see [Persistence and State](persistence-and-state.md)), by the [equipment](equipment-identity.md) of the camera and of the panel.
- Its manual steps, cleanup warnings, and outcome raise [notifications](notifications.md).

## Rules and Limitations

- A filter searches either the exposure at a fixed brightness, or the brightness of the panel at a fixed exposure, which needs a panel; the light found stays constant for its final frames. There are no sky flats.
- A session admitted under a reservation runs unattended: it is refused without a panel, or with several filters and no wheel, since a manual light or filter change waits for a person; without a wheel it takes its only filter as it is.
- A published frame is never replaced or modified, and published frames stay whatever the session ends in.
- A frame records the angle of the rotator the session snoops, which the [Calibration Library](calibration-library.md) matches flats to lights by.
- A light the session switched on is switched off, and a cover it closed is opened again, before the session releases them, also while a caller pauses its reservation; what could not be restored, such as under a reservation its holder gave up, is reported.
- Without a wheel, the filter name only names the files and the session; it is not written into the FITS header. With one, a published flat carries `FILTER` even when the camera's driver cannot snoop the wheel, such as a wheel on another INDI server.
- Sessions live in memory and do not survive a restart; the trained flat values do.
- A trained value belongs to one configuration: the camera and panel, the filter name, binning, gain, offset, readout mode, the search, and the brightness or exposure that stays fixed. A filter starts its search at it, and when that first trial lands in the target no search follows; otherwise the search goes on from it. Every filter that completes trains its configuration again, and a panel without equipment trains nothing.
