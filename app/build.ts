import { join, relative } from 'path'
import { build } from 'bun'
import { author, description, version } from './package.json'
import bunTailwindPlugin from './tailwind.plugin'

// Repository root, passed to the build as the root of the embedded files; without it the root is the working
// directory of the build (app/), and the workers are embedded outside of it, under a path nothing finds.
const ROOT = join(import.meta.dir, '..')

// Image, star detection, star profile, streak detection, DARV analysis, Flat Wizard measurement, Dark Library Wizard measurement, Sensor Characterization analysis, Calibration Library integration, master dark subtraction, Live Stacking, Image Stacking, guide frame, mount pointing fit, solar eclipse map, SPICE kernel integration, and built-in plate solving workers, bundled as extra entry points so
// the executable embeds them transpiled with their imports. Inside the executable a worker is only found by its
// path relative to the embedded root, never through `new URL(..., import.meta.url)`, which points at the
// executable itself.
const IMAGE_WORKER = join(ROOT, 'api/src/images.worker.ts')
const STAR_WORKER = join(ROOT, 'api/src/stars.worker.ts')
const STAR_PROFILE_WORKER = join(ROOT, 'api/src/starprofile.worker.ts')
const STREAK_WORKER = join(ROOT, 'api/src/streaks.worker.ts')
const DARV_WORKER = join(ROOT, 'api/src/darv.worker.ts')
const FLATWIZARD_WORKER = join(ROOT, 'api/src/flatwizard.worker.ts')
const DARKLIBRARY_WORKER = join(ROOT, 'api/src/darklibrarywizard.worker.ts')
const SENSORCHARACTERIZATION_WORKER = join(ROOT, 'api/src/sensorcharacterization.worker.ts')
const CALIBRATION_WORKER = join(ROOT, 'api/src/calibrationlibrary.worker.ts')
const CALIBRATIONDARK_WORKER = join(ROOT, 'api/src/calibrationdark.worker.ts')
const IMAGESTACKING_WORKER = join(ROOT, 'api/src/imagestacking.worker.ts')
const LIVESTACKING_WORKER = join(ROOT, 'api/src/livestacking.worker.ts')
const FRAMEMETRICS_WORKER = join(ROOT, 'api/src/framemetrics.worker.ts')
const MOUNTPOINTING_WORKER = join(ROOT, 'api/src/mountpointing.worker.ts')
const GUIDING_WORKER = join(ROOT, 'api/src/guiding.worker.ts')
const SOLARECLIPSE_WORKER = join(ROOT, 'api/src/solareclipses.worker.ts')
const SPICEKERNELS_WORKER = join(ROOT, 'api/src/spicekernels.worker.ts')
const PLATESOLVING_WORKER = join(ROOT, 'api/src/platesolving.worker.ts')

// Path of a worker relative to the embedded root, as the executable finds it, as a define value.
function embeddedPath(path: string) {
	return JSON.stringify(`./${relative(ROOT, path).replaceAll('\\', '/')}`)
}

// Commit checked out in the Git work tree at dir, or undefined when it cannot be read (no Git, a source archive,
// an uninitialized submodule), so missing provenance never fails the build.
function gitHead(dir: string) {
	try {
		const result = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: dir, stdout: 'pipe', stderr: 'ignore' })
		const commit = result.stdout.toString().trim()
		return result.exitCode === 0 && commit ? commit : undefined
	} catch {
		return undefined
	}
}

// Define value of an optional string. An absent value is defined as undefined rather than left out, so the
// executable never reads a variable of the same name from its environment instead.
function defineString(value?: string) {
	return value === undefined ? 'undefined' : JSON.stringify(value)
}

