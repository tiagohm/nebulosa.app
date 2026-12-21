# Frame Metrics

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

Frame Metrics measures each light frame of a Camera Acquisition that asks for it: the stars detected, their median half-flux diameter, FWHM, eccentricity, and signal-to-noise ratio, and the sky background and its noise.
The service is `api/src/framemetrics.ts`, measuring on workers of its own (`api/src/framemetrics.analysis.ts`, `api/src/framemetrics.worker.ts`); its graph is a view of the bottom area of the camera tab (`web/src/camera/FrameMetricsGraph.tsx`), and the "Measure frames" option of Camera Acquisition asks for it.

## Purpose

A night is judged frame by frame: focus drifting with the temperature, clouds passing, wind, or a tracking fault show first as a growing HFD, a collapsing star count, or elongated stars.
Measuring every frame as it arrives lets the operator see that during the capture, and lets the [Sequencer](sequencer.md) refocus when the stars grow.

## Relations

- Receives the light frames of Camera Acquisition through the frame sink of the capture service, beside [Live Stacking](live-stacking.md) (see [Capture Frames](capture-frames.md)): a saved frame from its file once written, a Preview Only frame from the bytes the driver sent.
- Measures with the toolkit's star detector and subframe quality metrics, with the detection Live Stacking uses for its frames (see [Star Detection](star-detection.md)).
- Takes from [Live Stacking](live-stacking.md) the measurement of a frame it admits into a session that chose no masters.
- Keeps each measurement with the record of its frame in the [Capture Frames](capture-frames.md) registry, which a saved frame keeps in the operational database (see [Persistence and State](persistence-and-state.md)); the Image Inspector shows it with the frame.
- Makes a small JPEG thumbnail of each frame it measures, in the same pass, with the toolkit's area downsample and auto stretch, and hands it to the [Capture Frames](capture-frames.md) registry with the measurement; the frame strip of the camera tab shows it.
- Keeps the latest measurements of each camera in server memory for the graph of the camera tab and for the [Sequencer](sequencer.md), whose Auto Focus on a rise of the HFD reads those of the frames its run saved.

## Rules and Limitations

- Only a capture that asks for it is measured, and only its LIGHT frames; the option is off until the operator checks it.
- It never holds a capture back: each camera measures one frame at a time and only the newest frame waits, so a frame that arrives while another waits replaces it and is counted as skipped; a frame that cannot be measured is counted as failed, and nothing is notified.
- A Preview Only frame the registry never recorded, because the preview skipped it, keeps its measurement only in the latest measurements, which do not survive a restart.
- The measurements are of the raw frame, never calibrated; background and noise are fractions of the full scale of the frame, sizes are in pixels of the frame. Where they are shown, sizes are also read in arcseconds through the optics and binning the record of the frame keeps ([Capture Frames](capture-frames.md)), and the background in ADU of an integer frame; a frame whose capture named no focal length reads pixels only.
- No frame is plate-solved; only the HFD criterion of Auto Focus of the [Sequencer](sequencer.md) acts on the measurements, and a frame skipped or not yet measured simply does not count for it.
- A thumbnail is only looked at, never measured; a frame Live Stacking measures has none, and one that cannot be made never fails the measurement.
- A frame Live Stacking admits into a session that chose no masters is the same raw frame, so it is measured once, by Live Stacking, and recorded here. Only the newest frame of a camera waits for Live Stacking, and only until the next frame arrives: once Live Stacking falls behind, the frames are measured here until it answers the newest one, so the measurements never trail its queue. A frame of a session with masters is calibrated there, another frame, so both measure it; so does a frame Live Stacking ends without measuring.
