# Annotation

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

Annotation identifies what an image document shows from its WCS, never from its pixels: catalog stars, deep-sky objects, constellations, and, on request, solar-system bodies.
`AnnotationService` (`api/src/annotations.ts`) scans the embedded sky catalog (`api/src/sky/`) for the field. For the solar-system bodies of the same field it asks either the IMCCE SkyBoT service online or the server's own ephemeris offline (`api/src/sky/fieldbodies.ts`).
Images → Annotation (`web/src/images/AnnotationPanel.tsx`, store and overlay in `web/src/annotations/`) runs it, lists the objects in the field, and draws them.

## Purpose

An operator wants to know which objects a frame contains and where, to confirm a target, find what else is in the field, and spot moving bodies.
It turns a plate solution into named objects and links them to the rest of the app.

## Relations

- An analysis job of the [Shared Image](shared-image.md) store; it holds no device.
- The WCS is a [Plate Solving](plate-solving.md) solution of the image, else the WCS of its header, frozen when the job is submitted.
- The local job reads the embedded sky catalog built by `bun make:catalog`.
- The online solar-system search uses the toolkit's SkyBoT client and needs the network.
- The offline search places the bodies through the [Ephemeris Chain](ephemeris-chain.md) without Horizons, over the kernels of the [SPICE Kernel Library](spice-kernel-library.md) and the toolkit's theories. It names the small bodies of the kernels as the library names them, and the satellites by the toolkit's NAIF names.
- The observation instant and site come from the image header, read by the toolkit (`core`).
- Selected objects open in the [Sky Map](sky-map.md) at the current time or the image time. A natural satellite opens by its NAIF code; a minor body SkyBoT lists is looked up there by designation, and one of the kernels opens by its SPK-ID.
- The drawing is an [Overlay](overlay.md); its defaults, including the source of the solar-system search, come from the profile (see [Persistence and State](persistence-and-state.md)), and a run never holds the frame a camera tab shows (see [Capture Frames](capture-frames.md)).

## Rules and Limitations

- Nothing is solved implicitly, and neither a local annotation nor an offline solar-system search queries the network.
- Positions are astrometric ICRS (J2000), never apparent of date; a request carries no instant or observer.
- The overlay is drawn only over the image annotated and only while the solution shown is the one it was computed with.
- The result shown of each kind is that of its newest completed run on the image, whatever its source. A run that waits, fails, or is cancelled never takes that result or its overlay away.
- A brighter magnitude limit only hides objects of the result shown. A new run is needed only for a fainter limit, another WCS, another group of bodies, or another source.
- A SkyBoT position that could not be corrected for the site stays geocentric and is labelled so, never shown as topocentric; there is no fallback to another source.
- An offline search lists the major bodies and the satellites the kernels or the theories place. It lists only the asteroids and comets of the installed kernels, and leaves out a body no source covers at the instant. An image without a date is searched at the current time; SkyBoT needs the date.
- The catalog is not complete to any magnitude, solar-system positions are predictions, planets SkyBoT cannot compute are missing, and there are no artificial satellites.
- A header site at exactly 0° N, 0° E, and 0 m is taken for the placeholder of a camera without a site, so the header locates none.
- Without a site in the header the Moon may be up to a degree off, and the Sky workspace shows objects from the profile's site, not the image's.
- There is no annotated image export.
