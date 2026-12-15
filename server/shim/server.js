#!/usr/bin/env node
/**
 * OpenWhispr STT Server shim.
 *
 * Fronts a loopback speech engine (whisper.cpp's `whisper-server`, or
 * `parakeet-server` for NVIDIA Parakeet models) with:
 *   - bearer-token auth (timing-safe, mirrors OpenWhispr's cliBridge)
 *   - OpenAI-compatible POST /v1/audio/transcriptions (+ /audio/transcriptions)
 *   - whisper.cpp-style POST /inference (OpenWhispr desktop LAN mode)
 *   - GET /health (unauthenticated readiness/status)
 *   - a mobile PWA recorder served from /app/web
 *   - GGML model download into MODELS_DIR on startup
 *
 * Speed comes from three things done here rather than in the engine:
 *   - Whisper pads every clip to 30 s before encoding it. Dictation is mostly
 *     a few seconds long, so for the smaller Whisper models each request tells
 *     whisper-server to encode only as much audio context as the clip needs.
 *   - The engine runs on every physical core (whisper-server stops at 4).
 *   - A fixed language skips Whisper's separate language-detection pass.
 *
 * Zero npm dependencies: node:http, node:child_process, node:crypto only.
 */

"use strict";

const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawn } = require("child_process");

// --- Configuration ---

const TOKEN = process.env.OW_TOKEN || "";
const MODEL = (process.env.OW_MODEL || "small").trim();
const PORT = parseInt(process.env.PORT, 10) || 8081;
const ENGINE_PORT = parseInt(process.env.WHISPER_PORT, 10) || 8178;
const MODELS_DIR = process.env.MODELS_DIR || "/data/models";
const LANGUAGE = (process.env.OW_LANGUAGE || "auto").trim() || "auto";
const WEB_DIR = process.env.WEB_DIR || "/app/web";

// Model ids starting with "parakeet-" run on parakeet-server; everything else
// is a Whisper GGML model for whisper-server.
const ENGINE = MODEL.startsWith("parakeet-") ? "parakeet" : "whisper";
const ENGINE_BIN =
  ENGINE === "parakeet"
    ? process.env.PARAKEET_SERVER_BIN || "parakeet-server"
    : process.env.WHISPER_SERVER_BIN || "whisper-server";
const MODEL_BASE_URL =
  process.env.MODEL_BASE_URL ||
  (ENGINE === "parakeet"
    ? "https://huggingface.co/ggml-org/parakeet-GGUF/resolve/main"
    : "https://huggingface.co/ggerganov/whisper.cpp/resolve/main");

// "auto" sizes Whisper's audio context to each clip for the models listed in
// AUDIO_CTX_MODELS; "full" always encodes the whole 30 s window, as
// whisper-server does on its own.
const AUDIO_CTX_MODE = (process.env.OW_AUDIO_CTX || "auto").trim();

const MAX_BODY_BYTES = 100 * 1024 * 1024; // 413 above this
const INFERENCE_TIMEOUT_MS = 300000;
const DOWNLOAD_PROGRESS_EVERY_BYTES = 50 * 1024 * 1024;
const MAX_THREADS = 8;

// Whisper's encoder sees 50 frames per second of audio, 1500 for the 30 s
// window. The margin and floor were chosen by measurement on 73 LibriSpeech
// clips with the small model: a 64-frame margin cost 21 extra word errors in
// 1150 words, while 128 frames with a 384 floor cost 4.
const AUDIO_CTX_FULL = 1500;
const AUDIO_CTX_FRAMES_PER_SEC = 50;
const AUDIO_CTX_MARGIN = 128;
const AUDIO_CTX_FLOOR = 384;

// Only the models measured to tolerate a shortened context get one. On the
// same clips it took tiny from a 12% word error rate to 17% and
// large-v3-turbo to 17% as well, so those and every unlisted model keep the
// full window.
const AUDIO_CTX_MODELS = /^(base|small|medium)(\.en)?$/;

