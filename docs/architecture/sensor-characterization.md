# Sensor Characterization

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

Sensor Characterization measures one or more operating points of a camera (each a gain and offset, at a readout mode and binning they share) in one session, point after point: the conversion gain, read noise, bias, full well, dynamic range, linearity, and, when asked, the dark current.
The session lives in `api/src/sensorcharacterization.ts`, its acquisition plan in `api/src/sensorcharacterization.plan.ts`, the analysis of its frames on a worker of its own (`api/src/sensorcharacterization.analysis.ts`), and the results in `api/src/sensorcharacterization.store.ts`.
The web tool is a camera operation of the Capture camera tabs in the Calibrate group (`web/src/images/SensorCharacterizationTool.tsx`, `web/src/camera/SensorCharacterizationPanel.tsx`), and the Inventory of the Equipment Setup lists the results of each camera.

## Purpose

What a camera's datasheet gives is for one gain, often not the operator's, and drifts from one unit to another; the exposure and gain choices of a night depend on the real figures, compared across the gains the operator weighs.
The tool measures them with the photon transfer method from bias, flat, and dark frames the camera itself takes, so the figures belong to that camera and that operating point.

## Relations

- Holds the camera, and the flat panel and dust cover it uses, in one manual operation from start to end, while it waits for the operator too (see [Operation Lifecycle Rules](operation-lifecycle-rules.md)).
- Takes its frames through the shared camera capturer at the binning and readout mode of Camera Acquisition, its first point at the gain and offset of Camera Acquisition and the others at those the operator adds in the panel, shows each one through the [Capture Frames](capture-frames.md) registry without saving it as a capture, and cools a camera to the temperature asked through [Camera Cooling](camera-cooling.md).
- Lights the flats with the flat panel of the setup, on the closed cover as the [Flat Wizard](flat-wizard.md) does, or with a source of the operator, the cover open; keeps the bias and darks dark with the cover of the setup or a cap of the operator, as the [Dark Library Wizard](dark-library-wizard.md) does.
- Analyzes the frames with the sensor characterization of the toolkit (`nebulosa/src/imaging/analysis/sensor`) and searches the exposure of each flat level with its flat exposure estimate.
- Keeps one result per operating point against the equipment of the camera ([Equipment Identity](equipment-identity.md)), in the operational database ([Persistence and State](persistence-and-state.md)); a camera not linked to an equipment is refused.
- Its manual steps, cleanup warnings, and outcome raise [notifications](notifications.md).
- Camera Acquisition reads the result of the operating point of its latest light, with the background [Frame Metrics](frame-metrics.md) measured, for the exposure from which the frames are sky-limited.

## Rules and Limitations

- A result is for one operating point: CMOS gain and read noise change with the gain, the readout mode, and the binning, so another point is another measurement, and a new measurement of a point replaces its result. The temperature is a fact of the measurement, never part of the point.
- Only the center of each frame is analyzed, so a session fits in the memory of its worker whatever the size of the sensor; a CFA keeps the phase of its pattern and is measured plane by plane, and only unbinned.
- A flat is never longer than a minute, and a frame too dim or clipped to tell its exposure moves the search instead of being fitted, so a light that does not reach the sensor ends in skipped levels rather than in long exposures.
- The light of the flats must stay steady and even through them; a drifting source, a gradient, or too few levels is reported in the diagnostics of the toolkit, and a result with an error among them is marked low confidence rather than refused.
- Read noise in electrons is given only with a valid conversion gain fit, the electronic one when the toolkit can tell it from the quantization.
- The dark current comes from darks at the six exposure times EMVA 1288 asks for; one the toolkit cannot resolve from the noise of the darks is shown as the bound it states, never as zero, and a drift of the sensor temperature is a warning, never a refused result.
- Each point takes its own bias, flats, and darks, and is stored as soon as it is analyzed; the darks of a point leave the telescope dark for the next, so a manual light, a cap, or the panel without a cover is asked for again at each point.
- A session stopped or failed keeps the results of the points it already stored, stores nothing for the point in progress, and deletes that point's frames; an analysis that measured no conversion gain fails the session, so it never replaces a result. Frames are kept, in a dated folder of the session with one folder per point, only when asked and only once the point's result was stored.
- A full well no frame reached is the bound of the digital range and is shown as one, never as a measured well.
- The light a session switched on is switched off when it ends, and then the cover is put back as it was, only if no other operation took them first.
- Nothing is resumed, and sessions do not survive a restart: the frames a stopped server left are deleted when it starts again.
- The sky-limited exposure is a planning criterion, read as "from ≈ t": it is shown only for a measured light whose operating point was characterized and whose background lies above the bias, takes the dark current as negligible when it was not characterized, and says nothing of tracking, seeing, or saturation.
