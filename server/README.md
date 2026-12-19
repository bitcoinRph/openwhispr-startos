# OpenWhispr STT Server

Headless, self-hosted speech-to-text server. Runs one of two local engines built from
[whisper.cpp](https://github.com/ggml-org/whisper.cpp) behind a small zero-dependency Node shim:

- `whisper-server` for Whisper GGML models (about 100 languages), and
- `parakeet-server` ([source](./parakeet-server/parakeet-server.cpp)) for NVIDIA Parakeet TDT models
  (25 European languages). whisper.cpp ships its Parakeet runtime as a one-shot CLI only, so this
  small server keeps the model loaded and answers the same `/inference` protocol as `whisper-server`.

The shim picks the engine from the model id (`parakeet-…` → `parakeet-server`) and adds:

- **Bearer-token auth** (timing-safe compare)
- **OpenAI-compatible API**: `POST /v1/audio/transcriptions` (also `POST /audio/transcriptions`) —
  multipart `file` (+ optional `language`, `prompt`, `temperature`, `response_format`), returns
  `{"text": "..."}`
- **whisper.cpp-style API**: `POST /inference` (for clients that speak whisper.cpp's native API,
  e.g. the OpenWhispr desktop app's LAN mode); every field the client sends reaches the engine
- **Health**: `GET /health` (unauthenticated) — `{status, model, engine, language, threads, ready,
  speed}`. `speed` is the engine's record over the last 30 requests: `realtimeFactor` (seconds of
  audio per second of computing), `waitingForCpu` (the share of the time the engine's threads were
  ready to run but had to wait for a processor core: 0 on an idle server, 0.24 measured with one
  other busy process on four cores), `averageQueueMs`, `queued` and `jobs`
- **Mobile PWA recorder** at `/` — record in Safari/Chrome, transcribe, copy
- **Automatic model download**: fetches the selected GGML model from HuggingFace into `MODELS_DIR`
  on first start

All transcription runs locally — audio never leaves the machine.

## What the shim does for speed and clean text

- **Audio context sized to the clip (Whisper `base`, `small`, `medium`).** Whisper pads every
  recording to 30 s and encodes all of it, so a 3 s dictation costs as much as a 30 s one. The shim
  measures each clip and sends `audio_ctx` (50 frames per second of audio, plus a 128-frame margin,
  never below 384) so the encoder only processes what is there. Clips near or over 30 s keep the
  full window, and so do `tiny` and `large-v3-turbo`, which lost accuracy with a shortened context
  in testing (`tiny` went from a 12% word error rate to 17%, and `large-v3-turbo` reached 17% too).
  Set `OW_AUDIO_CTX=full` to turn this off; a client that sends its own `audio_ctx` is left alone.
- **All physical cores.** `whisper-server` uses at most 4 threads by default. The shim starts the
  engine with one thread per physical core, up to 8 (`OW_THREADS` overrides).
- **Language.** With `OW_LANGUAGE=auto` Whisper runs a detection pass before transcribing. A fixed
  language skips it. A request's own `language` wins unless it is empty or `auto`.
- **Abandoned requests stop computing.** When a client disconnects mid-transcription the shim drops
  the engine request and the engine aborts, so a cancelled live-text request does not delay the
  next one. Stock whisper.cpp only notices the disconnect once the encoder has finished, which is
  most of the work; [patch 0001](./patches/0001-abort-mid-encode.patch) lets the compute backend
  check after every operation. On an 11 s dictation with live text, the text after the user stops
  went from 1.6 s to 0.9 s with nothing else changed. The engine logs `failed to encode` when it
  stops this way; next to `client disconnected` or a preview being dropped, that line is the abort
  working, not a fault.
- **One request at a time, dictations first.** The engine computes one request at a time, so the
  shim queues them itself. A dictation's text is never queued behind live-text previews (the
  gateway sends those to `POST /preview/v1/audio/transcriptions`, the same API under a path that
  marks them), a preview the engine is working on is dropped when a dictation arrives, a request
  whose client has gone is never started, and a request that arrives while the engine is
  restarting waits for it instead of failing.
- **A level footprint.** The engines' HTTP library starts at least eight connection threads, and
  each one that ever ran a transcription kept its own compute threads and memory arena. Over a
  20-minute session Parakeet grew from 27 to 33 threads and from 734 MB to 928 MB. Both engines
  are now built with two connection threads, and `parakeet-server` computes on one dedicated
  thread: 9 threads and 546 MB from the first round to the last.
