import { describe, expect, test } from 'bun:test'
import { proxy } from 'valtio'
import { keepViewEntries } from '../profile/view'
import { type ScreenWakeLockState, screenWakeLockEntry, watchScreenWakeLock } from './wakelock'

class MemoryStorage {
	readonly items = new Map<string, string>()

	get length() {
		return this.items.size
	}

	key(index: number) {
		return [...this.items.keys()][index] ?? null
	}

	getItem(key: string) {
		return this.items.get(key) ?? null
	}

	setItem(key: string, value: string) {
		this.items.set(key, value)
	}

	removeItem(key: string) {
		this.items.delete(key)
	}
}

class FakeSentinel extends EventTarget {
	released = false
	readonly type = 'screen' as const
	onrelease = null

	release() {
		if (!this.released) {
			this.released = true
			this.dispatchEvent(new Event('release'))
		}

		return Promise.resolve()
	}
}

class FakeWakeLock {
	readonly sentinels: FakeSentinel[] = []
	refuse = false

	request() {
		if (this.refuse) return Promise.reject(new Error('refused'))
		const sentinel = new FakeSentinel()
		this.sentinels.push(sentinel)
		return Promise.resolve(sentinel as unknown as WakeLockSentinel)
	}
}

class FakePage extends EventTarget {
	visibilityState: DocumentVisibilityState = 'visible'

	show(visibilityState: DocumentVisibilityState) {
		this.visibilityState = visibilityState
		this.dispatchEvent(new Event('visibilitychange'))
	}
}

function settle() {
	return new Promise((resolve) => {
		setTimeout(resolve, 0)
	})
}

function watch(state: ScreenWakeLockState, wakeLock: FakeWakeLock, page: FakePage) {
	return watchScreenWakeLock(state, wakeLock, page)
}

describe('screen wake lock', () => {
	test('holds the lock while enabled and releases it when turned off', async () => {
		const state = proxy<ScreenWakeLockState>({ enabled: false, held: false })
		const wakeLock = new FakeWakeLock()
		const stop = watch(state, wakeLock, new FakePage())

		await settle()
		expect(wakeLock.sentinels).toHaveLength(0)

		state.enabled = true
		await settle()
		expect(state.held).toBe(true)
		expect(wakeLock.sentinels).toHaveLength(1)

		state.enabled = false
		await settle()
		expect(state.held).toBe(false)
		expect(wakeLock.sentinels[0].released).toBe(true)
		stop()
	})

	test('asks again when the page becomes visible after hiding released it', async () => {
		const state = proxy<ScreenWakeLockState>({ enabled: true, held: false })
		const wakeLock = new FakeWakeLock()
		const page = new FakePage()
		const stop = watch(state, wakeLock, page)

		await settle()
		expect(state.held).toBe(true)

		page.show('hidden')
		await wakeLock.sentinels[0].release()
		expect(state.held).toBe(false)

		page.show('visible')
		await settle()
		expect(state.held).toBe(true)
		expect(wakeLock.sentinels).toHaveLength(2)
		stop()
		expect(wakeLock.sentinels[1].released).toBe(true)
	})

	test('stays enabled but not held when the browser refuses the lock', async () => {
		const state = proxy<ScreenWakeLockState>({ enabled: true, held: false })
		const wakeLock = new FakeWakeLock()
		wakeLock.refuse = true
		const stop = watch(state, wakeLock, new FakePage())

		await settle()
		expect(state.enabled).toBe(true)
		expect(state.held).toBe(false)
		stop()
	})

	test('does nothing without a wake lock API', () => {
		const state = proxy<ScreenWakeLockState>({ enabled: true, held: false })
		const stop = watchScreenWakeLock(state, undefined, new FakePage())
		expect(state.held).toBe(false)
		stop()
	})

	test('keeps the choice in local storage', async () => {
		const local = new MemoryStorage()
		const before = proxy<ScreenWakeLockState>({ enabled: false, held: false })
		const stopBefore = keepViewEntries([screenWakeLockEntry(before)], { local, session: new MemoryStorage() })
		before.enabled = true
		await settle()
		stopBefore()

		const after = proxy<ScreenWakeLockState>({ enabled: false, held: false })
		const stopAfter = keepViewEntries([screenWakeLockEntry(after)], { local, session: new MemoryStorage() })
		expect(after.enabled).toBe(true)
		stopAfter()
	})
})
