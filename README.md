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
  Its text features (voice editing, cleanup) ask an "LLM" for the result; from 0.3.0 that is the
  shim (`LLM_BASE_URL=http://localhost:8081/llm/v1`), which edits by rule and passes on to the
  user's own model only what needs one. See [Voice editing](#voice-editing-030).
- **`startos/`** — the package definition: manifest (two images), two daemons with health checks,
  two interfaces (Web Recorder UI + Keyboard API), token generation on install, and actions
  (Get API Credentials, Select Speech Model, Set Spoken Language, Configure AI Editing and Cleanup).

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
- **Abandoned requests are dropped** by the engine instead of running to completion in front of
  the next one. In 0.2.0 that happened once the encoder had finished, which is most of the work;
  from 0.2.1 it happens at once (below).

Limits of these numbers: they are English read speech only; timings on the test machine vary by
15–30% between runs; nothing was measured on more than 4 cores or on aarch64 hardware; and the
streaming test used one recording.

### Holding that speed (0.2.1)

0.2.0 was fast on a server with nothing else to do and lost most of it as soon as another service
wanted the processor. 0.2.1 is about keeping the speed: same models, same accuracy, same test
machine, measured side by side with 0.2.0 on the same day.

Engine time for one 11 s clip while other processes on the machine are busy:

| Model           | Waiting threads              | Nothing else running | One busy process | Two busy processes |
| --------------- | ---------------------------- | -------------------- | ---------------- | ------------------ |
| Parakeet `q4_k` | spin (0.2.0)                 | 1.1 s                | 4.0 s            | 8.5 s              |
| Parakeet `q4_k` | spin briefly, sleep (0.2.1)  | 1.2 s                | 1.6 s            | 2.3 s              |
| Whisper `small` | spin (0.2.0)                 | 2.1 s                | 6 s              | 18–36 s            |
| Whisper `small` | spin briefly, sleep (0.2.1)  | 2.2 s                | 3.2 s            | 4.4 s              |

Six dictations (10 to 62 s) streamed to the keyboard gateway at speaking pace, average wait for
the text after stopping:

| Model           | Version | One busy process | Two busy processes |
| --------------- | ------- | ---------------- | ------------------ |
| Parakeet `q4_k` | 0.2.0   | 1.8 s            | 3.1 s              |
| Parakeet `q4_k` | 0.2.1   | 1.0 s            | 1.4 s              |
| Whisper `small` | 0.2.0   | 6.1 s            | 7.8 s              |
| Whisper `small` | 0.2.1   | 3.2 s            | 3.9 s              |

With nothing else running, the same six dictations repeated for 13 to 20 minutes averaged 0.6 s
with Parakeet (0.2.0: 1.1 s) and 2.4 s with Whisper `small` (0.2.0: 3.4 s), with no trend from the
first round to the last in either version.

The 73 clips again, on an idle machine (which took about a third longer that day than for the table
above):

| Version and model                      | Word error rate | Median wait per clip | All 481 s of audio |
| -------------------------------------- | --------------- | -------------------- | ------------------ |
| 0.2.0, Parakeet TDT v3 `q4_k`          | 3.5%            | 0.62–0.65 s          | 54–56 s            |
| 0.2.1, Parakeet TDT v3 `q4_k`          | 3.5%            | 0.65–0.70 s          | 59–61 s            |
| 0.2.0, Whisper `small`, auto language  | 6.5%            | 1.96 s               | 172 s              |
| 0.2.1, Whisper `small`, auto language  | 6.5%            | 1.36 s               | 136 s              |
| 0.2.0, Whisper `small`, language set   | 6.5%            | 1.29 s               | 130 s              |
| 0.2.1, Whisper `small`, language set   | 6.5%            | 1.40 s               | 140 s              |

Every transcript in the 0.2.1 rows has the same word errors as its 0.2.0 row.

What changed:

- **Engine threads no longer spin while they wait for each other** for more than an instant
  (`GOMP_SPINCOUNT=1000`). Spinning is the fastest choice when the engine has every core to itself
  and the worst when it does not: each step of the network then waits for a thread that is not
  running while the others burn the processor time it needs. This is the first table, and its
  price is the last one: 5 to 10% more time per clip on an idle machine.
