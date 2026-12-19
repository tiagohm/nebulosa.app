import {
	type AboutInfo,
	type ConnectRequest,
	closeDatabase,
	closeSockets,
	createAboutRoutes,
	identifyCelestrakClient,
	identifyJplClient,
	reopenConnections,
	startObservatoryCameras,
	startSatelliteDownloads,
	startSpiceKernels,
	routes,
	startDatabase,
	startEarthOrientation,
	startSafety,
	startStores,
	stopObservatoryCameras,
	stopOperations,
	stopServer,
	unhandledErrorResponse,
	websocket,
	installInterpolatedNutation,
} from 'api'
import nebulosaIcon192Path from 'web/assets/nebulosa.192.png' with { type: 'file' }
import nebulosaIcon512Path from 'web/assets/nebulosa.512.png' with { type: 'file' }
import index from 'web/index.html'
import { errorMessage } from '../../core/src/core/util'
import { version, description } from '../package.json'
import { DEFAULT_APP_NAME } from './options'

// Server of the application, started by main.ts once the command line reached the environment: serves the API routes,
// the /api/ws WebSocket, the web UI, its web app manifest under the name APP_NAME gives, and the icons the manifest names
// at fixed paths, from a single Bun server, over HTTPS and WSS when APP_CERT and APP_KEY name a certificate. Every path the API does not handle falls back to the
// UI's HTML entry point. A server whose operational
// database cannot be opened, or that cannot listen, stops before serving. A stop signal ends the process once the running device
// operations and the media gateway of the observatory cameras were stopped and the database was closed, which writes its WAL back into the file. Under bun --hot, a change of
// the server code evaluates this module again; the previous run is stopped first and its connections are opened again.

// Whether the server runs in development mode (HMR and the browser console); false when NODE_ENV is production.
const development = process.env.NODE_ENV !== 'production'

// Identity of this distribution for the About page: the package version, the commits and compile time that
// build.ts inlines into the executable (absent when running from source), and the runtime of this process.
const ABOUT: AboutInfo = {
	version,
	description,
	commit: process.env.NEBULOSA_BUILD_COMMIT || undefined,
	coreCommit: process.env.NEBULOSA_CORE_COMMIT || undefined,
	builtAt: process.env.NEBULOSA_BUILT_AT || undefined,
	runtime: `Bun ${Bun.version_with_sha}`,
	platform: `${process.platform}/${process.arch}`,
}

// Signals that stop the server: Ctrl+C, a service manager, and a closed terminal or console window.
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

// What a run of this module leaves for the next one under bun --hot, which keeps globalThis across evaluations.
interface HotReloadState {
	// Stops the run in place and resolves the connections it had open.
	stop?: () => Promise<readonly ConnectRequest[]>
	// Closes the event sockets the run opened.
	closeSockets?: () => void
}

// Key of the hot reload state on globalThis, shared by every evaluation of this module.
const HOT_RELOAD = Symbol.for('nebulosa.hotReload')

// State of the hot reload: empty in the first run, and in production, which never evaluates this module twice.
const hotReload = ((globalThis as { [HOT_RELOAD]?: HotReloadState })[HOT_RELOAD] ??= {})

// The previous run still holds its connections, operations, listeners, and database, so it stops before this one opens them.
const reopened = (await hotReload.stop?.()) ?? []

// A server that cannot keep its records never starts, and says why.
try {
	startDatabase()
} catch (error) {
	console.error(errorMessage(error))
	process.exit(1)
}

identifyJplClient(version)
identifyCelestrakClient(version)

// The first request already reads the same Earth orientation data as every later one.
await startEarthOrientation()

// Every instant of the server thread interpolates the IAU 2006/2000A nutation instead of evaluating its whole series.
installInterpolatedNutation()

// What a crash left of the products of the Calibration Library and Image Stacking is finished without anyone opening them.
startStores()

// The observatories Safety had armed are restored, each waiting for its devices to come back.
startSafety()

// The SPK files of the SPICE Kernel Library are checked and opened in the background; the Sky uses its other sources meanwhile.
startSpiceKernels()

// The CelesTrak groups chosen for automatic downloads are read again when allowed, then every 6 hours.
startSatelliteDownloads()

// The media gateway of the observatory cameras is started when any is enabled; no camera stream is read until watched.
startObservatoryCameras()

