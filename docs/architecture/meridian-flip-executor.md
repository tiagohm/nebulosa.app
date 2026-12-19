# Meridian Flip Executor

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

The Meridian Flip Executor flips a German equatorial mount at the passage its monitor follows and gives imaging back: it pauses the capture, suspends guiding, flips, verifies the flip, recenters, refocuses, and resumes.
It is `MeridianFlipExecutor` (`api/src/meridianflipexecutor.ts`), with its pure decisions in `api/src/meridianflipexecutor.policy.ts`.
A request starts it (a flip now, or a one-shot arm that flips unattended once eligible), or a service composing tools admits it under its own reservation, as a run of the [Sequencer](sequencer.md) does at a frame boundary.

## Purpose

It lets an imaging night continue across the meridian without the operator.
It composes the services that own each step instead of commanding devices itself, and says plainly how well a flip was verified.

## Relations

- Reads the [Meridian Flip Monitor](meridian-flip-monitor.md), which stays passive.
- Reads the limit past the meridian of the mount's [Mount Limits](mount-limits.md), at which tracking stops.
- Uses the devices of the Equipment Setup by exact ids: the mount, the main camera, the guide output, the focuser, the rotator, and the dome.
- Waits after the flip for a dome that follows the mount, by [Dome Slaving](dome-slaving.md) or by its driver, to reach the slit; it never holds or commands the dome.
- Pauses the main camera's capture at a frame boundary through Camera Acquisition (`api/src/captures.ts`) and suspends [Guiding](guiding.md) of the setup's guide output.
- Flips through `MountCommands`, measures and recenters with [Target Centering](target-centering.md), and refocuses with [Auto Focus](auto-focus.md).
- Holds the mount, guide output, camera, and focuser under one reservation of its own, with the filter wheel its Auto Focus holds, and the filter wheel and focuser of the solve filter of its Target Centering when one runs (see [Operation Lifecycle Rules](operation-lifecycle-rules.md)); admitted under the reservation of a caller, it runs inside that one instead, and reserves, cancels, and releases nothing of it.
- Started from the [Meridian Flip](meridian-flip.md) tool; its policy is a profile preference of the web.
- Every ended execution becomes a [Notification](notifications.md).
- [Safety](safety.md) cancels its reservation, and the execution with it, when a shutdown needs the devices it holds.
- Nothing survives the process: arms, executions, and the reservation are memory only, and a restart re-arms nothing and replays no motion.

## Rules and Limitations

- One execution runs per physical mount, and an arm is consumed by the execution it starts.
- A flip is always sent, never corrected by a pointing model, and never repeated.
- A flip is verified only by a pier side the driver reports; an inference from plate solutions is supporting evidence, never a mechanical confirmation.
- Only an accepted flip goes on to recentering and Auto Focus, and the Executor alone suspends and restores guiding.
- A paused capture of DARK or BIAS frames is never recentered nor refocused for: it has no stars and may stand at the [Dark Filter](dark-filter.md), whose wheel it lends with its camera; a flip that could only be inferred from plate solutions is refused while it pauses one.
- A dome that follows the mount is waited for, within a bounded time, before anything measures; one that does not reach the slit fails the execution and leaves the capture paused. A dome that follows nothing is not waited for.
- A flip that leaves the mount not tracking has it track again before anything measures or images; a mount that cannot fails the execution.
- The capture resumes only when every step succeeded, or when the execution ended before the mount moved with guiding as the capture left it and the mount still tracking; otherwise it stays paused for the operator, and a flip motion that fails with the mount still moving leaves the execution blocked.
- A flip must end before the earlier of the firmware limit and the limit past the meridian declared on the mount; an arm whose window closes after that limit is refused as it is armed, not once its window opened.
- Only the main camera's capture is paused, a non-sidereal target is never flipped, the firmware limit is only what the operator enters, and no rotator is moved: its recentering asks no orientation, and a flip turns the field by half a turn, which keeps an orientation that allows it.
- Admitted under the reservation of a caller, it needs every device it commands held by that reservation, is refused while a capture of the main camera runs (such a caller flips between its frames, so nothing is paused), and is refused before the window instead of waiting for it: the caller decides the instant. A cancel stops its pending steps and what it started, the flip motion included, and leaves the rest of the reservation to the caller; a revocation of that reservation cancels it, and the caller is told too.
- Hardware acceptance on a real mount (timing against the firmware, cable clearance) is the operator's.
