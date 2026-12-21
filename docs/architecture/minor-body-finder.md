# Minor Body Finder

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

The Minor Body Finder is the Asteroids & Comets source of the [Observing Planner](observing-planner.md)'s Discover: it lists the asteroids and comets observable from the active observing site on a chosen night, as the JPL SB Observability API predicts them, and can narrow them to the recent discoveries (`api/src/minorbodyfinder.ts`, `web/src/tools/minorbodyfinder/`), under the planner's lookup of one body at a time.
A row is one object of one night; its own capability is the selection, and everything after it is a handoff.
Recent discoveries are a lens of the same filters, not a separate mode: a span of first observation narrows the night to them, and with the night left out the same filters list, without a night, the objects first observed within the span, read from the SBDB Query API newest first, and ask for one of them whether it is observable on the evening.

## Purpose

Before an operator can analyze, frame, or image a minor body, they need to know which ones they can see tonight, and which of them were discovered recently.
The tool answers that question for the site and the night, says how well each orbit is known, and hands the object to the tools that already observe, plan, explore, or locate it offline.

## Relations

- Asks the JPL SB Observability API, the SBDB Query API, SBDB, and Horizons through the shared JPL queue of the [Sky Map](sky-map.md); the toolkit builds the requests and reads the tables.
- Takes the night of the evening date from the nights of [Astro Weather](astro-weather.md), as the planners do, and asks JPL about the middle of its darkness. A new tab opens on the coming evening once the Sun has risen at the site, from the Sun events of the [Sky Map](sky-map.md), rather than on the app's noon rule the planners share.
- Resolves an object through `MinorBodies`, sharing its cache with the Sky, and shows what SBDB publishes about it with the details sections shared with [Close Approaches](close-approaches.md), whose failure codes it also shares.
- Locates the object selected through the Sky's position route, stating the source it used, and derives its rate of motion from two of those positions; the Main Camera's image scale and field come from the [Equipment Setup](equipment-control.md) through [Framing](framing.md).
- Reads whether a kernel of the [SPICE Kernel Library](spice-kernel-library.md) covers the night from the library's mirror and its coverage route, and hands a body to the library's generation form or submits one batch job to it; it never generates or changes a kernel itself.
- Follows the offline switch of the [Ephemeris Chain](ephemeris-chain.md): offline, only lists, enrichments, objects, and uncertainties already read are answered.
- Keeps the filters of the last search in the profile's preferences (see [Persistence and State](persistence-and-state.md)); the evening, whether the night is left out, the results, and the selection live in the tab.
- Hands off to the Sky (Show in Sky, optionally at transit, which sets the Sky clock), a plan of the [Observing Planner](observing-planner.md), the [Orbital Mechanics Explorer](orbital-mechanics-explorer.md), [Close Approaches](close-approaches.md) (the object's next approach), and the SPICE Kernel Library, always by SPK-ID, changing no observer or device.
- Decodes the half-month of a provisional designation with the toolkit, as the honest date of a recent discovery that has no discovery record yet.
- Read-only queries: no operation, event, or device; hosted by the Planner workspace inside the Observing Planner, whose contextual panel holds its filters and the inspector of its object, and whose former route as a tool opens it; its night needs an observing site, its recent discoveries do not.
- The JPL APIs are asked at the hosts of the SSD APIs and of Horizons in [Online Services](online-services.md).

## Rules and Limitations

- No list is computed locally: JPL selects and orders the bodies, and keeps at most a fixed number of the first in its order, so a broad search shows a capped list and changing the order asks JPL again.
- A search runs only when asked, since a broad one holds the shared JPL queue for tens of seconds; its requests are background ones, which the Sky's positions pass while queued, but one running is never stopped, so a position asked meanwhile waits for it.
- A night without a sunset is refused without asking JPL; a polar night is searched.
- The site goes to JPL rounded to about 1 km.
- Rise and set are crossings of the search's elevation limit, not of the horizon; times JPL marks as not dark stay marked. Whether JPL refracts that limit is not documented.
- The list's values are JPL predictions at an instant JPL does not state; its place is never used to point, frame, or plan, and comet magnitudes say whether they are total or nuclear.
- "Recent" is the first observation used in the orbit, never the orbit's solution date; precoveries move it back. The order by first observation is global only while SBDB lists few enough recent discoveries for one query, and is refused beyond.
- The constraints on first observation, solution date, and designation that the tool sends are accepted by SBDB but not in its documentation, so a change at JPL breaks the recency filter alone.
- An orbit is flagged as poorly determined by thresholds on its condition code and data arc that are heuristics of the tool; for such an object the 3σ uncertainty of Horizons is asked at once, and it, not the heuristic, decides whether the place is a warning.
- A new search keeps the list shown until JPL answers, and can be abandoned for it; JPL still finishes the request.
- The recent discoveries are paged by SBDB, which may change between pages, and their class counts are given only when SBDB lists few enough of them for one query.
- Unconfirmed objects (NEOCP) are not in SBDB and are never listed.
