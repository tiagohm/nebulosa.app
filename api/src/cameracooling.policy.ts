// Pure decisions of Camera Cooling (cameracooling.ts): where a ramp has brought the setpoint after a time, when a
// ramped setpoint is worth commanding, and how long a reading has stayed inside the tolerance of a target. Nothing here
// reads a device or a clock; temperatures are degrees Celsius, rates degrees Celsius per minute, durations seconds, and
// instants monotonic milliseconds.

// Smallest change of a ramped setpoint worth commanding, in degrees Celsius: a slow ramp moves the setpoint by a
// fraction of a degree between readings, and commanding each fraction would flood the driver. The target itself is
// always commanded, whatever its distance from the last setpoint.
export const RAMP_STEP = 0.5

// Interval between readings of the sensor temperature while a ramp or a wait runs, in milliseconds. The value read
// stands between driver updates, since a driver reports only changes.
export const TEMPERATURE_POLL = 1000

// Time an Alert of a thermometer stands, in milliseconds. A repeated Alert is notified again, but its end with an
// unchanged value is not, so an old one cannot be held against the sensor forever.
export const ALERT_WINDOW = 30000

// Returns the setpoint, in degrees Celsius rounded to 0.1, that a ramp from start toward target at rate degrees per minute
// (positive) has reached after elapsed seconds (non-negative); never past the target, in whichever direction it lies.
export function rampSetpoint(start: number, target: number, rate: number, elapsed: number) {
	const reached = (rate * elapsed) / 60
	const setpoint = target >= start ? Math.min(target, start + reached) : Math.max(target, start - reached)
	return setpoint === target ? target : Math.round(setpoint * 10) / 10
}

// Returns the setpoint to command now, or undefined when none is due: the planned one once it moved RAMP_STEP or more
// from the one last commanded (or when none was), and the target once the ramp reached it and it was not commanded yet.
export function nextRampCommand(planned: number, commanded: number | undefined, target: number): number | undefined {
	if (planned === target) return commanded === target ? undefined : target
	return commanded === undefined || Math.abs(planned - commanded) >= RAMP_STEP ? planned : undefined
}

// Advances the wait for a stable temperature: returns the monotonic instant in milliseconds the reading entered the
// tolerance, kept while it stays inside, or undefined once it leaves. The reading stays valid between updates, because
// a driver reports only changes: a sensor that holds its target publishes nothing.
export function advanceThermalHold(since: number | undefined, temperature: number, target: number, tolerance: number, now: number): number | undefined {
	return Math.abs(temperature - target) <= tolerance ? (since ?? now) : undefined
}
