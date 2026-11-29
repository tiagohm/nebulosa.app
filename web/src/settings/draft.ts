// Drafts of the record editors of Settings (observing sites, catalog cameras and telescopes): whether an edit started
// from values another tab has saved over since, which its save would overwrite without a conflict, since the store
// writes the whole draft from the revision it holds now.

// Whether a draft is outdated: it changed from the base it was edited from, the record saved since differs from that
// base, and the draft does not already hold the saved values. `saved` is absent for a record not saved yet; `same` says
// whether two drafts hold the same values.
export function draftOutdated<D>(base: D, saved: D | undefined, draft: D, same: (a: D, b: D) => boolean): boolean {
	return saved !== undefined && !same(saved, base) && !same(draft, base) && !same(draft, saved)
}
