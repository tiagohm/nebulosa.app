import { expect, test } from 'bun:test'
import { join } from 'path'

const WEB = join(import.meta.dir, '..', '..')

// Longest static text of a notice, in characters: about two lines of a contextual panel. A longer explanation belongs to
// a How It Works section.
const NOTICE_MAX_LENGTH = 160

// Files the limit holds in so far; the list widens as the text of the other screens is cut.
const GUARDED = ['src/tools/safety/**/*.tsx', 'src/equipment/*Relation*.tsx', 'src/tools/astroweather/**/*.tsx', 'src/tonight/**/*.tsx', 'src/tools/observingplanner/**/*.tsx', 'src/tools/minorbodyfinder/**/*.tsx']

test('no static notice of the guarded files is longer than the limit', async () => {
	const found: string[] = []
	let read = 0

	for (const pattern of GUARDED) {
		for await (const file of new Bun.Glob(pattern).scan({ cwd: WEB })) {
			const path = file.replaceAll('\\', '/')
			const source = await Bun.file(join(WEB, path)).text()

			// Only a text without an expression or an element is read: a dynamic notice is out of reach.
			for (const [, text] of source.matchAll(/<Notice\b[^>]*>([^{<]*)<\/Notice>/g)) {
				read++
				const length = text.replaceAll(/\s+/g, ' ').trim().length
				if (length > NOTICE_MAX_LENGTH) found.push(`${path}: ${length} characters`)
			}
		}
	}

	expect(read).toBeGreaterThan(10)
	expect(found).toEqual([])
})
