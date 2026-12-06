import { appOptions } from './options'

// Entry point of the application: applies the command line to the environment the api reads when it loads, then starts
// the server (server.ts). --home becomes NEBULOSA_HOME, which DEFAULT_DATA_DIRECTORY of api reads once, so every path of
// the server derives from it, --name becomes APP_NAME, the name of the installable web app, and --cert and --key become
// APP_CERT and APP_KEY, which make the server serve HTTPS; one without the other stops before serving instead of falling
// back to plain HTTP. The server is imported dynamically: a
// static import of api would be evaluated before this module's body, and the executable bundles api into chunks that load
// before it.

// Options the command line and the environment name (appOptions).
const { host, port, name, home, cert, key } = appOptions(process.argv.slice(2), process.env, process.cwd())

if (Boolean(cert) !== Boolean(key)) {
	console.error('HTTPS needs both the certificate (--cert or APP_CERT) and its private key (--key or APP_KEY)')
	process.exit(1)
}

if (host) process.env.APP_HOST = host
if (port) process.env.APP_PORT = port.toFixed(0)
if (name) process.env.APP_NAME = name
if (home) process.env.NEBULOSA_HOME = home
if (cert) process.env.APP_CERT = cert
if (key) process.env.APP_KEY = key

await import('./server')
