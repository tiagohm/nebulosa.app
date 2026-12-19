# Persistence and State

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

Where each kind of state lives, and why.

## Where State Lives

- **The operational database** (server): what must survive a restart and be shared by every tab and browser: the workspace, settings of the server instance, objects an operator created, scientifically relevant records, and useful outcomes, such as saved frames and their thumbnails, calibration masters, stacking projects, pointing models, guiding calibrations, the Auto Focus history, the trained flat values, the sensor characterizations of the cameras, the learned rotation senses of the rotators, framings, campaigns, night plans, the plans of the Sequencer with the progress of their blocks and the history of its runs, the satellite catalog, the SPICE kernels, and the outcomes of operations.
- **The workspace** (server, in the database): the saved connections, the observing sites, and the profiles with the saved connections each uses, its one equipment setup, preferences, and camera forms (`api/src/workspace.ts`); the inventory of equipment, the identities of its devices, and the profiles that use each equipment (`api/src/equipment.ts`) are kept beside it; removing a profile keeps the equipment it used.
  The tab edits it and writes back each unit that changed (`WorkspaceSync` of `web/src/profile/sync.ts`); a unit edited from an outdated revision is refused with what the server kept, and every write is published so the other tabs apply it.
  The shell waits for the first read and never runs on a profile of its own making.
- **Server memory**: what is live or derived and ends with the process: connections, devices, operations, sessions, image pixels, analysis jobs and their results, the notification history, and the caches of remote services.
  Long-lived services, such as Mount Remote Control listeners and Meridian Flip Monitors, are never restarted after a restart.
  Two exceptions are kept in the database so an unattended observatory stays protected: the saved connections open when the server stopped, which it opens again at startup (`api/src/connection.store.ts`), and the armed [Safety](safety.md) observatories, restored by equipment once their devices are back; only the connections and Safety come back, never the work that ended with the process.
- **Tab memory**: the presentation of the tab, such as the document view, selections, drafts, and the results a tool shows; it starts over on a reload.
- **Browser storage**: only the view state of the tab (`ViewPersistence` of `web/src/profile/view.ts`): the active profile, the fields the profile schema marks as view state, and a few view entries such as the expanded panel sections, kept for the tab across its reloads or for every tab of the browser.
- **Files under the data directory**: scientific files stay files (captured frames, the products of the Calibration Library, Image Stacking, and Live Stacking, SPK kernels, the IERS tables, the downloaded quad index files of the built-in plate solver), and the database holds their identities and metadata.
  A product directory without a row is never adopted, but moved aside, never deleted.
  The simulated devices keep the configuration their CONFIG switch saves as files of their own (`api/src/connection.ts`), as an INDI driver keeps its configuration file: device state outside the database, read again when a simulated device connects.
- **Bundled assets**: the catalogs the `bin` scripts generate are read-only assets embedded or bundled with the application, not operational state.
- **The URL path**: the route.

Rules:

- Every durable path derives from the data directory: `--home`, else `NEBULOSA_HOME`, else `~/Nebulosa`.
- Secrets and service sessions are never stored in the database.
- Per-device forms, preferences, and records belong to the equipment of the physical device, never to a role nor to a runtime connection, device, or hardware id (see [Equipment Identity](equipment-identity.md)).
- A preference never starts, stops, or changes a running service, and an operation fits the forms it was given when it starts and keeps that snapshot.

## Central Database

- One operational database, `nebulosa.sqlite` under the data directory, owned by `api/src/database/` (`AppDatabase`), is the only mutable durable store of the application.
- The server opens it before any service serves, and stops, saying why, when it cannot.
- Each domain writes through a store that receives the `AppDatabase`; no service writes operational state as a file or opens a database of its own, which `api/src/persistence.test.ts` guards.
- The schema is one migration file, `api/src/database/migrations/0001_initial.sql`, edited in place while the application is in development; numbered migrations start with the first release.
- Writes are synchronous transactions that never wait on files or the network, and an event is broadcast only after its transaction committed.
- In production only one server can use a data directory at a time; in development the database stays open to other processes.
- Queries may call the SQL functions the server registers on its connections (`api/src/database/connection.ts`), but the schema never does, so another program still reads the file.
- Nothing of a former storage is read, converted, or imported.

## No Migrations in Development

- Kept data is never migrated while the application is in development: a change to the shape of what is stored only raises its version, and the old data is discarded.
- Profile values carry `PROFILE_SETTINGS_VERSION` and the view documents `VIEW_VERSION`; a value of another version reads as absent.
- A database table whose definition or `-- @version` changed is emptied, with the tables that depend on it, and created again; raising `BASELINE_EPOCH` recreates the whole database.
- An added optional field reads as its default and raises nothing.
