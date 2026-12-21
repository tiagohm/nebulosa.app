# Equipment Identity

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

Equipment is the app-owned identity of every physical device: one record per camera, mount, focuser, or any other device, with an id that never changes, and the only device reference persisted data uses.
The server keeps the inventory and resolves every device of the open connections to its equipment (`api/src/equipment.ts`); the tab mirrors both (`web/src/equipment/inventory.ts`).
The operator meets it in the Equipment Setup (`web/src/equipment/`): the Inventory tab links each device to an equipment or to a new one, unlinks it, edits, merges, archives, and deletes equipment, and lists the equipment of the active profile or all of it; the Devices tab assigns the equipment of linked devices to roles, and links a device that is not linked yet as a new equipment when the operator asks it to.

## Purpose

Everything Nebulosa remembers about a device (role assignments, camera forms, focus offsets, the dark filter, backlash, temperature compensation, pointing models, guiding calibrations, the Auto Focus history, trained flat values, rotator senses, captured frames, calibration masters) must still apply when the same device is reached through another host, port, IP address, or protocol.
Runtime ids are hashes of the endpoint, so they cannot carry that memory; equipment can.

## Relations

- One inventory is shared by every profile, tab, and browser (see [Persistence and State](persistence-and-state.md)); an equipment setup refers to equipment per profile, whatever connection reaches it, and per-device forms and preferences belong to equipment, never to a role.
- Each equipment lists the profiles that use it, which linking a device for a profile or assigning the equipment in one of its setups adds, for the listing of the Inventory only: an equipment and what is recorded against it stay shared by every profile, and removing a profile keeps its equipment.
- A device is identified by a fingerprint of what its protocol guarantees: the Alpaca UniqueID, which the toolkit exposes as the unique id of a device; for INDI, the device name within a saved connection, so a connection opens a saved connection and remembers it; the device name for the simulator. Driver executable and version are evidence, not identity.
- An identity remembers the saved connection it was last seen through, whatever its protocol, so an equipment absent from a profile's open connections is shown on the closed connection of the profile it is expected on.
- [Capture Frames](capture-frames.md), [Live Stacking](live-stacking.md), the [Dark Library Wizard](dark-library-wizard.md), the [Flat Wizard](flat-wizard.md), [Guiding](guiding.md), [iPolar](ipolar.md), the [Mount Pointing Model](mount-pointing-model.md), [Target Centering](target-centering.md), [Auto Focus](auto-focus.md), and the focuser backlash record or look up the equipment of their devices on the server; the [Calibration Library](calibration-library.md) and [Image Stacking](image-stacking.md) record masters and frames against camera equipment.
- A mount's declared limits hold it through the [Mount Limits](mount-limits.md), and the site and clock it is sent on connect, which only the operator turns on, are kept with it ([Equipment Control](equipment-control.md)).
- A dome's declared enclosure, a roll-off roof with the mounts under it, holds the roof and those mounts through the interlocks of [Safety](safety.md), always in force.
- A camera's declared sensor completes the field of view of the Equipment Setup, the Sky, [Framing](framing.md), and the [Calculator](calculator.md) with what its device does not report, and stands for it while it is disconnected; model searches fill it from the camera model catalog that `bun make:cameras` bundles into `web`.
- Operation history, notifications, the status bar, and the camera tabs of Capture name a device by its equipment when it has one.

## Rules and Limitations

- Runtime ids (connection, device, hardware) drive commands, events, and arbitration and are never persisted; capture frames and operation history keep them only as a record of what took or held them.
- A device resolves automatically only when its fingerprint is bound. Equipment is created only when the operator links a device to a new equipment: in the Inventory, or from the Devices of the Equipment Setup, where a device that is not linked yet is linked as a new equipment, for its role in one step or for all of them at once. Nothing creates it on connection, on choosing a device in a role, or on recording. Until it is linked, a device cannot be assigned to a role, what needs its identity (the wizards, the backlash, a pointing model, a pinned dark) is refused, and what is learned or captured about it (guiding calibrations, rotator senses, Auto Focus runs, sensor characterizations, camera forms, the equipment of its frames) is not kept.
- The site sync of a mount has its own save: no save of the editable fields, merge, import, or default writes it, so a merge keeps the setting of the record kept and drops the other one, and deleting its site turns it off.
- The server never guesses: an unbound device that one absent equipment of its kind was seen under the same name (the driver executable deciding between several) is only suggested, preselected when the operator links it. Nothing is linked, rebound, or deleted automatically.
- A fingerprint belongs to one equipment; an equipment may have several, such as one INDI device reached through two saved connections, and each is unlinked alone. A device whose equipment another present device holds (a duplicated Alpaca UniqueID, one server reached twice) is in conflict and resolves to none, and no two saved connections may share an endpoint.
- A device in conflict is the same hardware reached a second time: the arbiter blocks every capability of it (`api/src/duplicates.ts`), so every command, setting, operation, and INDI write through it is refused but a stop, while the holder keeps working; it becomes usable once the holder leaves. A duplicate identity cannot see, an unlinked device, is not blocked; an unlinked INDI device with the name and driver of a resolved one on another connection is only pointed out in the Inventory as possibly the same device, since two identical devices on two hosts are legitimate.
- Records are written once: linking or unlinking never rewrites what was recorded against an equipment, except a merge, which moves it to the equipment kept; a setting both hold keeps the one of the equipment kept, and the profiles of both use it.
- An equipment that calibration frames or masters are recorded against cannot be deleted, only archived; deleting one removes its assignments, forms, and learned values, and frames keep their rows and [Campaigns](campaigns.md) their definitions without it.
- The identity is an assertion: nothing proves physically that a resolved device is the same unit. INDI gives no serial number, so two identical INDI devices without nicknames cannot be told apart, and a replaced unit with the same name on the same saved connection resolves to the same equipment until it is unlinked; INDI nicknames are the remedy.
- Telescopes and lenses are not equipment: each profile keeps the optics of its Main Telescope and Guide Telescope by value, typed or filled from the telescope model catalog.