// Hyper-threads share one core's vector units and slow the engine down when
// each gets a thread, so count physical cores where /proc/cpuinfo lists them
// (x86) and fall back to the logical count elsewhere (ARM has no SMT).
function resolveThreads() {
  const override = parseInt(process.env.OW_THREADS || process.env.WHISPER_THREADS, 10);
  if (override > 0) return override;
  const logical = os.availableParallelism();
  let physical = logical;
  try {
    const cores = new Set();
    for (const block of fs.readFileSync("/proc/cpuinfo", "utf8").split("\n\n")) {
      const socket = /^physical id\s*:\s*(\d+)/m.exec(block);
      const core = /^core id\s*:\s*(\d+)/m.exec(block);
      if (socket && core) cores.add(`${socket[1]}:${core[1]}`);
    }
    if (cores.size > 0) physical = Math.min(logical, cores.size);
  } catch {}
  return Math.max(1, Math.min(physical, MAX_THREADS));
}

const THREADS = resolveThreads();

if (!TOKEN) {
  console.error("FATAL: OW_TOKEN is required");
  process.exit(1);
}
if (!/^[A-Za-z0-9._-]+$/.test(MODEL)) {
  console.error(`FATAL: invalid OW_MODEL "${MODEL}"`);
  process.exit(1);
}

// --- State ---

// status: downloading_model -> starting_engine -> ok (or download_failed)
const state = {
  status: "downloading_model",
  model: MODEL,
  engine: ENGINE,
  language: LANGUAGE,
  threads: THREADS,
  ready: false,
};

let engineChild = null;
let warmingUp = false;
let shuttingDown = false;

function log(msg, extra) {
  const suffix = extra ? ` ${JSON.stringify(extra)}` : "";
  console.log(`[openwhispr] ${msg}${suffix}`);
}

// --- Auth (timing-safe bearer compare, per OpenWhispr cliBridge.js) ---

const expectedAuth = Buffer.from(`Bearer ${TOKEN}`);

function isAuthorized(req) {
  const header = req.headers["authorization"] || "";
  const provided = Buffer.from(header);
  if (provided.length !== expectedAuth.length) return false;
  return crypto.timingSafeEqual(provided, expectedAuth);
}

