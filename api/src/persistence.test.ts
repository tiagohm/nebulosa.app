import { expect, test } from 'bun:test'
import { join } from 'path'

// Operational state lives only in the database of api/src/database. These guards fail when a source file starts writing
// state another way: an atomic file write, an appended journal, a database of its own, or browser storage beyond the view
// state of web/src/profile/view.ts. A new use that is not operational state, such as a file of an external provider, joins
// the allowlist with the reason.

const ROOT = join(import.meta.dir, '..', '..')

// Uses each pattern allows, by path relative to the repository root, with why.
const ALLOWED: Readonly<Record<string, Readonly<Record<string, string>>>> = {
	'writeAtomically(': {
		'api/src/util.ts': 'the helper itself',
		'api/src/astronomicaltime.eop.ts': 'IERS tables, files of an external provider',
	},
	'appendFile(': {
		'api/src/calibrationlibrary.analysis.ts': 'a master and its spill files being written in the staging of a job',
	},
	'new Database(': {
		'api/src/database/connection.ts': 'the operational database',
		'api/src/database/baseline.ts': 'an in-memory copy of the baseline schema to compare tables with, closed before returning',
		'api/src/sky/fixture.ts': 'an in-memory sky catalog for tests',
	},
}

const TEST_FILE_REGEX = /\.test\.tsx?$/

// Source files of api and web, without tests, by path relative to the repository root.
async function sources() {
	const files: { path: string; text: string }[] = []

	for (const workspace of ['api/src', 'web/src']) {
		for await (const file of new Bun.Glob('**/*.{ts,tsx}').scan({ cwd: join(ROOT, workspace) })) {
			if (TEST_FILE_REGEX.test(file)) continue
			const path = `${workspace}/${file.replaceAll('\\', '/')}`
			files.push({ path, text: await Bun.file(join(ROOT, path)).text() })
		}
	}

	return files
}

const files = await sources()

test('no source writes operational state outside the database', () => {
	expect(files.length).toBeGreaterThan(100)

	for (const [pattern, allowed] of Object.entries(ALLOWED)) {
		const users = files.filter(({ text }) => text.includes(pattern)).map(({ path }) => path)
		expect({ pattern, users: users.filter((path) => !(path in allowed)) }).toEqual({ pattern, users: [] })
	}
})

test('the web keeps only the view state of the tab in browser storage', () => {
	const web = files.filter(({ path }) => path.startsWith('web/'))
	// The view state of the tab (panels, last directories, the active profile, …), never operational state.
	expect(web.filter(({ text }) => /\b(localStorage|sessionStorage|indexedDB)\b/.test(text)).map(({ path }) => path)).toEqual(['web/src/profile/view.ts'])
})

test('the tables of the Sequencer are written only through their stores', () => {
	const writes = /\b(INSERT\s+(OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM)\s+sequencer_(plans|progress|runs|run_frames)\b/
	expect(files.filter(({ text }) => writes.test(text)).map(({ path }) => path)).toEqual(['api/src/sequencer.store.ts'])
})
