import type { OpenConnectionStore } from './connection'
import type { AppDatabase } from './database'

// Store of the saved connections open now, so the server opens them again when it starts (open_connections): a row is
// added when a connection of a saved connection opens and removed when it is closed on request, while a lost one, or one
// open when the server stops, keeps its row. Deleting the saved connection deletes its row.

// Saved connections open now, kept in the operational database.
export class SqliteOpenConnectionStore implements OpenConnectionStore {
	// Creates the store over database.
	constructor(readonly database: AppDatabase) {}

	// Records a saved connection as open. A saved connection deleted meanwhile records nothing.
	opened(savedConnectionId: string) {
		this.database.write(() => this.database.db.query('INSERT OR IGNORE INTO open_connections (saved_connection_id) SELECT id FROM saved_connections WHERE id = ?').run(savedConnectionId))
	}

	// Forgets a saved connection closed on request.
	closed(savedConnectionId: string) {
		this.database.write(() => this.database.db.query('DELETE FROM open_connections WHERE saved_connection_id = ?').run(savedConnectionId))
	}

	// Returns the ids of the saved connections to open at startup.
	list(): string[] {
		return this.database.db
			.query<{ saved_connection_id: string }, []>('SELECT saved_connection_id FROM open_connections')
			.all()
			.map((row) => row.saved_connection_id)
	}
}
