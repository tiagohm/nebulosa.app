# Image Stacking

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

Image Stacking turns light frames saved on the server into one linear master per filter and into color composites of those masters.
A project imports and groups its lights by filter, chooses calibration masters for them, measures and registers every frame, validates what a stack would do, integrates it, and composes color.
It lives in `api/src/imagestacking.ts`, with analysis, integration, and composition on a worker of its own (`api/src/imagestacking.worker.ts`); its tool is `web/src/tools/imagestacking/`.

## Purpose

It lets the operator integrate a night's captures without leaving Nebulosa, grounded in the same calibration masters and camera identity the rest of the app records.
It explains every decision and every blocker of a stack instead of guessing, so a master can be traced back to its frames, masters, and recipe.

## Relations

- Hosted by Darkroom, as its Stacking tab; frames, masters, coverage maps, and composites open in its Files tab.
- Uses the [Calibration Library](calibration-library.md) to scan headers, to match each group of lights against its masters, and to read and lease the masters the operator chose.
- The camera of a light is the camera equipment ([Equipment Identity](equipment-identity.md)) its capture recorded (see [Capture Frames](capture-frames.md)), or the one an operator declares.
- Uses the toolkit for star detection, registration, normalization, subframe quality, stacking, debayering, calibration, and channel composition.
- Projects, frames, measurements, chosen masters, products, and composites are rows of the operational database (see [Persistence and State](persistence-and-state.md)); product and composite files live under its directory of the data directory.
- A [Campaign](campaigns.md) is linked to one project and imports the files of its accepted frames into it, through the same import review.
- Needs no connection, claims no device, and runs no operation.

## Rules and Limitations

- Frame files are never written, moved, copied, or deleted, and files inside Nebulosa's own directories cannot be added.
- Roles and filters come from headers, never from names; filter names are taken exactly, so names spelled differently are different filters, and an operator's declaration never overrides what a header says.
- Lights are calibrated only with masters the operator chose among those the library matches; a group with none is not calibrated.
- One analysis or run works at a time across projects, and one composition beside it, since a composition reads only published masters; measurements are kept as they arrive, so a later analysis resumes.
- Products and composites are immutable: published group by group, reused when their inputs match, and marked stale or unavailable instead of rewritten.
- A frame failing a quality threshold stays in the project and out of the stack. Thresholds are absolute, or relative to the median of the frame's filter group, both applying at once; a group of fewer than five measured frames applies no relative threshold, and validation says so.
- Composition mixes masters of one project, never light frames.
- There is no drizzle, masters and composites carry no WCS, and jobs live only in server memory.
