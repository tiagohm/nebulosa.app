# Nebulosa

[![Active Development](https://img.shields.io/badge/Maintenance%20Level-Actively%20Developed-brightgreen.svg)](https://gist.github.com/cheerfulstoic/d107229326a01ff0f333a1d3476e068d)
[![Test](https://github.com/tiagohm/nebulosa.app/actions/workflows/test.yml/badge.svg)](https://github.com/tiagohm/nebulosa.app/actions/workflows/test.yml)

Nebulosa is an integrated astronomical imaging application built with Bun, React, and the [`nebulosa`](https://github.com/tiagohm/nebulosa.ts) TypeScript astronomy toolkit. It combines a local web UI, Bun API server, device-control handlers, and image-processing workflows for capture, planning, solving, and analysis.

## Development

```sh
git clone --recurse-submodules https://github.com/tiagohm/nebulosa.app
bun i
bun run make
```

| Command                               | Description                                        |
| ------------------------------------- | -------------------------------------------------- |
| `bun dev`                             | Starts the server with hot reload and frontend HMR |
| `bun start`                           | Starts the server in production mode               |
| `bun compile`                         | Builds the standalone executable into `.dist/`     |
| `bun lint`                            | Type-checks and Lints the project                  |
| `bun fmt`                             | Formats the project                                |
| `bun test --parallel --timeout 30000` | Runs the tests                                     |

Workspaces:

- `core`: [`nebulosa`](https://github.com/tiagohm/nebulosa.ts) astronomy toolkit (git submodule)
- `api`: Bun backend
- `web`: React frontend
- `app`: Bundles `api` and `web` into a single server and executable

See [ARCHITECTURE.md](docs/ARCHITECTURE.md) for the core of the architecture and the index of its documents under `docs/architecture/`: what each feature is, why it exists, and how it relates to the rest of the system.

## Production

After the setup above, build the standalone executable. It bundles the server, the web UI, the workers, and the catalogs into a single file for the platform it is built on: `.dist/nebulosa.exe` on Windows and `.dist/nebulosa` elsewhere.

```sh
bun compile
```

Run it and open the address it prints (`http://localhost:7000` by default):

```sh
./nebulosa
./nebulosa --host 0.0.0.0 --port 8080
./nebulosa --home /data/nebulosa
```

To run from source instead, without compiling, use `bun start`, which takes the same options (`bun start --port 8080`).

| Option / variable                  | Default      | Description                                                                                                                                                                                 |
| ---------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--host` / `APP_HOST` / `HOST`     | `localhost`  | Host or IP address the server listens on; `0.0.0.0` accepts every network interface                                                                                                         |
| `--port` / `APP_PORT` / `PORT`     | `7000`       | TCP port the server listens on                                                                                                                                                              |
| `--home` / `NEBULOSA_HOME`         | `~/Nebulosa` | Data directory, relative to the working directory when not absolute: the database (`nebulosa.sqlite`), captures, calibration frames and masters, and stacking projects                      |
| `--name` / `APP_NAME`              | `Nebulosa`   | Name of the web app the browser installs from this server; servers under different names install as different apps                                                                          |
| `--cert` / `APP_CERT` / `CERT`     | (none)       | PEM file of the TLS certificate (followed by its intermediate certificates, if any); with `--key`, the server serves HTTPS, see [HTTPS](#https)                                             |
| `--key` / `APP_KEY` / `KEY`        | (none)       | PEM file of the private key of the TLS certificate                                                                                                                                          |
| `NEBULOSA_CAMERA_SECRET_KEY`       | (none)       | Base64 of 32 random bytes that encrypts the addresses of the observatory cameras; without it, the key is kept by the operating system's credential storage                                  |
| `NEBULOSA_NOTIFICATION_SECRET_KEY` | (none)       | Base64 of 32 random bytes that encrypts the webhook URL notifications are forwarded to (Settings → Notifications); without it, the key is kept by the operating system's credential storage |

The command-line options win over the environment variables. The executable also reads a `.env` file from the directory it is started in, and `APP_HOST` and `APP_PORT` present when it was compiled become its defaults.

- Only one server can use a data directory at a time; give a second server its own `--home`.
- Stop it with Ctrl+C (or `SIGTERM` from a service manager): the device operations still running are stopped and the database is closed before it exits.
- There is no authentication: any client that can reach the server can command the devices and browse the server's files. Keep it on `localhost`, or on a network you trust.
- Observatory Cameras (Tools) relays IP security cameras through [MediaMTX](https://github.com/bluenviron/mediamtx) 1.21 or later, which you install and set in Settings → External Tools. The browser receives the video directly from the server over UDP port 8189, so allow it in the server's firewall. The camera addresses are encrypted in the database with a key kept outside it: a copy of the database without `NEBULOSA_CAMERA_SECRET_KEY` (or the operating system's credential storage) cannot give them back.

### HTTPS

Browsers only offer some features to pages from a secure context, such as the Screen Wake Lock that keeps a phone's screen on during a session. Give the server a certificate and its private key and it serves the UI, the API, and the event WebSocket (WSS) over TLS on the same port, over HTTP/2 to browsers that offer it except under `bun dev`; nothing else changes:

```sh
./nebulosa --host 0.0.0.0 --cert nebulosa.pem --key nebulosa-key.pem
```

`bun start` and `bun dev` take the same options. Both files must be named, or the server does not start; a relative path is resolved against the working directory. The server listens for HTTPS only, so open `https://<address>:7000`.

A self-signed certificate is refused by browsers. Instead, create a local certificate authority (CA) once, make every device that opens Nebulosa trust it, and sign the server's certificate with it. [mkcert](https://github.com/FiloSottile/mkcert) does both steps:

1. Install mkcert on the computer that runs the server (`winget install FiloSottile.mkcert`, `choco install mkcert`, or `scoop install mkcert` on Windows; `brew install mkcert` on macOS; the distribution's `mkcert` package, or the release binary, on Linux, with `libnss3-tools` for Firefox).
2. Create the local CA and trust it on this computer (the system store, and Firefox and Java when present):

    ```sh
    mkcert -install
    ```

3. Issue the server's certificate for every name and address the browsers will type, such as `localhost`, the computer's name, and its fixed LAN address:

    ```sh
    mkcert -cert-file nebulosa.pem -key-file nebulosa-key.pem localhost 127.0.0.1 ::1 observatory.local 192.168.0.10
    ```

    A browser refuses a name or address the certificate does not list, so issue it again when the server gets a new address. A certificate from mkcert is valid for a little over 2 years; the CA, for 10.

4. Trust the CA on each other device that opens Nebulosa. `mkcert -CAROOT` prints the folder of the CA; copy only `rootCA.pem` to the device, never `rootCA-key.pem`:
    - **Android**: Settings → Security → More security settings → Encryption & credentials → Install a certificate → CA certificate, then pick `rootCA.pem` (the path varies by manufacturer; search the settings for "CA certificate"). Chrome trusts the CAs a user installs; Firefox for Android needs Settings → About Firefox, tap the logo five times, then Secret Settings → Use third party CA certificates.
    - **iOS and iPadOS**: open `rootCA.pem` from AirDrop, Mail, or Files, install the downloaded profile in Settings → General → VPN & Device Management, then turn it on in Settings → General → About → Certificate Trust Settings.
    - **Another computer**: install mkcert there and run `mkcert -install` with the `CAROOT` environment variable pointing to a folder holding the copy of `rootCA.pem`, or import `rootCA.pem` into the operating system's trust store as a trusted root CA.

Anyone who holds `rootCA-key.pem` can issue certificates that every device trusting the CA accepts for any site, so keep it on the server's computer only, and remove the CA from a device (or run `mkcert -uninstall`) when it no longer needs it. HTTPS encrypts the traffic but adds no authentication: the note above about trusted networks still applies.

Without mkcert, OpenSSL 3 creates the same files (`openssl` comes with Git for Windows, macOS, and Linux). First write `nebulosa.ext`, listing in `subjectAltName` every name and address the browsers will type:

```ini
subjectAltName = DNS:localhost, IP:127.0.0.1, IP:::1, DNS:observatory.local, IP:192.168.0.10
extendedKeyUsage = serverAuth
basicConstraints = CA:FALSE
```

Then create the CA (once) and issue the server's certificate (again whenever `nebulosa.ext` changes), and trust `rootCA.pem` as in step 4:

```sh
openssl req -x509 -new -newkey rsa:3072 -nodes -days 3650 -keyout rootCA-key.pem -out rootCA.pem -subj "/CN=Nebulosa local CA" -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign"
openssl req -new -newkey rsa:2048 -nodes -keyout nebulosa-key.pem -out nebulosa.csr -subj "/CN=Nebulosa"
openssl x509 -req -in nebulosa.csr -CA rootCA.pem -CAkey rootCA-key.pem -CAcreateserial -days 825 -extfile nebulosa.ext -out nebulosa.pem
```

The commands run as they are in PowerShell and POSIX shells; in Git Bash on Windows, run `export MSYS_NO_PATHCONV=1` first, so `-subj` is not taken for a path. Apple devices refuse server certificates valid for more than 825 days.
