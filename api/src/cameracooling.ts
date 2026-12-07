import type { CameraCommander } from 'nebulosa/src/devices/commanders/camera'
import type { Camera, Thermometer } from 'nebulosa/src/devices/indi/device'
import { type FailedOperationResult, failedOperationResult, type OperationContext, type OperationHandle, type OperationResult, type OperationScope, successfulOperationResult } from 'nebulosa/src/devices/orchestration/operation'
import { abortableDelay } from 'nebulosa/src/devices/orchestration/operation.wait'
import { resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { ALERT_WINDOW, advanceThermalHold, nextRampCommand, rampSetpoint, TEMPERATURE_POLL } from './cameracooling.policy'
import { COOLING_BUSY } from './cameras'
import { admissionResponse, admitCommand, type ClientResolver, type CommandAdmission, type CommandRefusal, type CommandRequest, findDevice, notFound, refusal, repeatedAdmission, resolveConnected } from './commands'
import type { DeviceRegistry } from './devices'
import { errorResponse } from './http'
import type { OperationProgressReporter, OperationRegistry, ToolInvocation } from './operations'

// Camera Cooling of the cameras of every open connection: bringing a sensor to a temperature and keeping it there long
// enough to be trusted, and warming it before its cooler is switched off. A cooling ramps the setpoint from the reported
// sensor temperature toward the target at a rate, commands the target, and waits until the readings stay inside a tolerance
// for a hold time; a warm-up ramps the setpoint up to a warm target the same way, waits until the reading reaches it, and
// only then switches the cooler off, so a cold sensor is never left to warm on its own. A command of the driver is only
// dispatched, so readings alone decide; a driver reports only changes, so a silent sensor holds its last reading.
//
// Each runs as a camera.cool or camera.warm operation that holds the camera from the first setpoint to the end of the wait,
// so a capture is refused meanwhile, as every cooling change is while a frame integrates. A caller inside the process admits
// either under its reservation of the camera, and a service that already holds the camera (the Dark Library Wizard) runs
// the same procedures inside its own operation through approach and stabilize. The timeout of a wait counts from the
// moment the target was commanded, so a slow ramp never consumes it. A stop cancels the cooling or warm-up of a camera only,
// never a capture, and leaves the setpoint where the ramp left it. Temperatures are degrees Celsius, rates degrees Celsius
// per minute, and durations seconds.

// Cooling of a sensor to a target.
export interface CoolingPlan {
	// Target sensor temperature, in degrees Celsius.
	readonly target: number
	// Rate the setpoint moves toward the target, in degrees Celsius per minute, positive; absent commands the target at once.
	readonly rate?: number
	// Largest distance of a reading from the target counted as reached, in degrees Celsius; positive.
	readonly tolerance: number
	// Time the readings must stay inside the tolerance, in seconds; 0 accepts the first reading inside.
	readonly hold: number
	// Longest wait for the hold once the target was commanded, in seconds; positive.
	readonly timeout: number
}

// Warm-up of a sensor before its cooler is switched off.
export interface WarmingPlan {
	// Setpoint the sensor is warmed to before the cooler is switched off, in degrees Celsius, near the ambient temperature.
	readonly target: number
	// Rate the setpoint moves up to the target, in degrees Celsius per minute, positive; absent commands the target at once.
	readonly rate?: number
	// Largest distance of a reading from the target counted as reached, in degrees Celsius; positive.
	readonly tolerance: number
	// Longest wait for the reading once the target was commanded, in seconds; positive.
	readonly timeout: number
}

// Body of POST /api/connections/:id/cameras/:deviceId/cool.
export interface CameraCoolRequest extends CommandRequest, CoolingPlan {}

// Body of POST /api/connections/:id/cameras/:deviceId/warm.
export interface CameraWarmRequest extends CommandRequest, WarmingPlan {}

// Stage of a ramp or a wait, as an observer receives it with every reading:
// - ramping: the setpoint moves toward the target;
// - waiting: the target is commanded and the reading is outside the tolerance;
// - holding: the reading is inside the tolerance and the hold runs.
export type CoolingPhase = 'ramping' | 'waiting' | 'holding'

// Receives every reading of a ramp or a wait with its stage, the sensor temperature, and the setpoint last commanded,
// in degrees Celsius.
export type CoolingObserver = (phase: CoolingPhase, temperature: number, setpoint: number) => void

// Thermometer readings of a camera beyond its value.
interface TemperatureActivity {
	// Instant the driver last changed the reading, Unix milliseconds.
	readonly changedAt: number
	// Whether the driver reported an Alert on the vector.
	readonly alert: boolean
}

// Returns a failure with a detail meant for people, keeping its reason.
function failedWith(result: FailedOperationResult, message: string) {
	return failedOperationResult(result.reason, result.error ? `${message}: ${result.error}` : message)
}

// Formats a temperature in degrees Celsius for a progress message, to a tenth of a degree.
function celsius(value: number) {
	return `${value.toFixed(1)} °C`
}

// Returns an observer reporting the stages of an operation as its progress: the ramp as step 1, the wait as step 2, of steps.
// A message is published only when it changes, so a sensor holding its temperature sends nothing.
function progressOf(report: OperationProgressReporter, target: number, steps: number, waiting: string): CoolingObserver {
	let last: string | undefined

	return (phase, temperature, setpoint) => {
		const message = phase === 'ramping' ? `Ramping to ${celsius(setpoint)} (${celsius(temperature)})` : `${waiting} ${celsius(target)} (${celsius(temperature)})`
		if (message === last) return
		last = message
		report({ step: phase === 'ramping' ? 1 : 2, steps, message })
	}
}

// Camera Cooling over the cameras of every open connection.
export class CameraCooling implements Disposable {
	// Thermometer activity of each camera.
	readonly #temperatures = new Map<Thermometer, TemperatureActivity>()
	// Cooling or warm-up running on each camera, by its resource key, until it settles.
	readonly #running = new Map<string, OperationHandle<void>>()

	// Follows the thermometers: updates arrive only on changes, so the time of the last one is all a reading's age is.
	readonly #thermometers = {
		added: () => {},
		updated: (device: Thermometer, property: string, state?: string) => {
			if (property === 'temperature') this.#temperatures.set(device, { changedAt: Date.now(), alert: state === 'Alert' })
		},
		removed: (device: Thermometer) => {
			this.#temperatures.delete(device)
		},
	}

	// Creates the service over the device registry; client resolves an open connection id to its client, operations runs
	// and publishes every cooling and warm-up, and commander sends the cooler and setpoint commands (the one of the camera
	// commands, so every command of one camera is confirmed by the same handler).
	constructor(
		readonly devices: DeviceRegistry,
		readonly client: ClientResolver,
		readonly operations: OperationRegistry,
		readonly commander: CameraCommander,
	) {
		devices.thermometers.addHandler(this.#thermometers)
	}

	// Returns the failure of a thermometer that stopped being evidence, or undefined: a camera disconnected, no longer
	// reporting its temperature, or whose driver reported a temperature Alert within ALERT_WINDOW.
	thermalFault(camera: Camera): FailedOperationResult | undefined {
		if (!camera.connected) return failedOperationResult('disconnected')
		if (!camera.hasThermometer) return failedOperationResult('unexpectedState', `${camera.name} stopped reporting its temperature`)
		const activity = this.#temperatures.get(camera)
		if (activity?.alert && Date.now() - activity.changedAt < ALERT_WINDOW) return failedOperationResult('alert', `The driver of ${camera.name} reports a temperature alert`)
		return undefined
	}

	// Returns the age of the latest reading of a camera, in seconds, or undefined until a change was seen.
	temperatureAge(camera: Camera) {
		const activity = this.#temperatures.get(camera)
		return activity && (Date.now() - activity.changedAt) / 1000
	}

	// Brings the setpoint of a camera held by context to target: switches the cooler on first when switchOn and it can be,
	// then ramps the setpoint from the reported sensor temperature at rate degrees Celsius per minute (absent commands the
	// target at once), commanding it every RAMP_STEP, and resolves once the target was commanded. observe receives every
	// reading of the ramp. Fails with a thermal fault, a command the driver refused or never confirmed, or the cancellation
	// of context.
	async approach(context: OperationContext, camera: Camera, target: number, rate: number | undefined, switchOn: boolean, observe?: CoolingObserver): Promise<OperationResult<void>> {
		const fault = this.thermalFault(camera)
		if (fault) return fault

		if (switchOn && camera.hasCoolerControl && !camera.cooler) {
			const switched = await this.commander.cooler(context, camera, true)
			if (!switched.ok) return failedWith(switched, 'The cooler did not switch on')
		}

		const start = camera.temperature
		const began = performance.now()
		let commanded: number | undefined

		for (;;) {
			const planned = rate === undefined ? target : rampSetpoint(start, target, rate, (performance.now() - began) / 1000)
			const next = nextRampCommand(planned, commanded, target)

			if (next !== undefined) {
				const sent = await this.commander.temperature(context, camera, next)
				if (!sent.ok) return failedWith(sent, 'The target temperature was not accepted')
				commanded = next
			}

			if (commanded === target) return successfulOperationResult(undefined)
			observe?.('ramping', camera.temperature, commanded ?? start)

			const waited = await abortableDelay(TEMPERATURE_POLL, context.signal)
			if (!waited.ok) return waited
			const thermal = this.thermalFault(camera)
			if (thermal) return thermal
		}
	}

	// Waits until the readings of a camera held by context stay within tolerance of target for hold seconds, for at most
	// timeout seconds, restarting the hold whenever a reading leaves the tolerance; commands nothing. observe receives
	// every reading. Fails as timeout when the hold never completed, with a thermal fault, or with the cancellation of context.
	async stabilize(context: OperationContext, camera: Camera, target: number, tolerance: number, hold: number, timeout: number, observe?: CoolingObserver): Promise<OperationResult<void>> {
		const deadline = performance.now() + timeout * 1000
		let since: number | undefined

		for (;;) {
			const fault = this.thermalFault(camera)
			if (fault) return fault

			const now = performance.now()
			since = advanceThermalHold(since, camera.temperature, target, tolerance, now)
			observe?.(since === undefined ? 'waiting' : 'holding', camera.temperature, target)

			if (since !== undefined && now - since >= hold * 1000) return successfulOperationResult(undefined)
			if (now >= deadline) return failedOperationResult('timeout', `The sensor of ${camera.name} did not stay at ${target} °C within ${timeout} s`)

			const waited = await abortableDelay(TEMPERATURE_POLL, context.signal)
			if (!waited.ok) return waited
		}
	}

	// Cools a camera held by context as plan says: the cooler on, the setpoint ramped to the target, then the hold.
	async cool(context: OperationContext, camera: Camera, plan: CoolingPlan, observe?: CoolingObserver): Promise<OperationResult<void>> {
		const approached = await this.approach(context, camera, plan.target, plan.rate, true, observe)
		if (!approached.ok) return approached
		return await this.stabilize(context, camera, plan.target, plan.tolerance, plan.hold, plan.timeout, observe)
	}

	// Warms a camera held by context as plan says, then switches its cooler off: the setpoint ramped up to the warm target,
	// then a wait for the first reading inside the tolerance. A cooler already off is left alone. A failure before the reading
	// reached the target leaves the cooler on at the last setpoint, so a cold sensor is never left to warm unattended.
	// switchingOff is called once the cooler is about to be switched off.
	async warm(context: OperationContext, camera: Camera, plan: WarmingPlan, observe?: CoolingObserver, switchingOff?: () => void): Promise<OperationResult<void>> {
		if (camera.hasCoolerControl && !camera.cooler) return successfulOperationResult(undefined)

		const approached = await this.approach(context, camera, plan.target, plan.rate, false, observe)
		if (!approached.ok) return approached
		const reached = await this.stabilize(context, camera, plan.target, plan.tolerance, 0, plan.timeout, observe)
		if (!reached.ok || !camera.hasCoolerControl) return reached

		switchingOff?.()
		const switched = await this.commander.cooler(context, camera, false)
		return switched.ok ? switched : failedWith(switched, 'The cooler did not switch off')
	}

	// Starts a cooling. Responds 202 with the operation id; 404, 409 disconnected or busy, 422 when the camera cannot set
	// a target temperature or report its temperature.
	startCooling(connectionId: string, deviceId: string, request: CameraCoolRequest): Response {
		return admissionResponse(this.admitCool(connectionId, deviceId, request))
	}

	// Admits a cooling, under the invocation's reservation when given (which must then hold the camera), as a camera.cool
	// operation that ends once the hold completed, and returns it, or its refusal as startCooling answers it.
	admitCool(connectionId: string, deviceId: string, request: CameraCoolRequest, invocation?: ToolInvocation): CommandAdmission {
		const repeated = repeatedAdmission(this.operations, request)
		if (repeated) return repeated
		const resolved = this.#coolable(connectionId, deviceId, invocation)
		if (!resolved.ok) return resolved
		const camera = resolved.device
		const { token: _, ...plan } = request

		return admitCommand(this.operations, 'camera.cool', connectionId, camera, request, (scope, report) => this.#run(scope, camera, (context) => this.cool(context, camera, plan, progressOf(report, plan.target, 2, 'Stabilizing at'))), invocation)
	}

	// Starts a warm-up; answered like startCooling.
	startWarming(connectionId: string, deviceId: string, request: CameraWarmRequest): Response {
		return admissionResponse(this.admitWarm(connectionId, deviceId, request))
	}

	// Admits a warm-up, under the invocation's reservation when given (which must then hold the camera), as a camera.warm
	// operation that ends once the cooler is off, and returns it, or its refusal as startWarming answers it.
	admitWarm(connectionId: string, deviceId: string, request: CameraWarmRequest, invocation?: ToolInvocation): CommandAdmission {
		const repeated = repeatedAdmission(this.operations, request)
		if (repeated) return repeated
		const resolved = this.#coolable(connectionId, deviceId, invocation)
		if (!resolved.ok) return resolved
		const camera = resolved.device
		const { token: _, ...plan } = request

		return admitCommand(this.operations, 'camera.warm', connectionId, camera, request, (scope, report) => this.#run(scope, camera, (context) => this.warm(context, camera, plan, progressOf(report, plan.target, 3, 'Settling at'), () => report({ step: 3, steps: 3, message: 'Switching the cooler off' }))), invocation)
	}

	// Cancels the cooling or warm-up running on a camera, leaving the setpoint where the ramp left it, and resolves once it
	// ended. Responds 204, 404 when the camera is unknown or neither runs on it; a capture is never cancelled.
	async stopCooling(connectionId: string, deviceId: string): Promise<Response> {
		const camera = findDevice(this, connectionId, 'camera', deviceId)
		if (!camera) return notFound('Camera')
		const handle = this.#running.get(resourceKey(camera))
		if (!handle) return errorResponse('No cooling or warm-up runs on the camera', 404, 'notFound')
		await handle.cancel('aborted')
		return new Response(null, { status: 204 })
	}

	// Stops following the thermometers.
	[Symbol.dispose]() {
		this.devices.thermometers.removeHandler(this.#thermometers)
	}

	// Resolves the connected camera a cooling or warm-up can run on, or its refusal: 404, 409 disconnected or busy, 422
	// when it cannot set a target temperature or report its temperature.
	#coolable(connectionId: string, deviceId: string, invocation?: ToolInvocation): { readonly ok: true; readonly device: Camera } | CommandRefusal {
		const resolved = resolveConnected(this, connectionId, 'camera', deviceId, 'Camera')
		if (!resolved.ok) return resolved
		const camera = resolved.device
		if (!camera.canSetTemperature) return refusal('The camera cannot set a target temperature', 422, 'unsupported')
		if (!camera.hasThermometer) return refusal('The camera does not report its temperature', 422, 'unsupported')
		if (!this.operations.admits(camera, invocation)) return refusal(COOLING_BUSY, 409, 'busy')
		return resolved
	}

	// Runs a procedure in an operation of scope holding the camera, remembered as the one a stop cancels until it settles.
	#run(scope: OperationScope, camera: Camera, procedure: (context: OperationContext) => Promise<OperationResult<void>>) {
		const key = resourceKey(camera)
		const handle = scope.start('cameraCooling', [{ key, device: camera }], procedure)
		this.#running.set(key, handle)
		const forget = () => {
			if (this.#running.get(key) === handle) this.#running.delete(key)
		}
		void handle.result.then(forget, forget)
		return handle.result
	}
}

// Routes of Camera Cooling.
export function createCameraCoolingRoutes(cooling: CameraCooling) {
	return {
		'/api/connections/:id/cameras/:deviceId/cool': {
			// Starts a cooling; the outcome arrives as operation:updated events.
			POST: async (req) => cooling.startCooling(req.params.id, req.params.deviceId, (await req.json()) as CameraCoolRequest),
		},
		'/api/connections/:id/cameras/:deviceId/warm': {
			// Starts a warm-up; the outcome arrives as operation:updated events.
			POST: async (req) => cooling.startWarming(req.params.id, req.params.deviceId, (await req.json()) as CameraWarmRequest),
		},
		'/api/connections/:id/cameras/:deviceId/cooling/stop': {
			// Cancels the cooling or warm-up of a camera.
			POST: (req) => cooling.stopCooling(req.params.id, req.params.deviceId),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