- **Graceful on a busy server.** The engine's threads meet after every step of the network, and by
  default a thread that arrives early spins while it waits. With every core given to the engine,
  that collapses as soon as anything else on the machine wants a core: one other busy process made
  an 11 s clip take 4.0 s instead of 1.1 s with Parakeet and 6 s instead of 2.1 s with Whisper
  `small`, and two made it take 8.5 s and 18 to 36 s. The shim starts both engines with
  `GOMP_SPINCOUNT=1000` (spin briefly, then sleep): 1.2 s, 1.6 s and 2.3 s for Parakeet and 2.2 s,
  3.2 s and 4.4 s for Whisper in the same three cases. The price is up to a tenth more time on an
  idle machine. Never spinning (`0`) cost Whisper half again when idle, and 3000 or more gave the
  protection back. Set `GOMP_SPINCOUNT` or `OMP_WAIT_POLICY` yourself to override.
- **A direct measure of contention.** After each request the shim reads how long the engine's
  threads ran and how long they waited for a core (`/proc/<pid>/task/*/schedstat`). `/health`
  reports the share as `speed.waitingForCpu`, the log says so when it passes 10%, and each
  dictation gets one log line with its length, engine time and queue time.
- **Whisper detects the language without a second encoder pass.** With `auto`, stock whisper.cpp
  encodes the start of the audio to detect the language and then encodes the same window again to
  transcribe it; with a persistent server it also sizes the first pass by the previous request's
  audio context. [Patch 0002](./patches/0002-whisper-detect-language-once.patch) detects on the
  current request's window and keeps that pass. Auto now costs the same as a fixed language; it
  was 40–60% slower, and 2.7 times slower for a short clip that followed a long one.
- **Live text gets one decoding pass (Whisper).** A preview is a few seconds of speech cut off
  mid-sentence, and when Whisper distrusts its first answer it decodes again at up to five higher
  temperatures. Of 62 windows of 3 to 6 s cut from a dictation, four took 4 to 10 s that way
  instead of 1 s, and their text was no closer to what was said. The shim sends requests on
  `/preview/...` with `temperature_inc=0`: the slowest of the 62 took 1.5 s and 57 texts were
  unchanged. On a 62 s recording whose first live text used to take 9 s, it now takes 2 s.
  Requests on the other routes are untouched, so the text the user keeps gets every pass.
- **Warm start.** The engine transcribes a second of silence before `/health` reports ready, so
  the first real request does not pay for one-time allocations.
- **Clean transcripts (Whisper, OpenAI route).** Whisper answers a clip with no speech with a label
  such as `[BLANK_AUDIO]` or `[MUSIC]`, and `whisper-server` breaks its text into lines mid-sentence.
  `/v1/audio/transcriptions` returns the text on one line with those labels removed, so silence
  comes back as an empty string. `/inference` returns the engine's reply unchanged.

## Voice editing and cleanup (`POST /llm/v1/chat/completions`)

The Diction gateway asks an OpenAI-compatible "LLM" for every text feature. The package points it
at this route (bearer token as for the rest of the API), so the shim decides what answers:

- **An edit** (the gateway's edit prompts are replaced by the markers `[openwhispr:edit]` and
  `[openwhispr:edit-selected]`, which is how the shim knows one) is planned by
  [shim/editor.js](./shim/editor.js). Rules answer when the instruction names its change. Otherwise
  the configured model is asked, for a rewrite of a short text or for `FIND:`/`REPLACE:` lines on a
  long one, and its answer is applied only if it can be: the words to find must be in the text, the
  text must change, and the instruction or the prompt must not come back. If neither can answer,
  the reply is `422 edit_not_applied` and the gateway reports the edit as failed; the user's text is
  untouched. The response header `X-OpenWhispr-Edit` says how an edit was done (`command`, `sound`,
  `respoken`, `replaced`, `model`, `model-rewrite`).
- **A cleanup** goes to the configured model in the shim's own wording (the dictation between
  `<transcript>` tags, two worked examples as turns of their own) and the answer is compared with
  the dictation: if too few of the dictated words are kept in order, too many new ones appear, or a
  question no longer opens with its question word, the dictation is returned unchanged. With no
  model, cleanup returns the dictation unchanged.