// Largest request body the server reads, in bytes: no practical limit, so an SPK upload of several GiB reaches the
// SPICE Kernel Library instead of Bun's default 128 MiB cut-off. Bun streams the body, which the library writes to disk
// one chunk at a time.
const MAX_REQUEST_BODY_BYTES = Number.MAX_SAFE_INTEGER

// TLS certificate and private key, PEM files main.ts resolved from --cert and --key, so the server speaks HTTPS and WSS;
// absent when none were named, and the server speaks plain HTTP and WS.
const TLS = process.env.APP_CERT && process.env.APP_KEY ? { cert: Bun.file(process.env.APP_CERT), key: Bun.file(process.env.APP_KEY) } : undefined

// Name of the web app the browser installs from this server, which main.ts resolved from --name or APP_NAME.
const APP_NAME = process.env.APP_NAME || DEFAULT_APP_NAME

// Web app manifest the UI links, so the browser offers to install it as an app. Its id, the identity of an installed
// app, is the name without diacritics, in lowercase, with every run of other characters than letters, digits, and
// underscores replaced by a hyphen, so servers under different names install as different apps; the icons are the PNG
// files served beside it at fixed paths, the 192 and 512 pixel sizes browsers ask for.
const MANIFEST = {
	short_name: APP_NAME,
	name: APP_NAME,
	description,
	display: 'standalone',
	id: `/${APP_NAME.normalize('NFD').replaceAll(/\p{M}/gu, '').trim().replaceAll(/\W+/g, '-').toLowerCase()}`,
	start_url: '/images',
	scope: '/',
	theme_color: '#141413',
	background_color: '#141413',
	lang: 'en',
	icons: [
		{
			src: '/assets/nebulosa.192.png',
			sizes: '192x192',
			type: 'image/png',
		},
		{
			src: '/assets/nebulosa.512.png',
			sizes: '512x512',
			type: 'image/png',
		},
	],
} as const

// Starts the HTTP (or HTTPS) server listening on that address, or stops what already started and ends the process with
// the reason it could not listen, such as a port in use or a certificate that cannot be read.
async function serve() {
	try {
		return Bun.serve({
			hostname: process.env.APP_HOST,
			port: process.env.APP_PORT,
			tls: TLS,
			// Over TLS, browsers that offer h2 get HTTP/2, so the many requests of the UI share one connection instead
			// of queuing behind the six a browser opens per host; the event WebSocket still upgrades an HTTP/1.1
			// connection, which browsers open for it because the server does not offer WebSockets over HTTP/2. Bun ignores
			// HTTP/2, with a warning, while the development server serves the HTML imports with HMR.
			http2: TLS !== undefined && !development,
			maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
			development: development && { hmr: true, console: true },
			routes: {
				...routes,
				...createAboutRoutes(ABOUT),
				'/assets/nebulosa.192.png': Bun.file(nebulosaIcon192Path),
				'/assets/nebulosa.512.png': Bun.file(nebulosaIcon512Path),
				'/manifest.json': Response.json(MANIFEST),
				'/*': index,
			},
			error: unhandledErrorResponse,
			websocket,
		})
	} catch (error) {
		console.error(errorMessage(error))
		return await stop(1)
	}
}

// Server listening on that address.
const server = await serve()

// Stops the device work still running, so no device is left moving, and the media gateway of the observatory cameras,
// then closes the database and ends the process with the exit code, 0 when the server stopped as asked.
async function stop(code: number = 0): Promise<never> {
	await Promise.all([stopOperations(), stopObservatoryCameras()])
	closeDatabase()
	process.exit(code)
}

// Each signal is handled once, replacing the handler of the previous hot reload; a second one while the operations stop
// ends the process at once, as the default handler does.
for (const signal of STOP_SIGNALS) {
	process.removeAllListeners(signal)
	process.once(signal, () => void stop())
}

// The tabs on a socket of the previous run would receive no event of this one, so they are sent to it now that it serves;
// closed earlier, a tab could reconnect to the previous run before this one took over.
hotReload.closeSockets?.()
hotReload.stop = stopServer
hotReload.closeSockets = closeSockets

// The connections the previous run had open are opened again, so a change of the server code, a restart, or a crash keeps
// the equipment connected.
void reopenConnections(reopened)

console.info(`Nebulosa is running at ${server.url}`)
