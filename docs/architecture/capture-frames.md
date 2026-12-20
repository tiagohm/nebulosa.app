# Capture Frames

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

Capture frames are the frames every camera operation takes, indexed by physical camera, and the camera tabs of Capture that show them.
`CaptureFrameRegistry` (`api/src/captureframes.ts`) records each frame, its origin operation, its storage state, the latest frame of each camera, and the history of saved frames, without holding pixels beyond the thumbnails of measured saved frames.
Camera Acquisition (`api/src/captures.ts`) also feeds the frame sinks with each of its light frames and dithers between them (`api/src/dithering.ts`).
The camera tabs (`web/src/images/cameratabs.ts`, `web/src/images/captureframes.ts`, `web/src/images/CaptureFramesCarousel.tsx`) show one frame of a camera at a time.

## Purpose

An operator needs to see what each camera just took and what it saved, whichever operation took it, and to analyze a frame without it being replaced by the next one.
The registry gives every camera one place for its frames, keeps them reachable across reloads, sleeping phones, and restarts, and lets the frames of an operation be inspected beside its results.

## Relations

- Producers: Camera Acquisition, [Auto Focus](auto-focus.md), [TPPA](tppa.md), [iPolar](ipolar.md), [Mount Pointing Model](mount-pointing-model.md), [Target Centering](target-centering.md), [DARV](darv.md), [Flat Wizard](flat-wizard.md), [Dark Library Wizard](dark-library-wizard.md), and [Guiding](guiding.md).
- Frames are documents of the [Shared Image](shared-image.md) store; the registry owns their closing and leases them to clients.
- The analyses and tools of the viewer run on the frame a camera tab shows; only the operator holds it, so a tab following the latest frame moves on while an analysis of an earlier frame runs.
- The focus and solve frames of a camera, shared by the tools of each role, take the camera settings of Camera Acquisition but the gain, offset, binning, and readout mode their role overrides, which the Acquisition section of those tools edits; the subframe is always Camera Acquisition's.
- [Live Stacking](live-stacking.md) receives Camera Acquisition frames through a frame sink and shows its stacks in the camera tab.
- [Frame Metrics](frame-metrics.md) receives them through another frame sink, and the record of a frame keeps what it measured and the thumbnail its measurement made.
- Camera Acquisition asks the [Mount Limits](mount-limits.md) whether the snooped mount of a LIGHT capture was stopped at a limit before each of its frames.
- Each frame records the equipment its camera resolved to ([Equipment Identity](equipment-identity.md)), which lists the frames of every run together and which [Image Stacking](image-stacking.md) reads back.
- [Campaigns](campaigns.md) read the saved lights of each camera with what their capture recorded and follow the registry's events; the [Night Report](night-report.md) reads those of every camera by night.
- Saved frames are rows of the operational database (see [Persistence and State](persistence-and-state.md)).
- Camera tabs follow the connected cameras of the active profile's open connections, ordered by their role in the equipment setup of the active profile.
- DARK and BIAS captures may block the light with the [Dark Filter](dark-filter.md), reserving the setup's filter wheel for the whole capture.
- Dithering is guided through the native [Guiding](guiding.md) session, or moves the mount through the setup's guide output or a small GoTo, reserving the mount and the guide output for the whole capture (see [Operation Lifecycle Rules](operation-lifecycle-rules.md)) and refusing a GoTo that the [Meridian Flip Monitor](meridian-flip-monitor.md) or the pier side says could flip the mount.

## Rules and Limitations