function sendJson(res, statusCode, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(statusCode, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

// --- Model download ---

function modelPath() {
  return path.join(MODELS_DIR, `ggml-${MODEL}.bin`);
}

async function downloadModel() {
  const dest = modelPath();
  if (fs.existsSync(dest)) {
    log(`model already present: ${dest}`);
    return;
  }
  fs.mkdirSync(MODELS_DIR, { recursive: true });
  const url = `${MODEL_BASE_URL}/ggml-${MODEL}.bin`;
  const partial = `${dest}.partial`;

  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      log(`downloading model (attempt ${attempt}/5): ${url}`);
      const response = await fetch(url);
      if (!response.ok || !response.body) {
        throw new Error(`HTTP ${response.status}`);
      }
      const out = fs.createWriteStream(partial);
      let written = 0;
      let nextProgress = DOWNLOAD_PROGRESS_EVERY_BYTES;
      for await (const chunk of response.body) {
        written += chunk.length;
        if (written >= nextProgress) {
          log(`model download progress: ${Math.round(written / 1048576)} MB`);
          nextProgress += DOWNLOAD_PROGRESS_EVERY_BYTES;
        }
        if (!out.write(chunk)) {
          await new Promise((resolve) => out.once("drain", resolve));
        }
      }
      await new Promise((resolve, reject) => {
        out.end((err) => (err ? reject(err) : resolve()));
      });
      fs.renameSync(partial, dest);
      log(`model downloaded: ${dest} (${Math.round(written / 1048576)} MB)`);
      return;
    } catch (err) {
      try {
        fs.unlinkSync(partial);
      } catch {}
      if (attempt === 5) throw err;
      const delay = 2000 * 2 ** (attempt - 1);
      log(`model download failed (${err.message}), retrying in ${delay}ms`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

// --- Engine child process (whisper-server or parakeet-server) ---

function engineArgs() {
  const args = [
    "--model",
    modelPath(),
    "--host",
    "127.0.0.1",
    "--port",
    String(ENGINE_PORT),
    "--threads",
    String(THREADS),
  ];
  // Parakeet identifies the language itself; only Whisper takes one.
  if (ENGINE === "whisper") args.push("--language", LANGUAGE);
  return args;
}

function spawnEngine(restartDelayMs = 2000) {
  if (shuttingDown) return;
  state.status = "starting_engine";
  state.ready = false;
  log(`starting ${ENGINE_BIN} ${engineArgs().join(" ")}`);
  engineChild = spawn(ENGINE_BIN, engineArgs(), {
    stdio: ["ignore", "inherit", "inherit"],
  });
  engineChild.on("error", (err) => {
    log(`${ENGINE_BIN} spawn error: ${err.message}`);
  });
  engineChild.on("exit", (code, signal) => {
    engineChild = null;
    state.ready = false;
    if (shuttingDown) return;
    state.status = "starting_engine";
    const delay = Math.min(restartDelayMs, 30000);
    log(`${ENGINE_BIN} exited (code=${code} signal=${signal}), respawning in ${delay}ms`);
    setTimeout(() => spawnEngine(delay * 2), delay);
  });
  pollEngineReady();
}

// The engine's first transcription pays for one-time allocations (measured at
// up to 2 s with Whisper's language detection). Spend that on a second of
// silence before reporting ready, so the user's first dictation does not.
async function warmUp() {
  const samples = 16000;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write("WAVEfmt ", 8, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(samples * 2, 40);
  try {
    const started = Date.now();
    await inferenceRequest(wav, { response_format: "json" });
    log(`engine warmed up in ${Date.now() - started}ms`);
  } catch (err) {
    log(`engine warm-up failed (${err.message}); continuing`);
  }
}

function pollEngineReady() {
  if (shuttingDown || !engineChild) return;
  const req = http.request(
    { hostname: "127.0.0.1", port: ENGINE_PORT, path: "/", method: "GET", timeout: 3000 },
    (res) => {
      res.resume();
      if (state.ready || warmingUp) return;
      warmingUp = true;
      warmUp().finally(() => {
        warmingUp = false;
        if (!engineChild) return; // exited meanwhile; its respawn polls again
        state.ready = true;
        state.status = "ok";
        log(`${ENGINE_BIN} is ready`);
      });
    },
  );
  req.on("error", () => setTimeout(pollEngineReady, 1000));
  req.on("timeout", () => {
    req.destroy();
    setTimeout(pollEngineReady, 1000);
  });
  req.end();
}

// --- Multipart parsing (strict, buffered) ---

function parseMultipart(body, contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || "");
  if (!match) return null;
  const boundary = `--${(match[1] || match[2]).trim()}`;
  const delimiter = Buffer.from(`\r\n${boundary}`);
  // Normalize: ensure body starts with CRLF so every part is CRLF-delimited
  const data = Buffer.concat([Buffer.from("\r\n"), body]);

  const fields = {};
  let file = null;
  let offset = data.indexOf(delimiter);
  while (offset !== -1) {
    const partStart = offset + delimiter.length;
    // End marker: "--" right after the boundary
    if (data.slice(partStart, partStart + 2).toString() === "--") break;
    // Skip the CRLF that terminates the boundary line
    const headerStart = partStart + 2;
    const headerEnd = data.indexOf("\r\n\r\n", headerStart);
    if (headerEnd === -1) break;
    const headers = data.slice(headerStart, headerEnd).toString("utf8");
    const next = data.indexOf(delimiter, headerEnd + 4);
    const contentEnd = next === -1 ? data.length : next;
    const content = data.slice(headerEnd + 4, contentEnd);

    const dispositionLine = headers
      .split("\r\n")
      .find((h) => /^content-disposition:/i.test(h));
    if (dispositionLine) {
      const nameMatch = /;\s*name="([^"]*)"/i.exec(dispositionLine);
      const filenameMatch = /;\s*filename="([^"]*)"/i.exec(dispositionLine);
      const name = nameMatch ? nameMatch[1] : "";
      const filename = filenameMatch ? filenameMatch[1] : undefined;
      if (filename !== undefined || name === "file") {
        file = { name, filename: filename || "audio", content };
      } else if (content.length <= 65536) {
        fields[name] = content.toString("utf8").trim();
      }
    }
    offset = next;
  }
  return { fields, file };
}

