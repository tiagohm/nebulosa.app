import { proxy, subscribe } from 'valtio'
import type { ViewEntry } from '../profile/view'

// Screen wake lock of this browser: whether the operator asked to keep the screen awake, kept across the browser's
// restarts, and whether the browser holds the lock now. The browser releases the lock whenever the tab is hidden, and may
// release or refuse it on its own (a battery saver), so it is asked for again each time the tab becomes visible while the
// operator wants it. A browser without the Screen Wake Lock API, such as one reaching the server over plain HTTP, has none.

// Whether this browser keeps the screen awake.
export interface ScreenWakeLockState {
	// Whether the operator asked to keep the screen awake.
	enabled: boolean
	// Whether the browser holds the lock now; false while it is being asked for, after it refused, and after it released it.
	held: boolean
}

// Screen wake lock of the tab (watchScreenWakeLock), whose choice is kept by screenWakeLockEntry.
export const screenWakeLock = proxy<ScreenWakeLockState>({ enabled: false, held: false })

// Page whose visibility decides when the lock can be held.
export type WakeLockPage = Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>

// Returns the Screen Wake Lock API of this browser; undefined outside a secure context or where it is not implemented.
export function browserWakeLock(): WakeLock | undefined {
	return typeof navigator !== 'undefined' && 'wakeLock' in navigator ? navigator.wakeLock : undefined
}

// Keeps whether the operator asked to keep the screen awake.
export function screenWakeLockEntry(state: ScreenWakeLockState): ViewEntry {
	return {
		name: 'screenWakeLock',
		store: state,
		restore: (value) => {
			if (value === true) state.enabled = true
		},
		value: () => (state.enabled ? true : undefined),
	}
}

// Holds the screen wake lock while the operator wants it and the page is visible, asking for it again when the page
// becomes visible, and releases it when the operator turns it off. Does nothing without a wake lock API. Returns a
// function that releases the lock and stops watching.
export function watchScreenWakeLock(state: ScreenWakeLockState, wakeLock: WakeLock | undefined = browserWakeLock(), page: WakeLockPage = document): () => void {
	if (!wakeLock) return () => undefined

	let sentinel: WakeLockSentinel | undefined
	let requesting = false
	let stopped = false
	let enabled = state.enabled

	// Releases the lock held now, if any.
	function release() {
		const current = sentinel
		sentinel = undefined
		state.held = false
		if (current && !current.released) void current.release().catch(() => undefined)
	}

	// Asks for the lock when the operator wants it, the page is visible, and it is neither held nor being asked for.
	function acquire() {
		if (!wakeLock || stopped || !state.enabled || sentinel || requesting || page.visibilityState !== 'visible') return
		requesting = true

		wakeLock.request('screen').then(
			(lock) => {
				requesting = false

				if (stopped || !state.enabled) {
					void lock.release().catch(() => undefined)
					return
				}

				sentinel = lock
				state.held = true

				lock.addEventListener('release', () => {
					if (sentinel !== lock) return
					sentinel = undefined
					state.held = false
				})
			},
			() => {
				requesting = false
				state.held = false
			},
		)
	}

	// Asks for the lock again once the page is shown, since hiding it released the lock.
	function handleVisibilityChange() {
		acquire()
	}

	const unsubscribe = subscribe(state, () => {
		if (state.enabled === enabled) return
		enabled = state.enabled
		if (enabled) acquire()
		else release()
	})

	page.addEventListener('visibilitychange', handleVisibilityChange)
	acquire()

	return () => {
		stopped = true
		unsubscribe()
		page.removeEventListener('visibilitychange', handleVisibilityChange)
		release()
	}
}
