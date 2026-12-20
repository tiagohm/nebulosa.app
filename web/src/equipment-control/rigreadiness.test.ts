import { expect, test } from 'bun:test'
import { devicesReadiness } from './rigreadiness'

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
