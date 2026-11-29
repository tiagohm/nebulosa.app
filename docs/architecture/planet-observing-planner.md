# Planet Observing Planner

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

The Planet Observing Planner predicts, on request and read-only, Mercury, Venus, Mars, Uranus, Neptune, and Pluto at an instant (the disk with its phase, pole, and sub-Earth and sub-solar points, the magnitude, and for Mars the central meridian, the season, and the Mars Year), the apparent view of their major moons (Phobos and Deimos, Miranda to Oberon, Triton, Charon) beside the other moons the enabled kernels place, any of them inspected on a click and its apparent orbit drawn (every orbit on request), the moons' tracks and greatest elongations over a period, the apparition curves over months with the site's best observing altitude, and the site's observing windows, with daylight windows for Mercury and Venus.
The server is `api/src/planets.ts` with `planets.astronomy.ts`, a typed registry of the six bodies that decides which parts each has; the tool is `web/src/tools/planets/`, built on the planetary planner pieces of `web/src/tools/planetary/`. The Mars albedo map and feature names are assets of `bin/src/mars.assets.ts` (`bun make:mars`) under `web/assets/mars/`.

## Purpose

It gives the planets without their own planner one place to plan an observation: what the disk will look like and which face or season is presented, where the faint moons are and when they are farthest from the glare, when the planet is best placed over its apparition, and when the site can watch it, including the daylight observation of the inner planets kept safely away from the Sun.

## Relations

- Hosted by the Tools workspace, with its own clock, never the Sky clock; the route names the planet.
- Takes its states from the fast [Ephemeris Chain](ephemeris-chain.md): the kernels of the [SPICE Kernel Library](spice-kernel-library.md) when they hold every body of the scope, else the toolkit's theories (VSOP87E, the Meeus Pluto theory, MARSSAT, GUST86, and the synchronous Triton and Charon theories), through the toolkit's planet disk, moon view, separation search, Mars season, photometry, and heliacal visibility; the planet and its moons choose their source apart.
- Draws the other moons of the planet's system that the enabled kernels of the [SPICE Kernel Library](spice-kernel-library.md) resolve at the instant (Nix, Hydra, Nereid, Puck…), found by the centre of their segments and named by the table of JPL's satellite ephemerides or by their kernels; the shared `api/src/planetary.moons.ts` places them for the Jupiter and Saturn planners too.
- Shares its source selection with the [Jupiter Observing Planner](jupiter-observing-planner.md) and the [Saturn Observing Planner](saturn-observing-planner.md), judges the windows on the nights of [Astro Weather](astro-weather.md) from the active site (see [Observing Sites and Time Zones](observing-sites-and-time-zones.md)), and uses the planetary preset of the [Observing Planner](observing-planner.md).
- Reads the planet's events from [Planetary Events](planetary-events.md) for its apparition chart and opens it on the planet (Open in Planetary Events); it never computes those events itself.
- Opens the [SPICE Kernel Library](spice-kernel-library.md) (Manage Kernels) and the [Sky Map](sky-map.md) (Show in Sky, which sets the Sky clock to the tool's instant and selects the planet); the Object Inspector of the [Sky Map](sky-map.md) opens it on a selected planet.
- Draws the Mars globe with the renderer of the [Moon Inspector](moon-inspector.md), from the TES albedo map and the albedo feature names of the USGS Gazetteer of Planetary Nomenclature.
- Keeps the Sun separation of the daylight windows in the browser's local storage (see [Persistence and State](persistence-and-state.md)); the server never sees it.
- Stores nothing on the server and publishes no event.

## Rules and Limitations

- Positions, sizes, phases, and elongations are geocentric and never change with the site; a drawing never joins two sources, except that a moon only the kernels hold is placed wholly from the kernels, the planet's centre included, beside major moons from the theories, and is named by the kernels that placed it.
- A planet answer takes the planet's system barycentre when the kernels lack its centre (as Planetary Events does), under 0.01″ away except Pluto's 0.09″; the moons always need the centre.
- The daylight windows of Mercury and Venus are never given inside the Sun limit, which is at least 10°; no window is given while the planet is inside it.
- Venus, Uranus, and Neptune have no central meridian: their IAU meridians are not what an observer times.
- Moon phenomena (transits, shadows, occultations, eclipses, mutual events) are not predicted, and the small or irregular moons are only drawn and inspected at the instant, from the kernels: no track, elongation, phenomenon, size, or magnitude is given for them, and a moon the kernels do not cover at the instant is not drawn; the orbital elements a moon's inspector shows are osculating, two-body with the system's mass, beside its real period, the time it takes to come back to the same direction on the ephemeris; the listing of Phobos and Deimos's elongations is capped at 31 days, the other moons' at 120.
- The theories' accuracy is measured against JPL, not assumed: MARSSAT within 11 km, GUST86 within about 1,800 km (0.13″), Triton within 230 km, and Charon within 30 km over 1950–2050; the Meeus Pluto theory holds only from 1885 to 2099.
- Magnitudes of Pluto and of the moons are approximate, the Mars ±0.06 mag term is not modeled, the Mars season notes are climatology, not forecasts, and altitudes are geometric, without refraction.
- A kernel change during a scan restarts it; nothing partial is answered.
- Show in Sky is its one change of the Sky clock; nothing here moves the mount, changes a site or the profile, or starts an operation.
