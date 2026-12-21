import { expect, test } from 'bun:test'
import { attentionReadiness, devicesReadiness } from './rigreadiness'

test('counts the assigned roles whose device is connected', () => {
	expect(devicesReadiness(['connected', 'connected', 'notSelected'], true, false)).toEqual({ text: '2 of 2 connected', tone: 'ok' })
	expect(devicesReadiness(['connected', 'connecting'], true, false)).toEqual({ text: '1 of 2 connected', tone: 'warning' })
	expect(devicesReadiness(['connected', 'disconnected'], true, false)).toEqual({ text: '1 of 2 connected', tone: 'danger' })
})

test('raises no alarm while the device lists of an open connection are still loading', () => {
	expect(devicesReadiness(['unavailable', 'unavailable'], true, true)).toEqual({ text: 'Loading…', tone: 'muted' })
	expect(devicesReadiness(['unavailable', 'unavailable'], true, false)).toEqual({ text: '0 of 2 connected', tone: 'danger' })
})

test('is muted while no connection of the profile is open, and asks for roles while none is assigned', () => {
	expect(devicesReadiness(['connectionClosed', 'connectionClosed'], false, false)).toEqual({ text: '0 of 2 connected', tone: 'muted' })
	expect(devicesReadiness(['connectionClosed'], false, true)).toEqual({ text: '0 of 1 connected', tone: 'muted' })
	expect(devicesReadiness(['notSelected', 'notSelected'], true, true)).toEqual({ text: 'No role assigned', tone: 'warning' })
	expect(devicesReadiness([], true, false)).toEqual({ text: 'No role assigned', tone: 'warning' })
})

test('says nothing asks for attention and opens no device without failures or warnings', () => {
	expect(attentionReadiness([], [])).toEqual({ text: 'Nothing', tone: 'ok', details: [] })
})

test('names the devices that ask for attention and opens the one of the first failure', () => {
	const mount = { id: 'm', connectionId: 'c', name: 'Mount' }
	const errors = [
		{ deviceId: 'cam', name: 'Camera', message: 'Exposure failed' },
		{ deviceId: 'foc', name: 'Focuser', message: 'Timed out' },
	]
	const warnings = [{ device: mount, message: 'Reports a site 12 km away' }]

	expect(attentionReadiness(errors, warnings)).toEqual({
		text: '2 failures · 1 warning · Camera, Focuser, and Mount',
		tone: 'danger',
		deviceId: 'cam',
		deviceName: 'Camera',
		details: ['Camera: Exposure failed', 'Focuser: Timed out', 'Mount: Reports a site 12 km away'],
	})
})

test('opens the device of the first warning without a failure, and names a device once', () => {
	const mount = { id: 'm', connectionId: 'c', name: 'Mount' }
	const warnings = [{ device: mount, message: 'Reports a site 12 km away' }]

	expect(attentionReadiness([], warnings)).toEqual({ text: '1 warning · Mount', tone: 'warning', deviceId: 'm', deviceName: 'Mount', details: ['Mount: Reports a site 12 km away'] })
	expect(attentionReadiness([{ deviceId: 'm', name: 'Mount', message: 'Slew refused' }], warnings).text).toBe('1 failure · 1 warning · Mount')
})
