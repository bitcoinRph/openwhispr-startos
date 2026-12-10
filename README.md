# openwhispr-startos

[StartOS](https://start9.com/) package for a fully local, self-hosted speech-to-text service —
whisper.cpp with an iPhone keyboard integration (via the [Diction](https://github.com/omachala/diction)
gateway), a mobile web recorder (PWA), and an OpenAI-compatible transcription API.

Inspired by (and API-compatible with) the [OpenWhispr](https://github.com/OpenWhispr/openwhispr)
desktop dictation app, whose local engine is the same whisper.cpp `whisper-server`.

## Architecture

One StartOS service, two images, two daemons sharing the service's network namespace:

```
iPhone Diction keyboard ──WS/REST──> [diction-gateway :8080] ──http localhost──┐
iPhone Safari PWA / iOS Shortcut ──REST──> [whisper shim + server :8081] <─────┘
OpenWhispr desktop / Open WebUI ──REST──> :8081
                     whisper.cpp whisper-server (loopback :8178, child of shim)
```

- **`server/`** — the speech-to-text engine image (Docker build context):
  whisper.cpp `whisper-server` (built from source, pinned tag) plus a zero-dependency Node shim
  providing bearer-token auth, `POST /v1/audio/transcriptions` (OpenAI-compatible),
  `POST /inference` (native whisper.cpp passthrough), `GET /health`, GGML model auto-download,
  and the mobile PWA recorder. See [server/README.md](./server/README.md).
- **`gateway`** — pinned [`ghcr.io/omachala/diction-gateway`](https://github.com/omachala/diction)
  image (MIT). Speaks the Diction iOS keyboard's WebSocket streaming protocol and forwards audio to
  the local engine (`CUSTOM_BACKEND_URL=http://localhost:8081`, auth header held server-side).
  Optional LLM cleanup can point at a local Ollama (`LLM_BASE_URL`/`LLM_MODEL`).
- **`startos/`** — the package definition: manifest (two images), two daemons with health checks,
  two interfaces (Web Recorder UI + Keyboard API), token generation on install, and actions
  (Get API Credentials, Select Whisper Model, Configure AI Cleanup).

All transcription runs locally with open Whisper GGML models (downloaded once from HuggingFace into
the service volume). Audio never leaves the server.

## Privacy / exposure notes

- The engine API (`:8081`) requires `Authorization: Bearer <token>` for all transcription endpoints.
- The Diction gateway (`:8080`) is unauthenticated in self-hosted mode (upstream's cloud auth is
  subscription-JWS based, not API-key based) — expose it on LAN/Tailscale/Tor only.

## Building

Requirements: Docker, [start-cli](https://github.com/Start9Labs/start-technologies), npm, make, and a StartOS packaging workspace
(see the [StartOS packaging environment setup](https://docs.start9.com/packaging/0.4.0.x/environment-setup.html)).

```bash
npm ci
npm run check     # TypeScript check
make x86          # build openwhispr_x86_64.s9pk
make arm          # build openwhispr_aarch64.s9pk
make install      # install the most recent .s9pk, or sideload it via the StartOS UI
```

Build-only targets force `start-cli s9pk pack` to `-H http://localhost` so CI does not depend on the scaffolded workspace host `https://dev-vm.local`; install and publish targets still use the configured StartOS host/registry.

Notes:

- The Diction gateway is built from the pinned source submodule (currently
  [v16.1](https://github.com/omachala/diction/releases/tag/v16.1)) instead of the amd64-only upstream
  container image, so the StartOS package can publish both x86_64 and aarch64 artifacts.
- The gateway fails the `/v1/text/*` routes closed: with `AUTH_ENABLED` unset it answers
  `403 text_routes_closed` unless `TEXT_ROUTES_OPEN` is set. [main.ts](./startos/main.ts) sets it only
  alongside a configured AI-cleanup LLM, because the gateway registers those routes solely when one is
  set. Transcription (`/v1/audio/*`) is unaffected by that guard.
- Gateway pairing (QR + key rotation) defaults to `optional`, so keyless requests from the Diction app
  are still accepted. The gateway runs as root and writes its key to `/data/gateway-keys.json`; the
  gateway subcontainer mounts no volume, so that key lives on the container's ephemeral filesystem and
  is regenerated on every restart. Do not switch to `DICTION_GATEWAY_AUTH=required` without first
  mounting a volume for the key, or paired devices will be rejected after each restart.
- Since v16 the gateway checks the `Origin` of WebSocket upgrades on `/v1/audio/stream`. Requests with
  no `Origin` (the Diction apps) or a same-host `Origin` are accepted; any other browser origin gets 403
  unless listed in `DICTION_WS_ALLOWED_ORIGINS`. This package's web recorder talks to the shim over HTTP,
  not to the gateway WebSocket, so it is unaffected.
- The whisper.cpp version is pinned via `ARG WHISPER_CPP_TAG` in [server/Dockerfile](./server/Dockerfile).
- OpenWhispr upstream compatibility was reviewed against
  [v1.12.5](https://github.com/OpenWhispr/openwhispr/releases/tag/v1.12.5). The StartOS package remains
  a headless local STT/API service, so the workspace/billing, note editor, meeting, team, assistant and
  provider changes from the v1.10.3–v1.12.5 line are desktop-client concerns and do not require StartOS
  runtime wiring changes here. OpenWhispr's self-hosted transcription mode still sends
  `Authorization: Bearer <API key>` with multipart `file`/`model`/`language` (plus
  `response_format=verbose_json` when it wants segments) to `<base URL>/audio/transcriptions`, which this
  package serves for both a `…/v1` and a bare base URL. Its connection test probes `<base>/models` and,
  on 404, posts to the transcription address without audio and expects 400, which the shim returns, so
  the desktop app's "Test connection" passes. Custom headers for self-hosted servers (1.12.1) can carry
  the same `Authorization` header if preferred.
- First service start downloads the selected Whisper model (75 MB – 1.6 GB) into the `main` volume.

## Usage

See [instructions.md](./instructions.md) (also shown in the StartOS UI): Diction keyboard setup,
PWA install, an iOS Shortcut recipe, remote access options (LAN / Tailscale / Tor), OpenWhispr
desktop and Open WebUI integration, and optional Ollama-powered cleanup.

## License

[MIT](./LICENSE)
