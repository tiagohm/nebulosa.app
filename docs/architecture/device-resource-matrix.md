# Device Resource Matrix

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

What each operation requires and which devices it holds while it runs.

How availability is judged:

- Each tool's registry declares what it requires, and the web judges a role or a device (`web/src/equipment/availability.ts`) as ready, busy, unsupported, or the role or device state that prevents its use.
- Busy means a running operation holds that exact connection and device id.
- Unsupported is a connected device the operation can never run on, judged by the operation from the device state the server reports; it comes before busy, and Equipment Setup is its fix.
- A device reserved by a caller composing tools shows ready while no operation runs on it, and the server still refuses it to every manual operation (see [Operation Lifecycle Rules](operation-lifecycle-rules.md)).
- Conflicts are resolved by the arbiter on the server, never only in the browser, because several tabs and profiles may address the same device.
- A feature conflicts with every operation holding one of its devices, immediate settings included, and with nothing else, but for the guiding through the setup's guide output, which Target Centering and Camera Acquisition with Mount dithering keep from running beside them.

Operations, besides the view's camera:

- **Camera Acquisition**: requires nothing; holds the camera until its last frame arrived, with Mount dithering the mount and the guide output for the whole capture, with the dark filter the setup's filter wheel for the whole capture, and with a filter chosen for its frames that filter wheel for the whole capture and the focuser of its focus offsets only while the filter changes.
- **Live Stacking**: requires nothing; holds nothing, since it integrates the frames of Camera Acquisition.
- **Mount Nudge**: requires the mount; holds it only while a direction is held.
- **Guiding**: requires the guide output; holds the camera for the whole session, and the guide output and the mount it drives only while it guides.
- **Auto Focus**: requires the focuser; holds the camera, the focuser, and the setup's filter wheel for the whole session.
- **Focus offset calibration**: requires the focuser and the filter wheel; holds the camera, the focuser, and the wheel under a reservation for the whole calibration, its Auto Focus runs and filter changes running inside it.
- **DARV**: requires the mount; holds the camera and the mount during each measurement, free between them.
- **TPPA**: requires the mount and a plate solver; holds the camera and the mount for the whole session.
- **iPolar**: requires a plate solver, and the mount for the automatic rotation; holds the camera for the whole session, the mount too when the request names it, never the guide output.
- **Mount pointing session**: requires the mount, a plate solver, and the main camera; holds the camera and the mount for each stretch of work, free while paused.
- **Mount pointing verification**: requires the mount and a plate solver; holds the camera and the mount for the whole test.
- **Target Centering**: requires the mount and a plate solver; holds the camera for the whole session, with the filter wheel and the focuser of its focus offsets for a solve filter, and the mount, with the rotator for a Center of an orientation, from when the guiding it stopped released it until the end.
- **Flat Wizard**: requires nothing, the filter wheel, flat panel, and cover being optional; holds the camera and the devices it uses for the whole session, also while it waits for the operator, and the setup's focuser when it applies focus offsets.
- **Matched Flats**: requires the camera and the flat panel, and the rotator for lights taken at an angle; holds them, the filter wheel, the focuser of the focus offsets, and the cover under one reservation for the whole run, its own or the one of a caller that admits it, the Flat Wizard sessions running inside it.
- **Dark Library Wizard**: requires nothing, the filter wheel, flat panel, and cover being optional; holds the camera and the devices its protection selected for the whole session, also while paused.
- **Sky slew**: requires the mount; holds it until the slew ends.
- **Mount Remote Control**: requires the mount, no camera; holds it during a client's goto or manual motion.
- **Meridian Flip Monitor**: requires the mount, no camera; holds nothing, since it only reads the mount.
- **Safety**: reads its sources, holding none; holds nothing while it watches, and during a shutdown it cancels whatever holds the guarded mount, dome, cover, and cameras, then holds the free ones under a reservation of its own until its last step.
- **Sequencer**: requires the main camera and the mount, and every device its plan uses (the guide camera and guide output, the dome, the cover, the flat panel, the rotator for an orientation); holds them, with the filter wheel, the focuser, and the rotator the setup has, under one reservation for the whole run, every tool and follower running inside it, the Meridian Flip Executor and Matched Flats included.
- **Meridian Flip Executor**: requires the mount, the main camera, the guide output, and the focuser; holds them under a reservation, with the filter wheel its Auto Focus holds and the filter wheel and focuser its Target Centering solves through, and the capture and the guiding lending their devices as guests, the wheel of a capture through the dark filter included.
- **Equipment Control motion**: requires the device shown; holds it until the motion ends, a pulse of the setup's guide output also the mount it drives, and a filter change with focus offset also the setup's focuser until it stands at its target, refused while the setup's Main Camera is busy.
- **Equipment Control held motion (dome rotation)**: requires the dome; holds it only while a direction is held.
- **Dome Slaving**: requires the dome and a mount that reports its site; holds the dome for as long as it follows, the mount and the gated camera only read.
- **Temperature Compensation**: requires the focuser and a thermometer; holds the focuser only during each move before a frame, and leaves alone a focuser another operation holds; the camera and the thermometer are only read.
- **Equipment Control setting**: requires the device shown; holds it for the command only.
- **Camera Cooling (cooling and warm-up)**: requires the camera; holds it from the first setpoint to the end of the wait, so no exposure starts meanwhile.
- **INDI property write**: requires the device shown; holds it until the driver ends the change.