- **A request nobody is waiting for stops at once.** When you stop dictating, the gateway cancels
  the live-text request in flight, but stock whisper.cpp only notices at the end of the encoder,
  and the final text waited behind it. A [source patch](./server/patches/0001-abort-mid-encode.patch)
  lets the engine check between operations.
- **Dictations go ahead of live text.** The shim queues requests itself: text you are waiting for
  is never behind a preview, and a preview already running is dropped for it.
- **Shorter stretches with Parakeet.** While you speak, the gateway transcribes each stretch of
  speech that ends in a pause. For Parakeet the minimum stretch is now 4 s instead of 8 s, which
  left 30% less to do after stopping and the same word errors on a 1665-word test (48 to 50
  against 49). Whisper `small` made more errors with shorter stretches (99 to 104 against 85) and keeps
  8 s.
- **Whisper's automatic language detection no longer encodes the audio twice**
  ([source patch](./server/patches/0002-whisper-detect-language-once.patch)). Auto-detect now
  costs the same as a fixed language.
- **Whisper's live text no longer stalls.** A live-text request is a few seconds of speech cut
  off mid-sentence, and on some cuts Whisper retried its decoding up to five times: 4 to 10 s for
  a request that normally takes 1 s, and no live text until it returned. Previews now get a single
  pass. The first live text on one 62 s test recording went from 9 s to 2 s, and its longest
  pause between updates from as much as 10 s to between 4 and 6 s. The final text still gets
  every pass and has the same word errors.
- **Memory and threads stay level.** Over a 20-minute session the 0.2.0 Parakeet engine grew from
  27 to 33 threads and from 734 MB to 928 MB. It now holds 9 threads and about 550 MB.
- **The service says how fast it is.** The Speech-to-Text Engine health check shows the recent
  transcription speed and reports when other work is taking processor time from the engine, with
  the share of the time its threads waited for a core. The log has one line per dictation.

Tried and left out, because the brief was speed without losing accuracy: an AVX-512 build of
Parakeet (14 to 22% faster, but 2 to 5 more word errors on each of three test sets), shorter
stretches for Whisper, a shorter pause to end a stretch (7 more word errors in 1665), and an engine
built without OpenMP (slower than either setting above when the machine is shared).

Not fixed: with the language on auto-detect, a recording that holds only noise can keep a Whisper
model busy for half a minute. Setting the language avoids it; Parakeet is not affected.

Limits of these numbers: one 4-core virtual machine, English read speech, competing processes that
do nothing but compute. A real server's other services also use memory bandwidth and disk, and a
processor that is throttling for heat is slower whatever the software does. Nothing here was
measured on aarch64 hardware or on a real StartOS server.

## Voice editing (0.3.0)

The Diction keyboard has an edit button: put the cursor in a text (or select part of it), tap, and
say what should change. Before 0.3.0 that button did nothing on this package. Reproduced with the
pinned gateway, the shim and a real engine:

| Gateway's LLM setting (0.2.1)                 | What the app got for a spoken edit                                         |
| --------------------------------------------- | -------------------------------------------------------------------------- |
| none (the default)                            | capability `llm: false`; the spoken instruction came back as plain dictation |
| a model server that wants an API key (Open WebUI) or is unreachable | `{"text":"","mode":"edit","status":"failed"}`; the package had no API-key field |
| a model that answers                          | the edit, after the model retyped the whole text                           |

In the gateway an edit is purely a job for a language model: it sends the text and the spoken
instruction to `LLM_BASE_URL` and returns what comes back. 0.3.0 makes the shim that "LLM". The
gateway is unchanged and always has an answer to give:

1. **Rules first** ([server/shim/editor.js](./server/shim/editor.js)). Most spoken corrections name
   their change: replace, delete, capitalise, insert, punctuate, "I meant sale", or the sentence
   simply said again. Those are carried out by string matching (exact words, then sound-alike words,
   then approximate alignment of re-spoken words to the text) in about 2 ms, with no model.
2. **The user's model for the rest**, if one is configured: instructions that need judgement
   ("make it more formal"). A short text is rewritten; for a long text the model is asked for the
   change alone (`FIND:`/`REPLACE:` lines), so a page of text is not retyped at 8 words a second.
   Its answer is checked before it is applied.
