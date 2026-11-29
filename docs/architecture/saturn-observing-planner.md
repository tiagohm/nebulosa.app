# Saturn Observing Planner

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

The Saturn Observing Planner predicts, on request and read-only, the geometry of Saturn's disk and rings at an instant and over years, the view of the rings and seven major moons beside the other moons the enabled kernels place, any of them inspected on a click and its apparent orbit drawn (every orbit on request), the moons' tracks and greatest separations, and their phenomena (transits, shadow transits, occultations, eclipses, and mutual events) with their visibility from the active site.
The server is `api/src/saturn.ts` with `saturn.astronomy.ts` and `saturn.events.ts`, and the tool is `web/src/tools/saturn/`, built on the planetary planner pieces of `web/src/tools/planetary/`.

## Purpose

It shows how the rings open and close and when the moons can be seen crossing the disk or each other, so the operator can plan Saturn sessions and ring-plane events.

## Relations

- Hosted by the Tools workspace, with its own clock, never the Sky clock.
- Takes its states from the fast [Ephemeris Chain](ephemeris-chain.md): the kernels of the [SPICE Kernel Library](spice-kernel-library.md) when they hold every body of the scope, else the theories, through the toolkit's Saturn ring and satellite geometry and phenomena; the rings and the moons choose their source apart.
- Shares its source selection and visibility with the [Jupiter Observing Planner](jupiter-observing-planner.md) and its source selection and moon geometry with the [Planet Observing Planner](planet-observing-planner.md), and judges visibility on the nights of [Astro Weather](astro-weather.md) from the active site (see [Observing Sites and Time Zones](observing-sites-and-time-zones.md)).
- Draws the other Saturnian moons the enabled kernels of the [SPICE Kernel Library](spice-kernel-library.md) resolve at the instant (Hyperion, Phoebe, Janus, the irregular moons), through the shared `api/src/planetary.moons.ts` of the [Planet Observing Planner](planet-observing-planner.md).
- Reads everything again when the kernel generation changes.
- Opens the [SPICE Kernel Library](spice-kernel-library.md) (Manage Kernels) and the [Sky Map](sky-map.md) (Show in Sky, which sets the Sky clock to the tool's instant and selects Saturn).
- Stores nothing and publishes no event.

## Rules and Limitations

- Contacts are geocentric and never change with the site; a drawing never joins two sources, except that a moon only the kernels hold is placed wholly from the kernels, Saturn's centre included, beside major moons from the theories, and is named by the kernels that placed it.
- Hyperion and the other moons beyond the seven are only drawn and inspected at the instant, from the kernels: no track, separation, or phenomenon is planned for them, and the orbital elements a moon's inspector shows are osculating, two-body with the system's mass, beside its real period, the time it takes to come back to the same direction on the ephemeris.
- Ring occultations, ring shadows, the rings' optical depth, and photometry are not modeled: a phenomenon the rings may hide is flagged as uncertain, never claimed as a ring occultation.
- A kernel change during a scan restarts it; nothing partial is answered.
- Show in Sky is its one change of the Sky clock; nothing here moves the mount, changes a site or the profile, or starts an operation.
