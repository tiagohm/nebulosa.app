# Online Services

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

Online Services registers the services the server queries by URL, each with its built-in hosts in order: the main host, then its known mirrors.
The registry and its settings are `api/src/onlineservices.ts`, edited in Settings → Online Services (`web/src/settings/OnlineServicesSettings.tsx`).

## Purpose

A service the operator depends on can be down, moved, or blocked by the network the observatory sits on.
The registry asks a mirror on its own when the main host fails, and lets the operator point a service at another host without a new release.

## Relations

- Every request of a service of the registry goes through it: SIMBAD, VizieR, and SkyBoT of [Annotation](annotation.md), hips2fits of [Framing](framing.md), JPL Horizons and the SSD APIs through the JPL queue of the [Ephemeris Chain](ephemeris-chain.md), [Close Approaches](close-approaches.md), the [Minor Body Finder](minor-body-finder.md), and the [SPICE Kernel Library](spice-kernel-library.md), the MPC Orbit API of the library, CelesTrak of [Artificial Satellites](artificial-satellites.md), Open-Meteo and 7Timer! of [Astro Weather](astro-weather.md), SDO and NOAA SWPC of the [Sun Inspector](sun-inspector.md), and the IERS tables of the [Astronomical Time Converter](astronomical-time-converter.md).
- The toolkit's clients of these services take the URL the registry hands them; the registry owns every built-in host.
- A custom URL is a setting of the server instance, a row of the operational database (see [Persistence and State](persistence-and-state.md)), like the [External Tools](external-tools.md).

## Rules and Limitations

- A custom URL replaces the built-in hosts of its service: it is the only one asked while set, with no fallback; clearing it restores them.
- The hosts are asked in order until one answers. A host that failed in the last minute, and has not answered since, is asked after the others instead of first.
- A host that hangs never takes the time of the next ones: a request with a time budget, such as a SIMBAD annotation, gives each host an equal part of the time left, and hips2fits and the IERS tables bound each host on their own. A host that runs out of its part is recorded as failing.
- How each host answered is kept in memory only, from the requests the server made since it started; nothing asks a service to check it.
- A request a caller aborted asks no other host, and an answer a service rejects as invalid, rather than unavailable, ends the request without marking its host failed.
- The registry does not change the rules of a service: the JPL queue, the circuit breaker of Horizons, the remote caches, the fair-use intervals of CelesTrak, and the offline switch of the ephemeris still apply to whatever host is asked.
- File downloads at fixed URLs (the curated SPICE kernels, the quad index bands, the MPC element lists, and the IAU meteor showers) are not services of the registry.
- A mirror serves only what its operator copies: the CfA mirror of SIMBAD serves its TAP queries, while no VizieR mirror serves Gaia DR3 through TAP.
- There is no authentication: anyone who reaches the API can point a service at another host.