// --- Audio conversion ---

function isWhisperReadyWav(buf) {
  // RIFF/WAVE, PCM (fmt tag 1), mono, 16 kHz, 16-bit — whisper.cpp's required input
  if (buf.length < 44) return false;
  if (buf.toString("ascii", 0, 4) !== "RIFF") return false;
  if (buf.toString("ascii", 8, 12) !== "WAVE") return false;
  if (buf.toString("ascii", 12, 16) !== "fmt ") return false;
  const audioFormat = buf.readUInt16LE(20);
  const channels = buf.readUInt16LE(22);
  const sampleRate = buf.readUInt32LE(24);
  const bitsPerSample = buf.readUInt16LE(34);
  return audioFormat === 1 && channels === 1 && sampleRate === 16000 && bitsPerSample === 16;
}

// Seconds of audio in a WAV that passed isWhisperReadyWav (32000 bytes/s).
function wavDurationSeconds(buf) {
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const size = buf.readUInt32LE(offset + 4);
    if (buf.toString("ascii", offset, offset + 4) === "data") {
      return Math.min(size, buf.length - offset - 8) / 32000;
    }
    offset += 8 + size + (size % 2);
  }
  return 0;
}

// Frames of encoder context Whisper needs for a clip, or null to leave the
// engine on its full 30 s window (long clips, models outside
// AUDIO_CTX_MODELS, Parakeet, or OW_AUDIO_CTX=full).
function audioCtxFor(durationSeconds) {
  if (AUDIO_CTX_MODE !== "auto" || !AUDIO_CTX_MODELS.test(MODEL) || durationSeconds <= 0) {
    return null;
  }
  const frames = Math.max(
    AUDIO_CTX_FLOOR,
    Math.ceil(durationSeconds * AUDIO_CTX_FRAMES_PER_SEC) + AUDIO_CTX_MARGIN,
  );
  return frames < AUDIO_CTX_FULL ? frames : null;
}

async function convertToWav(inputBuffer) {
  if (isWhisperReadyWav(inputBuffer)) return inputBuffer;
  const stamp = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  const inputPath = path.join(os.tmpdir(), `ow-in-${stamp}`);
  const outputPath = path.join(os.tmpdir(), `ow-out-${stamp}.wav`);
  try {
    fs.writeFileSync(inputPath, inputBuffer);
    await new Promise((resolve, reject) => {
      const proc = spawn("ffmpeg", [
        "-i",
        inputPath,
        "-ar",
        "16000",
        "-ac",
        "1",
        "-c:a",
        "pcm_s16le",
        "-y",
        outputPath,
      ]);
      let stderr = "";
      proc.stderr.on("data", (chunk) => {
        stderr += chunk;
        if (stderr.length > 8192) stderr = stderr.slice(-8192);
      });
      proc.on("error", reject);
      proc.on("exit", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg exited with ${code}: ${stderr.slice(-500)}`));
      });
    });
    return fs.readFileSync(outputPath);
  } finally {
    for (const f of [inputPath, outputPath]) {
      try {
        fs.unlinkSync(f);
      } catch {}
    }
  }
}

// --- Engine /inference client (multipart shape mirrors OpenWhispr) ---

// `fields` are sent as given, except that a caller with no language of its
// own (none, or "auto") gets the configured one, and the audio context is
// filled in when left out. Aborting `signal` drops the engine request, which
// makes the engine stop computing for a client that has gone away.
function inferenceRequest(wavBuffer, fields, signal) {
  const form = { ...fields };
  if (!form.language || form.language.toLowerCase() === "auto") form.language = LANGUAGE;
  if (form.audio_ctx === undefined) {
    const audioCtx = audioCtxFor(wavDurationSeconds(wavBuffer));
    if (audioCtx) form.audio_ctx = String(audioCtx);
  }

  const boundary = `----OpenWhisprBoundary${crypto.randomBytes(8).toString("hex")}`;
  const parts = [];
  parts.push(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="audio.wav"\r\n` +
      `Content-Type: audio/wav\r\n\r\n`,
  );
  parts.push(wavBuffer);
  parts.push("\r\n");
  for (const [name, value] of Object.entries(form)) {
    if (value === undefined || value === "" || !/^[A-Za-z0-9_-]+$/.test(name)) continue;
    parts.push(
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
    );
  }
  parts.push(`--${boundary}--\r\n`);
  const body = Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p) : p)));

  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: ENGINE_PORT,
        path: "/inference",
        method: "POST",
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "Content-Length": body.length,
        },
        timeout: INFERENCE_TIMEOUT_MS,
        signal,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            statusCode: res.statusCode,
            contentType: res.headers["content-type"] || "application/json",
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", (err) => reject(new Error(`${ENGINE_BIN} request failed: ${err.message}`)));
    req.on("timeout", () => {
      req.destroy();
      reject(new Error(`${ENGINE_BIN} request timed out`));
    });
    req.write(body);
    req.end();
  });
}

