import { Database } from 'bun:sqlite'
import { mkdirSync } from 'fs'
import { dirname } from 'path'
import { errorCode } from '../util'

// Opening of the SQLite connection of the operational database: the settings every connection runs with, the
// exclusive lock that keeps a second server off the same file when asked for, the SQL functions the queries call, and
// the check of the SQLite the runtime carries.

// Name of a database that lives in memory only, as the tests open it.
export const MEMORY_DATABASE = ':memory:'

// Oldest SQLite the schema runs on: STRICT tables (3.37) and the JSON functions built in by default (3.38).
const MINIMUM_SQLITE_VERSION = [3, 38, 0] as const

// Time a statement of a connection without the exclusive lock waits for another process that holds the file, in
// milliseconds.
const BUSY_TIMEOUT = 5000

// Opens the database at file with the settings of the server, creating the file and its directory when missing.
// Foreign keys are enforced and the journal is a WAL synced on every commit. When exclusive, the lock taken by the first
// access is held until the connection closes, so no other process can read or write the file meanwhile, a second server
// included; otherwise other processes, such as a database browser, read and write it beside the server, which waits up to
// BUSY_TIMEOUT for them. Throws an Error that says why it cannot be opened: another process holds it, the file is not a
// database, or the SQLite of the runtime is too old. Never deletes or rewrites an existing file.
export function openConnection(file: string, exclusive = true): Database {
	if (file !== MEMORY_DATABASE) mkdirSync(dirname(file), { recursive: true })
	const db = new Database(file, { create: true, strict: true })

	try {
		// Before the WAL is enabled, so SQLite uses no shared memory and keeps the lock of the first access.
		if (exclusive) db.run('PRAGMA locking_mode = EXCLUSIVE')
		else db.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT}`)
		db.run('PRAGMA journal_mode = WAL')
		db.run('PRAGMA synchronous = FULL')
		db.run('PRAGMA foreign_keys = ON')
		db.function('fold', { deterministic: true }, (text: string | null) => (text === null ? null : foldText(text)))
		checkCapabilities(db)
		return db
	} catch (error) {
		db.close()
		throw openError(file, error, exclusive)
	}
}

// Returns text in the form names are searched in: decomposed, without combining marks, in lower case, so neither
// accents nor the case of any script tell two names apart. Every connection offers it to its queries as the SQL
// function fold(text), NULL for NULL; only the server's connections have it, so the schema (indexes, CHECK constraints,
// generated columns, views, triggers) never calls it, or another program could not read the file.
export function foldText(text: string) {
	return text.normalize('NFD').replaceAll(/\p{M}/gu, '').toLowerCase()
}

// Throws when the SQLite of the runtime lacks what the schema needs.
function checkCapabilities(db: Database) {
	const { version } = db.query<{ version: string }, []>('SELECT sqlite_version() AS version').get()!
	const parts = version.split('.').map(Number)
	const index = MINIMUM_SQLITE_VERSION.findIndex((minimum, i) => (parts[i] ?? 0) !== minimum)

	if (index >= 0 && (parts[index] ?? 0) < MINIMUM_SQLITE_VERSION[index]) {
		throw new Error(`SQLite ${version} is older than ${MINIMUM_SQLITE_VERSION.join('.')}`)
	}

	db.query('SELECT json_valid(?) AS valid').get('{}')
}

// Error of a database that cannot be opened, saying why in words an operator acts on; a lock is another server's when
// the connection asked for the exclusive one, which every server does.
function openError(file: string, error: unknown, exclusive: boolean) {
	const code = errorCode(error)
	if (code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED') return new Error(exclusive ? `Another Nebulosa server uses ${file}` : `${file} is locked by another process`, { cause: error })
	if (code === 'SQLITE_NOTADB' || code === 'SQLITE_CORRUPT') return new Error(`${file} is not a Nebulosa database or is damaged; it was left as it is`, { cause: error })
	return new Error(`${file} cannot be opened: ${Error.isError(error) ? error.message : String(error)}`, { cause: error })
}