- A frame belongs to a physical camera (its equipment, or the connection and device ids of a camera that cannot be identified), never a role, profile, tool, or operation; a disconnected camera keeps its frames but loses its tab, which comes back on reconnection with the saved or held frame it showed.
- A frame becomes saved only once its write succeeds; saved rows are never pruned and no file is deleted with them. A saved row that changes, such as one measured later, is updated in place, never deleted and written again, so the rows that refer to it, such as the frames of a Sequencer run, are kept.
- A filename template can place frames in folders under the output directory, never outside it, and no file is ever replaced: a frame number another file already has moves the numbering past the highest number of its folder, one a frame of any capture still being saved has is skipped, while a template without a number fails the frame instead.
- The object of a capture names its frames, is kept in their records, and is written into the saved file as `OBJECT`, replacing the driver's, since the operator knows what the frame is of.
- A saved frame of a capture also records what the capture used, from its request and snooped devices rather than the header: the object, the filter in place, binning, gain, offset, readout mode, the exposure requested, and the rotator's equipment and the mechanical angle it reported. A frame whose preview was skipped records it too; the angle is the reported one, so a sync of the rotator after the frame changes what it means.
- A LIGHT frame records the field it was meant for when its capture names one (a [Sequencer](sequencer.md) run, from the target of its frozen plan, or Camera Acquisition of the Main Camera, from the campaign chosen as its Aim; see [Campaigns](campaigns.md)), never the coordinates the mount reports, which carry its pointing error. A frame records its optics when its capture names the focal length of its telescope (the main telescope of the setup, for the Main Camera and the Sequencer): that focal length with the pixel size the camera reports, else the one its equipment declares ([Equipment Identity](equipment-identity.md)).
- The filter and the pier side that name a frame are those the snooped devices report when its file is named, before its exposure.
- A capture snoops each device on its own connection. A header the toolkit composes (an Alpaca camera) carries the snooped devices of any connection, while an INDI driver only snoops devices of its own server or of the servers chained into it; so the saved file is completed with the keywords of the snooped mount, filter wheel, focuser, and rotator read when its file is named, and with the focal length its capture names (`api/src/frameheader.ts`), a keyword the driver wrote always kept. A payload the toolkit cannot complete (compressed, unknown layout) is saved as received and its record says so; the records of the frames do not depend on the header.
- A completed header loses a `CHECKSUM` the driver wrote, since the toolkit cannot recompute it; `DATASUM` stays valid.
- File names are dated in the zone of the observing site the request names, at each frame's instant, so they follow a daylight saving change; without one, the server's zone applies. A night token names the evening the night started on, one name per night.
- A LIGHT or FLAT capture of the Main Camera may name the filter its frames are taken through: Camera Acquisition changes the setup's filter wheel to it before the first frame, with the focus offsets of the setup ([Focus Offsets](focus-offsets.md)), and leaves it there. It holds the wheel for the whole capture, lending it with the camera to a tool that pauses the capture, and the focuser only while the filter changes, so [Temperature Compensation](temperature-compensation.md) keeps moving it between frames. A change that fails ends the capture before any exposure.
- Every frame of the capturer, those of the tools that take their own included, waits at the gates other services register, such as the dome-ready gate of [Dome Slaving](dome-slaving.md) and the focuser moves of [Temperature Compensation](temperature-compensation.md); a gate that refuses fails the capture. For a frame of a capture they come last, right before the exposure, after its frame sinks, dither, dark filter, and the gate of its caller, so none of those leaves the dome turning when the exposure starts.
- A LIGHT capture whose snooped mount the [Mount Limits](mount-limits.md) stopped at a limit fails before its next frame, while that mount does not track again, rather than saving trailed frames.
- A saved frame keeps the thumbnail Frame Metrics made of it until its row goes, and only the newest frames of each camera keep theirs; a preview-only frame keeps none. A card marks a frame soft only against the measured frames of its own session the strip lists.
- After a restart no camera has a latest frame and only saved frames are available; a previewed-only frame can be opened only while it is the latest of its camera or leased.
- Opening a frame never substitutes another one, and the preview may skip frames of a loop.
- Results are keyed by image id, so a frame reopened from its file shows none of the results of its first document.
- A failed dither ends the capture as failed; there is no fallback method or skipped dither, and a sink never commands the camera or fails a capture.
- The setup has no optical train: the focuser belongs to the main camera and the mount to every camera of the connection.