- **A cleanup with "Write in"** (gateway v17: the line `(Write in: <language>)` after the
  dictation) is asked for as a faithful translation into that language. The line is taken off the
  dictation first, so it is never typed. A translation keeps none of the dictated words, so the
  answer is checked by length instead, as the gateway does: it is discarded when it is under a
  quarter or over three times the size of the dictation. With no model the dictation is returned
  as spoken.
- **Polish** (gateway v17, known by its prompt's first sentence) goes to the configured model as
  the gateway wrote it. When the text is a selection and the model hands it back with the text
  around it, that copy is taken off; the gateway would otherwise fail the request, or pass a short
  copy on.
- **Anything else** (suggestions, note summaries, chat, the vocabulary judge) is passed to the
  configured model as the gateway wrote it, with the model name and API key filled in. With no
  model a note summary is the note's first sentence, and the rest answer `503`.

The text and the spoken instruction are never logged. `GET /health` reports
`editing: { model, modelReachable, problem, byRule, byModel, failed, cleaned, cleanupsDiscarded,
averageMs }`; `problem` is one of `unreachable`, `certificate`, `unauthorized`, `not_found`,
`model_missing`, `error`. The model is checked by listing its models (which does not load one into
memory), at start, every ten minutes, and a minute after a failure. An address given without a path
is tried with `/v1` and `/api`.

The measurements, and how the test sets in [test/](./test) were made, are in the
[package README](../README.md#voice-editing-030). `edit-cases.mjs` is the development set;
`edit-cases-heldout*.mjs` were each written by someone who had not seen `shim/` and are kept as
regression floors in `editor.test.mjs`.

## Environment variables

| Variable         | Default        | Purpose                                                                                |
| ---------------- | -------------- | -------------------------------------------------------------------------------------- |
| `OW_TOKEN`       | (required)     | Bearer token for the API                                                               |
| `OW_MODEL`       | `small`        | GGML model id: `tiny`, `base`, `small`, `medium`, `large-v3-turbo`, `large-v3-turbo-q5_0`, `parakeet-tdt-0.6b-v3-q4_k` or `parakeet-tdt-0.6b-v3-q8_0` |
| `PORT`           | `8081`         | HTTP listen port                                                                       |
| `WHISPER_PORT`   | `8178`         | Loopback port for the engine child process                                             |
| `MODELS_DIR`     | `/data/models` | Where GGML models are stored (mount a volume here)                                     |
| `OW_LANGUAGE`    | `auto`         | Language for requests that name none (Whisper only; Parakeet detects it itself)        |
| `OW_THREADS`     | physical cores, max 8 | Engine thread count (`WHISPER_THREADS` is still accepted)                       |
| `OW_AUDIO_CTX`   | `auto`         | `auto` sizes Whisper's audio context per clip; `full` always encodes 30 s              |
| `MODEL_BASE_URL` | HuggingFace    | Where `ggml-<model>.bin` is downloaded from                                            |
| `GOMP_SPINCOUNT` | `1000`         | How long engine threads spin before sleeping; passed through when set (so is `OMP_WAIT_POLICY`) |
| `OW_LLM_BASE_URL` | (none)        | OpenAI-compatible model server for edits that need judgement and for cleanup, e.g. `http://ollama.startos:11434/v1` |
| `OW_LLM_MODEL`   | (none)         | Model name as that server lists it; both must be set for a model to be used            |
| `OW_LLM_API_KEY` | (none)         | Sent as a bearer token to the model server (Open WebUI needs one)                      |

## Source patches

The engines are built from the pinned whisper.cpp tag with the two patches in
[`patches/`](./patches), applied in name order by the Dockerfile. Both are described above. `git
apply` stops the build when a new tag no longer matches them; check then whether upstream has made
the same change before porting the patch.

## Build & run

```bash
docker build -t openwhispr-server .
docker run -p 8081:8081 -v openwhispr-models:/data \
  -e OW_TOKEN=changeme -e OW_MODEL=small openwhispr-server
```

## Example

```bash
curl -H "Authorization: Bearer changeme" \
  -F file=@recording.m4a \
  http://localhost:8081/v1/audio/transcriptions
# → {"text":"Hello world."}
```

This directory is the Docker build context for the
[openwhispr StartOS package](../README.md) in this repository.