await build({
	entrypoints: [
		join(import.meta.dir, 'src/main.ts'),
		IMAGE_WORKER,
		STAR_WORKER,
		STAR_PROFILE_WORKER,
		STREAK_WORKER,
		DARV_WORKER,
		FLATWIZARD_WORKER,
		DARKLIBRARY_WORKER,
		SENSORCHARACTERIZATION_WORKER,
		CALIBRATION_WORKER,
		CALIBRATIONDARK_WORKER,
		IMAGESTACKING_WORKER,
		LIVESTACKING_WORKER,
		FRAMEMETRICS_WORKER,
		GUIDING_WORKER,
		MOUNTPOINTING_WORKER,
		SOLARECLIPSE_WORKER,
		SPICEKERNELS_WORKER,
		PLATESOLVING_WORKER,
	],
	root: ROOT,
	// Code shared by the entry points goes into chunks embedded once. Without it every entry point carries its own
	// copy, and tree shaking keeps in each one whatever any entry point uses, so a worker that only reaches the Sun and
	// Earth of VSOP87E still embeds all the planets the server uses (about 20 MB of duplicated ephemeris tables).
	splitting: true,
	// Syntax minification together with the React Compiler needs Bun 1.4.5 or a canary since oven-sh/bun#47316: earlier
	// versions drop the constants it inlines into the template literals of components and hooks, so
	// `${MARGIN} ${width}` becomes `${width}` in the executable only.
	minify: true,
	sourcemap: false,
	target: 'bun',
	env: 'APP_*',
	define: {
		'process.env.NODE_ENV': '"production"',
		'process.env.NEBULOSA_IMAGE_WORKER': embeddedPath(IMAGE_WORKER),
		'process.env.NEBULOSA_STAR_WORKER': embeddedPath(STAR_WORKER),
		'process.env.NEBULOSA_STAR_PROFILE_WORKER': embeddedPath(STAR_PROFILE_WORKER),
		'process.env.NEBULOSA_STREAK_WORKER': embeddedPath(STREAK_WORKER),
		'process.env.NEBULOSA_DARV_WORKER': embeddedPath(DARV_WORKER),
		'process.env.NEBULOSA_SPICEKERNELS_WORKER': embeddedPath(SPICEKERNELS_WORKER),
		'process.env.NEBULOSA_FLATWIZARD_WORKER': embeddedPath(FLATWIZARD_WORKER),
		'process.env.NEBULOSA_DARKLIBRARY_WORKER': embeddedPath(DARKLIBRARY_WORKER),
		'process.env.NEBULOSA_SENSORCHARACTERIZATION_WORKER': embeddedPath(SENSORCHARACTERIZATION_WORKER),
		'process.env.NEBULOSA_CALIBRATION_WORKER': embeddedPath(CALIBRATION_WORKER),
		'process.env.NEBULOSA_CALIBRATIONDARK_WORKER': embeddedPath(CALIBRATIONDARK_WORKER),
		'process.env.NEBULOSA_IMAGESTACKING_WORKER': embeddedPath(IMAGESTACKING_WORKER),
		'process.env.NEBULOSA_LIVESTACKING_WORKER': embeddedPath(LIVESTACKING_WORKER),
		'process.env.NEBULOSA_FRAMEMETRICS_WORKER': embeddedPath(FRAMEMETRICS_WORKER),
		'process.env.NEBULOSA_GUIDING_WORKER': embeddedPath(GUIDING_WORKER),
		'process.env.NEBULOSA_MOUNTPOINTING_WORKER': embeddedPath(MOUNTPOINTING_WORKER),
		'process.env.NEBULOSA_SOLARECLIPSE_WORKER': embeddedPath(SOLARECLIPSE_WORKER),
		'process.env.NEBULOSA_PLATESOLVING_WORKER': embeddedPath(PLATESOLVING_WORKER),
		// Provenance shown by the About page, recorded once when compiling.
		'process.env.NEBULOSA_BUILD_COMMIT': defineString(gitHead(ROOT)),
		'process.env.NEBULOSA_CORE_COMMIT': defineString(gitHead(join(ROOT, 'core'))),
		'process.env.NEBULOSA_BUILT_AT': JSON.stringify(new Date().toISOString()),
	},
	plugins: [bunTailwindPlugin],
	reactCompiler: true,
	reactCompilerOutputMode: 'client',
	compile: {
		trim: true,
		outfile: join(ROOT, '.dist', process.platform === 'win32' ? 'nebulosa.exe' : 'nebulosa'),
		autoloadBunfig: false,
		autoloadDotenv: true,
		windows: {
			title: 'Nebulosa',
			description,
			publisher: author.name,
			icon: join(ROOT, 'web/assets/nebulosa.ico'), // Generated using GIMP (256x256, 32 bpp, 8-bit alpha, no palette, compressed PNG)
			copyright: `© ${new Date().getUTCFullYear()} ${author.name}`,
			hideConsole: false,
			version,
		},
	},
})
