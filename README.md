# openwhispr-startos

[StartOS](https://start9.com/) package for a fully local, self-hosted speech-to-text service —
whisper.cpp (NVIDIA Parakeet and OpenAI Whisper models) with an iPhone keyboard integration (via the [Diction](https://github.com/omachala/diction)
gateway), a mobile web recorder (PWA), and an OpenAI-compatible transcription API.

Inspired by (and API-compatible with) the [OpenWhispr](https://github.com/OpenWhispr/openwhispr)
desktop dictation app, which runs Whisper on the same whisper.cpp `whisper-server` and also offers
NVIDIA Parakeet among its local models.

## Architecture

One StartOS service, two images, two daemons sharing the service's network namespace:

```
iPhone Diction keyboard ──WS/REST──> [diction-gateway :8080] ──http localhost──┐
iPhone Safari PWA / iOS Shortcut ──REST──> [engine shim :8081] <───────────────┘
OpenWhispr desktop / Open WebUI ──REST──> :8081
             whisper-server or parakeet-server (loopback :8178, child of shim)
```

- **`server/`** — the speech-to-text engine image (Docker build context):
  whisper.cpp `whisper-server` and [`parakeet-server`](./server/parakeet-server/parakeet-server.cpp)
  (a small HTTP server over whisper.cpp's Parakeet runtime), both built from source at a pinned tag,
  plus a zero-dependency Node shim providing bearer-token auth, `POST /v1/audio/transcriptions`
  (OpenAI-compatible), `POST /inference` (whisper.cpp-style), `GET /health`, GGML model
  auto-download, and the mobile PWA recorder. The shim starts the engine that matches the selected
  model and does the per-request tuning described under [Performance](#performance). See
  [server/README.md](./server/README.md).
- **`gateway`** — pinned [`ghcr.io/omachala/diction-gateway`](https://github.com/omachala/diction)
  image (MIT). Speaks the Diction iOS keyboard's WebSocket streaming protocol and forwards audio to
  the local engine (`CUSTOM_BACKEND_URL=http://localhost:8081`, auth header held server-side).
  Optional LLM cleanup can point at a local Ollama (`LLM_BASE_URL`/`LLM_MODEL`).
- **`startos/`** — the package definition: manifest (two images), two daemons with health checks,
  two interfaces (Web Recorder UI + Keyboard API), token generation on install, and actions
  (Get API Credentials, Select Speech Model, Set Spoken Language, Configure AI Cleanup).

All transcription runs locally with open GGML models — NVIDIA Parakeet TDT v3 or OpenAI Whisper —
downloaded once from HuggingFace into the service volume. Audio never leaves the server.

## Performance

Measured on a 4-core 2.1 GHz Xeon virtual machine with no GPU, using the 73 clips of
`hf-internal-testing/librispeech_asr_dummy` (481 s of read English, 1150 words). Every clip went
through the shim's `POST /v1/audio/transcriptions`, one at a time, with the portable build this
package ships.

| Version and model                           | Word error rate | Median wait per clip | All 481 s of audio |
| ------------------------------------------- | --------------- | -------------------- | ------------------ |
| 0.1.10, Whisper `small`, auto language      | 6.3%            | 6.4 s                | 473 s              |
| 0.2.0, Whisper `small`, auto language       | 6.5–6.7%        | 1.6–2.0 s            | 145–162 s          |
| 0.2.0, Whisper `small`, language set        | 6.7%            | 0.9 s                | 92 s               |
| 0.2.0, Parakeet TDT v3 `q4_k` (new default) | 3.5%            | 0.46 s               | 41 s               |
| 0.2.0, Parakeet TDT v3 `q8_0`               | 3.7%            | 0.69 s               | 61 s               |

Against 0.1.10, the new default answers a typical clip about 14 times sooner with a little over half
the word errors. Whisper `small` is 3 to 7 times faster at a cost of two to four more word errors in
1150.

The larger Whisper models, on a 25-clip subset (166 s, 414 words): `medium` 5.3% at 0.6 times real
time with the full window and 5.6% at 1.4 times with the sized one; `large-v3-turbo-q5_0` 2.9% at
0.3 times real time. Parakeet `q4_k` scored 2.7% on the same 25 clips at 11.8 times real time.

A 62 s dictation streamed to the keyboard gateway at speaking pace, the way the Diction keyboard
sends it:

| Version and model              | Wait after you stop | Live text            |
| ------------------------------ | ------------------- | -------------------- |
| 0.1.10, Whisper `small`        | 16.8 s              | none                 |
| 0.2.0, Whisper `small`         | 4.5 s               | first words at 6.0 s |
| 0.2.0, Parakeet TDT v3 `q4_k`  | 0.36 s              | first words at 1.1 s |

What produces the gain:

- **Parakeet TDT v3**, a 0.6 B-parameter transducer model that whisper.cpp runs through the same
  GGML runtime, replaces Whisper `small` as the default. It covers 25 European languages; Whisper
  remains for the rest.
- **Whisper encodes only the audio it was given** instead of a padded 30 s window (`base`, `small`,
  `medium`).
- **One engine thread per physical core** (up to 8) instead of whisper-server's cap of 4, which
  the 4-core test machine could not show, and a warm-up request at start so the first dictation is
  not the slow one.
- **The gateway transcribes while you speak** (`DICTION_SEGMENTED_FINAL`) and sends live text
  (`DICTION_PREVIEW=chunked`), so the wait after a long dictation no longer grows with its length.
- **Abandoned requests are aborted** in the engine instead of running to completion in front of the
  next one.

Limits of these numbers: they are English read speech only; timings on the test machine vary by
15–30% between runs; nothing was measured on more than 4 cores or on aarch64 hardware; and the
streaming test used one recording.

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
npm test          # shim request handling, against a stand-in engine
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
- First service start downloads the selected speech model (75 MB – 1.6 GB) into the `main` volume.

## Usage

See [instructions.md](./instructions.md) (also shown in the StartOS UI): Diction keyboard setup,
PWA install, an iOS Shortcut recipe, remote access options (LAN / Tailscale / Tor), OpenWhispr
desktop and Open WebUI integration, and optional Ollama-powered cleanup.

## License

[MIT](./LICENSE)