3. **Otherwise nothing changes.** An instruction that is understood by neither is refused; the text
   stays as it was. The rules never type an instruction into the text as if it were dictation.

Measured on 4 cores. Instructions were written by people who had not seen the rules, in four sets
of 60 (45 that name their change, 15 that need judgement); each set was scored once on first
contact and then used to improve the rules, so only the first-contact column says how the rules do
on phrasing nobody tuned for.

| Rules alone, 45 instructions that name their change | First contact: right / wrong / refused | Now: right / wrong / refused |
| ---------------------------------------------------- | -------------------------------------- | ---------------------------- |
| Set 1                                                | 32 / 3 / 10                            | 45 / 0 / 0                   |
| Set 2                                                | 17 / 5 / 23                            | 45 / 0 / 0                   |
| Set 3                                                | 23 / 6 / 16                            | 42 / 0 / 3                   |
| Set 4 (against the finished rules)                   | 27 / 4 / 14                            | 39 / 0 / 6                   |

So expect a little over half of freely phrased corrections to be done by rule, and on first
contact with new phrasing roughly one in ten to come out wrong; every wrong answer found was
traced to a cause and fixed, but new phrasings will find new ones. Of the 60 judgement
instructions, the rules on first contact wrongly answered 5; now 1 (a sentence that reads as
re-dictation).

With a small model attached (Llama 3.2 3B, Q4_K_M, llama.cpp, same 4 cores), edits right and
finished inside the gateway's 20 s limit:

| 60 instructions per set (53 in the development set) | Gateway's prompt straight to the model (0.2.1 with a working model) | 0.3.0 |
| ---------------------------------------------------- | ------------------------------------------------------------------- | ----- |
| Development set                                      | 33, median 5.6 s                                                    | 52, median 2 ms |
| Set 1                                                | 41, median 2.9 s                                                    | 58, median 2 ms |
| Set 2                                                | 39, median 2.4 s                                                    | 57, median 3 ms |
| Set 3                                                | 42, median 2.9 s                                                    | 55, median 3 ms |
| Set 4                                                | 35, median 2.7 s                                                    | 54, median 5 ms |
| All 293                                              | 190                                                                 | 276 |

The gain is in the instructions that name their change (done by rule, at once and exactly) and in
long texts (the model alone overran 20 s on them). On the 70 judgement instructions the two are
level, 57 right each, at a median of 2.7 to 4.6 s per set: there the model is the limit, and a
larger model will do better than this one. Retyping a page still overruns: splitting 880 characters
into paragraphs took this model 30 s, so that edit fails on either path. The 0.3.0 figures are from
after the rules had been improved on these sets; on set 4's first run with the model 0.3.0 scored
51, because its check on a model's answer refused two good shortenings ("boil it down"), which is
fixed, and two edits timed out while another job was using the processor.

**Cleanup is checked too.** Routing the gateway's model requests through the shim showed what a
small model does with the gateway's own cleanup prompt, which carries an example sentence inside
its text. Of 24 dictations cleaned by Llama 3.2 3B, 13 came back as that example ("Can you write me
a quick email to Tom?") instead of what was said, 7 came back changed into something else, and 4
came back tidied. The shim now asks for a cleanup in a form a small model follows and checks the
answer against the dictation: 22 of the same 24 came back tidied (one with a wrong word, "my cat"
as "your cat"), and the other 2 were returned exactly as dictated because the model's answer did
not keep the words. An answer that is not the dictation tidied is never passed on.

Limits: the rules read English instructions only (saying a sentence again works in any language;
other instructions in other languages go to the model). An edit cannot leave a selection empty,
because the gateway treats an empty answer as a failure. Everything above was measured against the
gateway's protocol with synthesised and scripted input, on one virtual machine, with one model; it
was not tested with the Diction app itself or on a StartOS server. In the app, **Writing Tools**
has to be switched on for the edit button to send anything.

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
  `403 text_routes_closed` unless `TEXT_ROUTES_OPEN` is set. [main.ts](./startos/main.ts) sets it
  whenever the gateway has an "LLM" to ask, which from 0.3.0 is always unless voice editing is switched
  off with no model configured. The routes are as exposed as the rest of the gateway: LAN, Tailscale
  and Tor only. Transcription (`/v1/audio/*`) is unaffected by that guard.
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
