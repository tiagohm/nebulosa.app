// Static asset imports read with Bun's file loader (`with { type: 'file' }`), which resolve to the path of the file:
// its absolute path when running from source, and its path inside the executable once compiled.

// PNG image imported as a file; the default export is the path Bun.file reads it from.
declare module '*.png' {
	// Path of the image file, in the source tree or embedded in the executable.
	const path: string
	export default path
}
