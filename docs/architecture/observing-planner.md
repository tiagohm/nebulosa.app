# Observing Planner

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

The Observing Planner finds and analyzes targets over a night of the active site and keeps the night plans the operator writes.
Targets are catalog objects, the Moon and planets, fixed coordinates, minor bodies by SPK-ID, and meteor shower observations.
For each it gives the windows that meet the constraints of a mode (deep sky, visual, planetary), the reasons when there are none, and a relative score; a plan is an ordered list of items whose schedule it diagnoses.
The server is `api/src/observingplanner.ts` and its siblings (astronomy, minor bodies, schedule, store), and the tool is `web/src/tools/observingplanner/`.

## Purpose

It answers what is worth observing tonight from the site, when, and for how long, and lets the operator draft the night as a plan to read and adjust.

## Relations

- Hosted by Planner, as its Targets tab.
- Shows, beside each catalog target of Discover, the [Campaigns](campaigns.md) of the setup's Main Camera it would count toward, read from the server's match of their fields; it only views them.
- Hands a target of the sky catalog, by its J2000 position, to the plan the [Sequencer](sequencer.md) shows; a moving target (a solar-system body or a minor body) is refused, the targets of the Sequencer being fixed coordinates.
- Observes from the active site and shows times in the profile's display zone; a plan keeps a copy of its site (see [Observing Sites and Time Zones](observing-sites-and-time-zones.md)).
- Computes catalog objects, bodies, and coordinates locally from the embedded sky catalog, the toolkit's visibility search and observation score, and the fast [Ephemeris Chain](ephemeris-chain.md) (the kernels of the [SPICE Kernel Library](spice-kernel-library.md) when they cover the night, else the theories).
- Takes its nights from [Astro Weather](astro-weather.md), in process.
- Resolves minor bodies on demand from the kernels or their SBDB orbital elements, asking SBDB and Horizons through the shared JPL queue of the [Sky Map](sky-map.md) only while online.
- Has meteor shower observations analyzed by [Meteor Showers](meteor-showers.md).
- Shares its night geometry with [Planetary Events](planetary-events.md) and the [Jupiter](jupiter-observing-planner.md), [Saturn](saturn-observing-planner.md), and [Planet](planet-observing-planner.md) Observing Planners.
- Judges how targets fit a framing of [Framing](framing.md), the Equipment Setup's by default.
- Hosts the [Minor Body Finder](minor-body-finder.md) as the Asteroids & Comets source of Discover, whose objects it receives (Add to a Plan) with those of the [Sky Map](sky-map.md), and shows them in the Sky (Show in Sky).
- Persists the plans and the orbital elements of the minor bodies they name in the database and publishes every plan change (see [Persistence and State](persistence-and-state.md)); everything derived stays in memory.

## Rules and Limitations

- Plans are documents, not runnable sequences: nothing here moves a device, changes the Sky clock, the profile, or a site, or starts an operation.
- Altitudes are geometric, without refraction or terrain. A window also keeps the target above the horizon of a saved site, a copy of which a plan keeps; coordinates typed in have the open sky.
- The score is a relative ranking heuristic, never a predicted signal-to-noise ratio, and never makes an unobservable target eligible; the presets are heuristics, not equipment limits.
- A target the catalog or SBDB no longer knows stays unresolved, never replaced by another object or stored coordinates, and a moving body is never treated as fixed.
- A minor body takes one source for the whole night; the two-body orbit of its elements ignores the planets, so no accuracy is promised for it.
- Saved elements let a plan be analyzed offline and after a restart; nothing refreshes them by itself.
- The schedule is only diagnosed: nothing moves, shortens, drops, or reorders an item, priority included, and conflicts may be saved.
- Discovery ranks the catalog in batches, so it is never a global ranking until every batch is read.
- How a target fits the field only labels and orders it, and filters what the tab shows (fits, or needs a mosaic); it never changes what the server ranks, and a target of unknown size passes only the filter that keeps every target.
