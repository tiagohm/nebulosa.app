// Ordering of the snapshot refreshes of a store that mirrors server state against the events it applies meanwhile. A
// snapshot is fetched over HTTP while events keep arriving over the event socket, so an event may be applied before
// the response of a snapshot taken earlier on the server. The store records the keys its events change while a refresh
// is in flight, and the snapshot never replaces or drops them: the event is at least as new as the snapshot for that
// key. A refresh started later supersedes an earlier one, whose response is then ignored.

// Refreshes of one store, at most one applied at a time.
export class SnapshotRefreshes {
	// Number of the latest refresh started.
	#generation = 0
	// Whether the latest refresh is still waiting for its response.
	#inFlight = false
	// Keys changed by events since the latest refresh started.
	readonly #updated = new Set<string>()

	// Starts a refresh, superseding any earlier one. Returns its token.
	start(): number {
		this.#inFlight = true
		this.#updated.clear()
		return ++this.#generation
	}

	// Whether the refresh of token is the latest one, so its response may be applied.
	current(token: number): boolean {
		return token === this.#generation
	}

	// Ends the refresh of token, applied or not; an earlier refresh ending changes nothing.
	end(token: number): void {
		if (!this.current(token)) return
		this.#inFlight = false
		this.#updated.clear()
	}

	// Records that an event changed key; kept only while a refresh is in flight.
	updated(key: string): void {
		if (this.#inFlight) this.#updated.add(key)
	}

	// Whether an event changed key since the latest refresh started, so its snapshot must leave key as it is.
	changed(key: string): boolean {
		return this.#updated.has(key)
	}

	// Returns the records of a snapshot by the key keyOf gives each one, keeping instead, for every key an event changed
	// since the latest refresh started, what the events left: the known record, or none when an event removed it, whether
	// or not the snapshot lists it.
	merge<T>(known: Readonly<Record<string, T>>, snapshot: readonly T[], keyOf: (record: T) => string): Record<string, T> {
		const records: Record<string, T> = {}
		for (const record of snapshot) records[keyOf(record)] = record

		for (const key of this.#updated) {
			if (Object.hasOwn(known, key)) records[key] = known[key]
			else delete records[key]
		}

		return records
	}
}

// Snapshots of a store that mirrors several server connections, each fetched on its own while the events of every
// connection keep arriving: per connection, a refresh started later supersedes an earlier one, and the events of the
// connection received while its snapshot is in flight are queued, to be replayed in order onto the snapshot, which may
// predate them. Events of one connection never wait for the snapshot of another.
export class ConnectionSnapshots<E> {
	// Number of the latest refresh started, by connection id.
	readonly #generations = new Map<string, number>()
	// Events received while the latest refresh of a connection waits for its response, by connection id; present exactly
	// while that refresh is in flight.
	readonly #queues = new Map<string, E[]>()

	// Starts a refresh of a connection, superseding any earlier one of it. Returns its token.
	start(connectionId: string): number {
		const token = (this.#generations.get(connectionId) ?? 0) + 1
		this.#generations.set(connectionId, token)
		this.#queues.set(connectionId, [])
		return token
	}

	// Whether the refresh of token is the latest one of the connection, so its response may be applied.
	current(connectionId: string, token: number): boolean {
		return this.#generations.get(connectionId) === token
	}

	// Whether a refresh of the connection is in flight.
	loading(connectionId: string): boolean {
		return this.#queues.has(connectionId)
	}

	// Whether a refresh of any connection is in flight.
	anyLoading(): boolean {
		return this.#queues.size > 0
	}

	// Queues an event of a connection while its refresh is in flight; it must still be applied at once by the caller.
	queue(connectionId: string, event: E): void {
		this.#queues.get(connectionId)?.push(event)
	}

	// Returns the events queued for the in-flight refresh of a connection, in order, and empties its queue, for a
	// snapshot that was just applied.
	replay(connectionId: string): E[] {
		const queued = this.#queues.get(connectionId) ?? []
		if (this.#queues.has(connectionId)) this.#queues.set(connectionId, [])
		return queued
	}

	// Ends the refresh of token of a connection, applied or not; an earlier refresh ending changes nothing. The events it
	// queued are never replayed onto a later snapshot, which is newer than them.
	end(connectionId: string, token: number): void {
		if (this.current(connectionId, token)) this.#queues.delete(connectionId)
	}

	// Forgets a connection: its refresh in flight, if any, is superseded and its queued events dropped.
	forget(connectionId: string): void {
		this.#generations.set(connectionId, (this.#generations.get(connectionId) ?? 0) + 1)
		this.#queues.delete(connectionId)
	}
}