// --- Request body collection ---

function readBody(req, res) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let received = 0;
    req.on("data", (chunk) => {
      received += chunk.length;
      if (received > MAX_BODY_BYTES) {
        sendJson(res, 413, { error: "request body too large" });
        req.destroy();
        reject(new Error("body too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// --- Handlers ---

function sendBody(res, statusCode, contentType, body) {
  res.writeHead(statusCode, {
    "Content-Type": contentType,
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

// Shared by both routes: read the upload, convert it, run the engine.
// Returns the engine's reply, or null when a response has already been sent.
async function transcribe(req, res, pickFields) {
  if (!state.ready) {
    sendJson(res, 503, {
      error: `transcription unavailable: ${state.status} (model "${MODEL}" may still be downloading)`,
    });
    return null;
  }
  let body;
  try {
    body = await readBody(req, res);
  } catch {
    return null; // response already sent or connection gone
  }
  const parsed = parseMultipart(body, req.headers["content-type"]);
  if (!parsed || !parsed.file || parsed.file.content.length === 0) {
    sendJson(res, 400, { error: "multipart form-data with a 'file' field is required" });
    return null;
  }
  const fields = pickFields(parsed.fields);
  if (!fields) return null;

  const abort = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) abort.abort();
  });
  try {
    const started = Date.now();
    const wav = await convertToWav(parsed.file.content);
    const result = await inferenceRequest(wav, fields, abort.signal);
    log(
      `transcribed ${wavDurationSeconds(wav).toFixed(1)}s of audio in ${Date.now() - started}ms`,
    );
    return { ...result, fields };
  } catch (err) {
    if (abort.signal.aborted) return null;
    log(`transcription failed: ${err.message}`);
    sendJson(res, 500, { error: err.message });
    return null;
  }
}

// Whisper labels what it hears in a clip with no speech instead of staying
// silent: "[BLANK_AUDIO]", "[MUSIC]", "(wind blowing)". A dictation client
// would type that label into the user's text, so drop bracketed labels, and a
// reply that is nothing but one parenthesised label.
function stripNonSpeech(text) {
  return text.replace(/\[[^\][]{1,60}\]/g, "").replace(/^\s*\([^()]{1,60}\)\s*$/, "");
}

// whisper-server puts a line break wherever it ended a segment, often in the
// middle of a sentence. Return one line of text, as the OpenAI API does.
function singleLine(text) {
  return text.replace(/\s+/g, " ").trim();
}

function cleanTranscript(body, responseFormat) {
  if (ENGINE !== "whisper") return body;
  if (responseFormat === "text") return singleLine(stripNonSpeech(body));
  try {
    const reply = JSON.parse(body);
    if (typeof reply.text !== "string") return body;
    reply.text = singleLine(stripNonSpeech(reply.text));
    if (Array.isArray(reply.segments)) {
      for (const segment of reply.segments) {
        if (typeof segment.text === "string") segment.text = stripNonSpeech(segment.text);
      }
    }
    return JSON.stringify(reply);
  } catch {
    return body;
  }
}

// OpenAI-compatible route: a fixed set of fields and response formats.
async function handleTranscription(req, res) {
  const result = await transcribe(req, res, (fields) => {
    const responseFormat = (fields["response_format"] || "json").toLowerCase();
    if (!["json", "verbose_json", "text"].includes(responseFormat)) {
      sendJson(res, 400, {
        error: `response_format '${responseFormat}' not supported; use json, verbose_json, or text`,
      });
      return null;
    }
    return {
      language: fields["language"],
      prompt: fields["prompt"],
      temperature: fields["temperature"],
      response_format: responseFormat,
    };
  });
  if (!result) return;
  if (result.statusCode !== 200) {
    sendJson(res, 502, { error: `${ENGINE_BIN} returned ${result.statusCode}: ${result.body}` });
    return;
  }
  const responseFormat = result.fields.response_format;
  const contentType = responseFormat === "text" ? "text/plain; charset=utf-8" : "application/json";
  sendBody(res, 200, contentType, cleanTranscript(result.body, responseFormat));
}

// whisper.cpp-style route (OpenWhispr desktop): every field the client sent
// goes to the engine, and the engine's status and body come back unchanged.
async function handleInference(req, res) {
  const result = await transcribe(req, res, (fields) => fields);
  if (result) sendBody(res, result.statusCode, result.contentType, result.body);
}

const STATIC_FILES = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "/manifest.webmanifest": { file: "manifest.webmanifest", type: "application/manifest+json" },
  "/icon-256.png": { file: "icon-256.png", type: "image/png" },
  "/icon.svg": { file: "icon.svg", type: "image/svg+xml" },
};

function handleStatic(pathname, res) {
  const entry = STATIC_FILES[pathname];
  const filePath = path.join(WEB_DIR, entry.file);
  fs.readFile(filePath, (err, content) => {
    if (err) {
      sendJson(res, 404, { error: "not found" });
      return;
    }
    res.writeHead(200, { "Content-Type": entry.type, "Content-Length": content.length });
    res.end(content);
  });
}

// --- HTTP server ---

const server = http.createServer((req, res) => {
  const pathname = (req.url || "/").split("?")[0];

  if (req.method === "GET" && pathname === "/health") {
    sendJson(res, 200, state);
    return;
  }
  if (req.method === "GET" && Object.prototype.hasOwnProperty.call(STATIC_FILES, pathname)) {
    handleStatic(pathname, res);
    return;
  }

  if (!isAuthorized(req)) {
    sendJson(res, 401, { error: "unauthorized: send 'Authorization: Bearer <token>'" });
    return;
  }

  if (
    req.method === "POST" &&
    (pathname === "/v1/audio/transcriptions" || pathname === "/audio/transcriptions")
  ) {
    handleTranscription(req, res);
    return;
  }
  if (req.method === "POST" && pathname === "/inference") {
    handleInference(req, res);
    return;
  }

  sendJson(res, 404, { error: "not found" });
});

server.requestTimeout = INFERENCE_TIMEOUT_MS + 30000;
server.headersTimeout = 60000;

// --- Startup / shutdown ---

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`received ${signal}, shutting down`);
  if (engineChild) {
    try {
      engineChild.kill("SIGTERM");
    } catch {}
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

server.listen(PORT, () => {
  log(
    `listening on :${PORT} (model=${MODEL}, engine=${ENGINE}, threads=${THREADS}, language=${LANGUAGE})`,
  );
  downloadModel()
    .then(() => spawnEngine())
    .catch((err) => {
      state.status = "download_failed";
      log(`FATAL: model download failed permanently: ${err.message}`);
    });
});
