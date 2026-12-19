# Night Report

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

The Night Report tells what each night of imaging gave: the frames and integration of each target and filter, how sharp and how starry they were over the night, and how the runs of the Sequencer spent their time and what failed.

It is `NightReportService` (`api/src/nightreport.ts`). In the web, it is the Night Report tool of Tools (`web/src/tools/nightreport/`).

## Purpose

The morning after, an operator wants to know whether the night was worth it, per target and filter, without opening every frame or reading the Sequencer's log: how much integration it got, whether the seeing or the focus drifted, and where the time of the runs went, exposing or waiting, slewing, focusing, and dithering.

## Relations

- **What it reads:** the saved LIGHT frames of the captures of every camera, with what their capture recorded, their headers, and what [Frame Metrics](frame-metrics.md) measured, from [Capture Frames](capture-frames.md); the [Campaign](campaigns.md) each frame counts toward; and the runs of the [Sequencer](sequencer.md) with their summaries.
- **Nights:** named by the evening they started on in the zone of the profile's observing site ([Observing Sites and Time Zones](observing-sites-and-time-zones.md)), the convention of the `{night}` token of the file names and of the Sequencer.
- **Persistence:** none of its own: every answer is computed again from the frames and runs of the operational database ([Persistence and State](persistence-and-state.md)).

## Rules and Limitations

- **A view, never a command:** it changes no frame, run, or device.
- **Night of a frame:** the night of the instant its exposure was commanded, from local noon to the next local noon of the site's zone now; frames record no site, so a change of site later moves the nights of older frames to the new zone.
- **Targets:** a frame's target is the campaign it counts toward, else the object its capture or its header named, else Unnamed; frames are split by camera, target, filter, and binning.
- **Integration:** the exposures the frames requested, else those of their headers, never a measured shutter time.
- **Statistics:** medians and 90th percentiles over the frames Frame Metrics measured; frames it did not measure count only in frames and integration.
- **Runs:** a run belongs to the night it started in. Its efficiency is the exposure of the light frames it saved over its length, shown with the time its actions of each kind took; a run still going shows no efficiency.
- **Range:** a list covers at most a year of nights.
