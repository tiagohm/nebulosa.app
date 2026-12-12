# Operation Lifecycle Rules

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

What an operation is, who may hold a device, and how tools compose.

## Operations

- Every device operation runs under the process-wide `OperationRegistry` (`api/src/operations.ts`), which owns the single `ResourceArbiter` and `OperationCoordinator` of `nebulosa` and follows the lifecycle of every managed device.
- Operations are owned by the server: switching workspace, profile, camera tab, or mode, collapsing a panel, or unmounting a component never ends one.
- Each start, progress, and end is published to every tab, and the start and end of each operation are kept as its history.
- An operation started for a command token is remembered by it, so a request repeated after a lost response answers the same operation, whatever the device is now.
- An immediate setting holds its device for the command only and publishes no record.
- Long-lived services (guiding sessions, Live Stacking sessions, Mount Remote Control listeners, Meridian Flip Monitors) are server objects with an explicit start and stop and their own state events, never operations of a screen.
- Toolkit runners keep their own state machines; the registry tracks what they hold, and does not replace their states.
- Every camera operation but guiding exposes through the shared `CameraCapturer` of `api/src/captures.ts`, which keeps the camera held until a frame's payload arrived after its exposure; an unbinned frame of a large sensor over a slow link takes minutes.

## Arbitration

- An operation holds its devices by capability: the interfaces of one physical device share a hardware id and are one resource, while the ST4 port of a camera is a capability of its own, granted apart from the camera's sensor so it pulses while that camera exposes.
- A second operation on a held capability is refused as busy, whichever service or tab starts it; nothing waits or queues.
- Disconnecting or removing a device cancels the operations holding any of its capabilities. Disconnecting one on request is guarded like closing its connection: refused, listing what depends on its physical device, until confirmed.
- Arbitration is by physical device across connections where identity proves it: a device in identity conflict, the same hardware reached through a second connection, is blocked by the arbiter, so it never becomes a second holder of that hardware ([Equipment Identity](equipment-identity.md)).
- Every operation that moves the mount through a guide output holds the guide output and the mount it drives until the motion is over.
- See the [Device Resource Matrix](device-resource-matrix.md) for what each operation holds.

## Interruptions

- Interruptions are distinct commands, offered only when supported: cancel a pending request, abort an exposure, stop guiding, stop mount motion, stop a persistent service.
- There is no generic Cancel: the Abort of the status bar sends the same command as the page that started the operation.
- Stopping a device still cancels whatever operation holds it, reserved or not: a stop is a safety command.
- A long-lived service that holds a device in one operation for as long as it runs, such as [Dome Slaving](dome-slaving.md), ends with that operation: a stop of the device, a cancellation, or its loss ends the service.
- A long-lived service that holds its device only for each move, such as [Temperature Compensation](temperature-compensation.md), yields to any operation holding it, and ends on a stop or a failure of one of its moves, or on the loss of the device.
- Stopping the tracking of a mount at its [Mount Limits](mount-limits.md) is one too: it goes to the mount outside the arbiter, and cancels nothing that holds the mount.
- The shutdown of [Safety](safety.md) is one too: it cancels every operation and revokes every reservation holding a guarded device, the reservation of a composing service included, before it commands them; a revoked reservation is released even when nothing runs inside it, and refuses whatever its holder asks afterwards.

## Reservations and Composition

- A service composing tools inside the process runs them under a `ToolInvocation`: a reservation of the registry's arbiter holding every device the tools command, kept in process memory only, never in a request, an event, a store, or the database.
- A tool is granted a device without an invocation only when it is available, and with one only when that reservation holds it and no operation of it holds it now, so a tool never takes a device outside its reservation and a manual command stays refused as busy on a reserved device.
- A capability other tools may compose answers through a typed `admit…` method taking an optional `ToolInvocation`, returning its identity and end or a refusal, and runs every operation under the registry's scope of that invocation; its route only maps that to a response.
  An immediate setting other tools may compose answers the same way through an `apply…` method, which resolves once the device reports the setting, or with its refusal.
- Only the services the [Capture–Sequencer Compatibility Report](capture-sequencer-compatibility-report.md) lists as ready accept an invocation; every other operation is manual and refused on a reserved device.
- A reservation can take a device from a session that keeps running by naming it as guest: the device stays in the reservation when the guest lets it go, and only the guest may take it again, while manual commands stay refused.
  A paused capture lends its camera this way, and a suspended guiding run its mount and guide output.
- A holder pausing its work drains its reservation, cancelling what runs inside it and keeping the devices; what an interrupted tool changed and must put back, such as a panel light, a cover, a filter, or the tracking, it restores in a cleanup of its operation, which the drain awaits, while a reservation given up for good refuses that restore and the tool reports it.
- A reservation can be extended with more devices, and free devices can move between two live reservations at once.
  A lender takes them back from a live borrower or, once the borrower was released, by reserving them again once nothing holds them. A reservation that lent devices to another this way is revoked with it, so it never takes back as its own what was revoked, and its loan tells it so, which ends a paused capture as failed; and a holder can ask to be told its reservation was revoked, as the [Meridian Flip Executor](meridian-flip-executor.md) does to end its execution; the holder of a reservation and each tool it composes may ask, and each is told.

## Process Lifetime

- Nothing survives the process: operations and in-memory sessions end with a stop or a reload, and nothing resumes them.
- Connections and [Safety](safety.md) come back, work does not: a lost connection of a saved connection is opened again until it is back or closed on request, and the saved connections and Safety arms of the previous run are restored at startup; the operations, captures, guiding, and followers that ended with a loss or a restart stay ended.
- A run that composes tools under one reservation, such as a run of the [Sequencer](sequencer.md), [Matched Flats](matched-flats.md), or the [Meridian Flip Executor](meridian-flip-executor.md), admits each tool inside it, so no other operation takes a device between two of its steps, and releases it once it ended.
- A server stopped by a signal first cancels every running operation and waits briefly for their cleanups to stop what they commanded, since a driver keeps a motion once its client is gone, and for the sessions that restore their devices after their operation, such as a slew rate, the tracking, or a flat panel light they changed; a second signal ends the process at once.
- A hot reload stops the previous run in place before the new one serves, and opens again the connections it had open.
- An operation still running when the server stopped is recorded as interrupted when it starts again.
