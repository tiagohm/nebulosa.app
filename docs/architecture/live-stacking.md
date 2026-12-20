# Live Stacking

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

Live Stacking integrates the light frames of Camera Acquisition as they arrive into online stacks, one per filter and field, that a camera tab shows and an operator saves.
It is a server-owned analysis session of one camera, not an operation: the session lives in `api/src/livestacking.ts`, the grouping policy in `livestacking.groups.ts`, the engine of fields and stacks in `livestacking.engine.ts` on a worker of its own, and the saved stacks in `livestacking.store.ts`, over the toolkit's live stacker.
The web tool is a camera operation of the Capture camera tabs (`web/src/images/LiveStackingTool.tsx`, `web/src/camera/LiveStackingPanel.tsx`, store `web/src/camera/livestacking.ts`).

## Purpose

An operator wants to see the integrated result while capturing, without waiting for an offline stack.
Live Stacking gives that view, calibrated when the operator chooses masters, and saves it as a linear FITS at any time.

## Relations

- Receives every light frame of Camera Acquisition of its camera through a frame sink of the capture service, beside [Frame Metrics](frame-metrics.md) (see [Capture Frames](capture-frames.md)), Preview Only frames included, and spans any number of captures.
- Groups frames by filter and acquisition cohort as [Image Stacking](image-stacking.md) keys them, and composes color views of mono stacks as it composes masters, sharing its color presets.
- Calibrates with the masters the operator chose from the [Calibration Library](calibration-library.md), limited to the camera's equipment ([Equipment Identity](equipment-identity.md)), leased while read.
- Serves its views as derived documents of the image store, so the viewer shows them and saves what it integrates.
- Saves stacks as products recorded in the database and on disk; a stack just saved opens in the Files tab of Darkroom (see [Persistence and State](persistence-and-state.md)).
- Shows each session of the profile's connection in the status bar, though it is no operation, and reports a failed session and a capture that ended with nothing stacked through [Notifications](notifications.md).

## Rules and Limitations

- It never commands or holds a device; it slows Camera Acquisition only by delaying the next exposure while its small in-memory queue is full.
- Every received frame is counted in exactly one outcome; a skipped frame is also counted by why it was skipped, and nothing else about a frame is kept.
- Closing a stopped session, starting a new one for its camera, and a reset discard its stacks; only what was saved stays.
- Each frame is measured after its calibration: the quality gate and the registration stars must see the frame that is stacked, without the hot pixels, amp glow, and dust shadows the masters remove. A frame of a session that chose no masters is measured raw, as [Frame Metrics](frame-metrics.md) measures it, which takes that measurement instead of measuring again.
- The Calibration Library never chooses masters: a stack is calibrated only with masters chosen before its frames arrive, and no stack mixes calibrated and uncalibrated frames.
- Retained memory of all sessions is bounded, nothing is evicted, and a new field, stack, or held frame beyond it is refused.
- A failed worker loses the session's stacks, and the capture goes on.
- A color stack of a one-shot-color camera cannot be composed with mono stacks.
- Sessions survive no restart and frames received before a session started are not replayed; only saved stacks persist.
