import { resolve } from 'path'
import { parseArgs, type ParseArgsOptionsConfig } from 'util'

// Options of the application, from the command line and the environment, parsed in one place: --host and --port (also
// --host=<value>) win over APP_HOST and APP_PORT, which win over localhost and 7000, and --home,
// resolved against the working directory, names the data directory over NEBULOSA_HOME (which api reads itself, once,
// when it loads, so the entry point main.ts applies --home to the environment before importing the server). --cert and
// --key win over APP_CERT and APP_KEY and name the PEM files of the TLS certificate and its private key, resolved against
// the working directory; the server serves HTTPS only when both are named. --name wins over APP_NAME, which wins over
// Nebulosa, and names the web app the browser installs from this server.
// A port that is not a positive number falls back to the next source, and an empty value names nothing.
// Other arguments are ignored, so a runner that adds its own never stops the server.

// Host listened on when nothing names one.
export const DEFAULT_HOST = 'localhost'

// TCP port listened on when nothing names one.
export const DEFAULT_PORT = 7000

// Name of the installable web app when nothing names one.
export const DEFAULT_APP_NAME = 'Nebulosa'

// Options the application runs with.
export interface AppOptions {
	// Host name or IP address the server listens on.
	readonly host: string
	// TCP port the server listens on, from 1.
	readonly port: number
	// Name of the web app the browser installs from this server, shown on its window and launcher; never empty.
	readonly name: string
	// Absolute data directory --home names; absent when the command line names none.
	readonly home?: string
	// Absolute path of the PEM file of the TLS certificate, followed by its intermediate certificates; absent when nothing names one.
	readonly cert?: string
	// Absolute path of the PEM file of the private key of the TLS certificate; absent when nothing names one.
	readonly key?: string
}

function parseText(value: unknown) {
	return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function parsePort(value: unknown) {
	const number = Number(parseText(value))
	return Number.isInteger(number) && number > 0 ? number : undefined
}

// Options parseArgs reads from the command line, each taking a value (--name value or --name=value).
const OPTIONS = {
	host: { type: 'string' },
	port: { type: 'string' },
	name: { type: 'string' },
	home: { type: 'string' },
	cert: { type: 'string' },
	key: { type: 'string' },
} as const satisfies ParseArgsOptionsConfig

// Returns the options named by args (the command line after the executable and script) and env, a relative --home,
// --cert, or --key being resolved against the working directory cwd.
export function appOptions(args: readonly string[], env: Readonly<Record<string, string | undefined>>, cwd: string): AppOptions {
	const { values } = parseArgs({
		args: [...args],
		options: OPTIONS,
		strict: false,
		allowPositionals: true,
	})
	const host = parseText(values.host) ?? parseText(env.APP_HOST) ?? parseText(env.HOST) ?? DEFAULT_HOST
	const port = parsePort(values.port) ?? parsePort(env.APP_PORT) ?? parsePort(env.PORT) ?? DEFAULT_PORT
	const name = parseText(values.name) ?? parseText(env.APP_NAME) ?? DEFAULT_APP_NAME
	const home = parseText(values.home)
	const cert = parseText(values.cert) ?? parseText(env.APP_CERT) ?? parseText(env.CERT)
	const key = parseText(values.key) ?? parseText(env.APP_KEY) ?? parseText(env.KEY)
	return { host, port, name, home: home && resolve(cwd, home), cert: cert && resolve(cwd, cert), key: key && resolve(cwd, key) }
}
