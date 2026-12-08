# Temperature Compensation

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

Temperature compensation by Nebulosa moves a focuser as a thermometer reports the temperature changing, so the focus found by Auto Focus or the operator holds through the night. It uses:

- a coefficient, in steps per °C;
- a smallest move;
- a largest total.

It moves the focuser only between frames of the Main Camera, whatever tool takes them.

It is `FocusCompensationService` (`api/src/focuscompensation.ts`), a service of the server, with the pure rules in `api/src/focuscompensation.policy.ts`. In the web, it is started and stopped from the Temperature compensation section of the focuser in Equipment Control. Its settings are in the Temperature compensation relation of the Equipment Setup (`web/src/equipment/temperaturecompensation.ts`), whose coefficient [Auto Focus](auto-focus.md) can fit from its history.

## Purpose

A tube changes length as it cools, and its best focus moves with it, often by more than the critical focus zone over a night. Running Auto Focus at every change of a degree costs frames and time. Following the temperature between frames keeps the focus in between the runs of Auto Focus that set it.

## Relations

- **What it reads:**
    - the focuser and the camera of the open connections, from [Equipment Control](equipment-control.md);
    - the thermometer of the relation: the probe of a focuser, a camera without a cooler, or a weather station of the equipment;
    - the coefficient and its bounds, a profile preference of the Temperature compensation relation, kept by the [equipment](equipment-identity.md) of the focuser and sent when compensation starts.
- **What it moves:** the focuser, through the backlash-compensated mover of the focuser commands, in one short operation per move.
- **The gate:** it moves the focuser from a frame gate of the capturer of [Capture Frames](capture-frames.md), registered after the dome-ready gate of [Dome Slaving](dome-slaving.md).
- **Auto Focus:** every [Auto Focus](auto-focus.md) of the focuser that completes sets its reference again. Auto Focus records the temperature of the same thermometer in its history, and fits the coefficient from it.
- **Focus offsets:** the move of a filter change with [Focus Offsets](focus-offsets.md) is kept as an outside move.
- **Notifications:** an end that was not asked for becomes a [Notification](notifications.md).
- **Persistence:** nothing of a running compensation is persisted; the relation is a profile preference.

## Rules and Limitations

- **Enabling:**
    - Compensation is enabled explicitly, once per physical focuser, with the Main Camera it moves between the frames of, and the thermometer it reads.
    - A restart of the server leaves it off.
    - A tab, a profile, or a reload never starts or stops it.
    - It needs a focuser that moves to absolute positions, a coefficient other than zero, and a thermometer that reports a temperature.
- **Between frames only:** the focuser moves before a frame of the Main Camera, never during an exposure; with no frames taken, it does not move.
- **Never holding the focuser:**
    - It never holds the focuser between frames.
    - A focuser that another operation holds, such as Auto Focus, a filter change, the Flat Wizard, or the [Meridian Flip Executor](meridian-flip-executor.md), is left alone for that frame.
    - A thermometer that reports nothing leaves the focuser where it is.
- **Under a reservation:**
    - A caller inside the process, such as a sequence that holds the focuser all night, can admit compensation under its reservation, which must hold the focuser.
    - The focuser is then free when no operation of that reservation holds it, and the moves run inside it.
    - It ends, with no warning, once the reservation no longer holds the focuser.
    - A move cancelled by its holder pausing, or by a safety command taking the focuser back, ends nothing by itself; only Stop on the focuser does.
    - A compensation a person enabled leaves a reserved focuser alone, and is disabled before a caller admits its own.
- **The reference:**
    - The reference is the temperature and position when compensation starts, and again after every completed Auto Focus.
    - After an Auto Focus, the temperature is the one it read when it read the same thermometer, else what that thermometer reads then.
    - A move of the focuser made by anything else shifts the reference by the same steps, so the operator's move or a focus offset is kept, never undone.
- **Bounds:** a correction below the smallest move waits until it grows; the total distance from the reference never exceeds the largest total.
- **The model:**
    - The coefficient is one for the focuser, shared by every filter.
    - Altitude, flexure, and the focuser's own driver compensation are not modelled.
    - The driver's own compensation must be off, or both move the focuser.
- **What ends it:**
    - disabling it;
    - Stop on the focuser during a compensation move;
    - a move that fails;
    - a disconnection or removal of the focuser, or the close of its connection;
    - for one admitted under a reservation, the release of that reservation.
