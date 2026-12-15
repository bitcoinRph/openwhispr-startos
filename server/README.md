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
- **Health**: `GET /health` (unauthenticated) — `{status, model, engine, language, threads, ready}`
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
  next one.
- **Warm start.** The engine transcribes a second of silence before `/health` reports ready, so
  the first real request does not pay for one-time allocations.
- **Clean transcripts (Whisper, OpenAI route).** Whisper answers a clip with no speech with a label
  such as `[BLANK_AUDIO]` or `[MUSIC]`, and `whisper-server` breaks its text into lines mid-sentence.
  `/v1/audio/transcriptions` returns the text on one line with those labels removed, so silence
  comes back as an empty string. `/inference` returns the engine's reply unchanged.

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
