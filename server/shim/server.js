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
 *   - POST /llm/v1/chat/completions, the "language model" the Diction gateway
 *     is pointed at: voice edits are carried out here (editor.js), and
 *     everything else goes on to the user's own model when one is configured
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
const { Readable } = require("stream");
const editor = require("./editor");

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

// The Diction gateway is pointed here for the text it shows while the user is
// still speaking (DICTION_PREVIEW_URL in startos/main.ts). Same request, same
// reply; the path only tells the queue that nobody is waiting on this one.
const PREVIEW_PREFIX = "/preview";

// The gateway sends its language-model requests here (LLM_BASE_URL in
// startos/main.ts). The user's own model, if any, is only ever called from
// this process, which is what lets it send an API key, say why a model does
// not answer, and skip the model for edits that need none.
const LLM_PREFIX = "/llm";
const LLM_BASE_URL = (process.env.OW_LLM_BASE_URL || "").trim().replace(/\/+$/, "");
const LLM_MODEL = (process.env.OW_LLM_MODEL || "").trim();
const LLM_API_KEY = (process.env.OW_LLM_API_KEY || "").trim();
const LLM_CONFIGURED = LLM_BASE_URL !== "" && LLM_MODEL !== "";
// The address in use. It is LLM_BASE_URL unless that turned out to be the
// server's root, and the API was found under /v1 or /api (see checkModel).
let llmBase = LLM_BASE_URL;
// The gateway gives an edit 20 s in all (DICTION_ENHANCE_TIMEOUT_MS). A model
// that has not answered by then is answering nobody.
const LLM_EDIT_TIMEOUT_MS = parseInt(process.env.OW_LLM_EDIT_TIMEOUT_MS, 10) || 19000;
const LLM_FORWARD_TIMEOUT_MS = 125000;
const LLM_CHECK_EVERY_MS = 10 * 60 * 1000;
const LLM_RECHECK_AFTER_FAILURE_MS = 60 * 1000;
const MAX_CHAT_BODY_BYTES = 4 * 1024 * 1024;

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

// One line for the log: which CPU this is and which of the instruction sets
// the engine can use it reports. The first thing to look at when a server
// transcribes slower than expected.
function describeCpu() {
  const model = os.cpus()[0] ? os.cpus()[0].model.trim() : "unknown CPU";
  let features = "";
  try {
    const info = fs.readFileSync("/proc/cpuinfo", "utf8");
    const flags = new Set((/^(?:flags|Features)\s*:\s*(.*)$/m.exec(info) || ["", ""])[1].split(/\s+/));
    const wanted = ["avx2", "fma", "f16c", "avx_vnni", "avx512f", "avx512_vnni", "asimd", "asimddp", "sve"];
    features = wanted.filter((flag) => flags.has(flag)).join(" ");
  } catch {}
  return `${model}, ${os.availableParallelism()} logical CPUs${features ? `, ${features}` : ""}`;
}

// The engine's threads meet at a barrier after every step of the network. By
// default a thread that arrives early spins while it waits. That is the
// fastest thing to do on an idle machine and the worst on a busy one: every
// barrier then waits for a thread that is not running while the others burn
// the CPU it needs. With all four cores given to the engine, one other busy
// process on the server made an 11 s clip take 4.0 s instead of 1.1 s with
// Parakeet and 6 s instead of 2.1 s with Whisper small; two made it take
// 8.5 s and 18 to 36 s. A short spin followed by sleeping measured 1.2 s,
// 1.6 s and 2.3 s for Parakeet and 2.2 s, 3.2 s and 4.4 s for Whisper in the
// same three cases: up to a tenth slower with the machine to itself, and no
// collapse when it is shared. Never spinning costs half again on an idle
// machine, and longer spins give the protection away.
function engineEnv() {
  const env = { ...process.env };
  if (!env.GOMP_SPINCOUNT && !env.OMP_WAIT_POLICY) env.GOMP_SPINCOUNT = "1000";
  return env;
}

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

// --- Speed record ---

// What the engine has done lately, so a slowdown shows up in /health, in the
// log and on the StartOS dashboard instead of only in how the keyboard feels.
// Two figures over the last 30 requests: how many seconds of audio the engine
// transcribed per second of computing, and what share of the time its threads
// were ready to run but had to wait for a CPU core. The second comes from the
// kernel's own accounting and is the direct sign of other work on the server
// taking the processor: it was 0 on an idle four-core machine, and 0.24 and
// 0.47 with one and two other busy processes.
const SPEED_WINDOW = 30;
const WAITING_WARN_SHARE = 0.1;
const WAITING_WARN_EVERY_MS = 10 * 60 * 1000;

const speed = {
  jobs: 0,
  recent: [], // last jobs: { audioSec, engineMs, queueMs, runNs, waitNs }
  lastWarnAt: 0,
};

function resetSpeed() {
  speed.recent = [];
}

// Nanoseconds the engine's threads have spent running and waiting for a CPU
// since it started ("run wait timeslices" in each thread's schedstat), or
// null where the kernel does not keep them.
function engineCpuTimes() {
  if (!engineChild) return null;
  try {
    const dir = `/proc/${engineChild.pid}/task`;
    let runNs = 0;
    let waitNs = 0;
    for (const tid of fs.readdirSync(dir)) {
      const [run, wait] = fs.readFileSync(`${dir}/${tid}/schedstat`, "utf8").split(" ");
      runNs += Number(run);
      waitNs += Number(wait);
    }
    return Number.isFinite(runNs + waitNs) ? { runNs, waitNs } : null;
  } catch {
    return null;
  }
}

function recordSpeed(audioSec, engineMs, queueMs, cpu) {
  speed.jobs++;
  speed.recent.push({ audioSec, engineMs, queueMs, runNs: cpu ? cpu.runNs : 0, waitNs: cpu ? cpu.waitNs : 0 });
  if (speed.recent.length > SPEED_WINDOW) speed.recent.shift();
  const share = waitingShare();
  if (
    speed.recent.length >= 5 &&
    share >= WAITING_WARN_SHARE &&
    Date.now() - speed.lastWarnAt > WAITING_WARN_EVERY_MS
  ) {
    speed.lastWarnAt = Date.now();
    log(
      `other work on this server is taking the processor from the engine: over the last ` +
        `${speed.recent.length} requests its threads waited ${Math.round(share * 100)}% of the time for a free core`,
    );
  }
}

// 0 means the engine got a core whenever it wanted one; 0.5 means its
// threads spent as long waiting for a core as running on one.
function waitingShare() {
  const runNs = speed.recent.reduce((sum, job) => sum + job.runNs, 0);
  const waitNs = speed.recent.reduce((sum, job) => sum + job.waitNs, 0);
  return runNs + waitNs > 0 ? waitNs / (runNs + waitNs) : 0;
}

function speedReport() {
  const audioSec = speed.recent.reduce((sum, job) => sum + job.audioSec, 0);
  const engineMs = speed.recent.reduce((sum, job) => sum + job.engineMs, 0);
  const queueMs = speed.recent.reduce((sum, job) => sum + job.queueMs, 0);
  return {
    jobs: speed.jobs,
    // seconds of audio transcribed per second of engine time, last 30 requests
    realtimeFactor: engineMs > 0 ? Math.round((audioSec * 10000) / engineMs) / 10 : null,
    averageQueueMs: speed.recent.length ? Math.round(queueMs / speed.recent.length) : null,
    waitingForCpu: Math.round(waitingShare() * 100) / 100,
    queued: queue.length + (active ? 1 : 0),
  };
}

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
    env: engineEnv(),
  });
  engineChild.on("error", (err) => {
    log(`${ENGINE_BIN} spawn error: ${err.message}`);
  });
  engineChild.on("exit", (code, signal) => {
    engineChild = null;
    state.ready = false;
    resetSpeed();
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
//
// A live-text preview is Whisper's hardest input: a few seconds of speech cut
// off mid-sentence. When its first answer looks wrong to it, Whisper decodes
// again at up to five higher temperatures. On 62 windows of 3 to 6 s cut from
// a dictation, four took 4 to 10 s that way instead of 1 s, and the text they
// came back with was no closer to what was said. Nothing is shown for a
// preview until it returns, so previews get one decoding pass: the slowest of
// the 62 then took 1.5 s and 57 texts were unchanged. Text the user keeps is
// never a preview and still gets every pass.
function inferenceRequest(wavBuffer, fields, signal, preview = false) {
  const form = { ...fields };
  if (!form.language || form.language.toLowerCase() === "auto") form.language = LANGUAGE;
  if (preview && ENGINE === "whisper" && form.temperature_inc === undefined) {
    form.temperature_inc = "0";
  }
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
    req.on("error", (err) =>
      reject(new Error(`${ENGINE_BIN} request failed: ${err.message}`, { cause: err })),
    );
    req.on("timeout", () => {
      req.destroy();
      reject(new Error(`${ENGINE_BIN} request timed out`));
    });
    req.write(body);
    req.end();
  });
}

// --- Engine queue ---

// The engine computes one request at a time. Requests wait here instead of
// inside the engine, which buys four things: a request whose client has gone
// is never started; a dictation's text is never queued behind live-text
// previews; a request that arrives while the engine is restarting waits for
// it instead of failing; and the engine only ever serves one connection, so
// it does not grow a set of worker threads and a memory arena per connection.
const ENGINE_WAIT_MS = 30000;
const ENGINE_LOST = new Set(["ECONNREFUSED", "ECONNRESET", "EPIPE"]);

const queue = [];
let active = null;

class QueueError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

// job: { wav, fields, preview, abort: AbortController }
// Resolves with { result, queueMs, engineMs, cpu }; rejects when the client went
// away, a dictation displaced the preview, or the engine stayed down.
function enqueue(job) {
  return new Promise((resolve, reject) => {
    Object.assign(job, { resolve, reject, enqueuedAt: Date.now() });
    queue.push(job);
    // Text the user is waiting for outranks a preview that is already running.
    if (!job.preview && active && active.preview) {
      active.displaced = true;
      active.abort.abort();
    }
    pump();
  });
}

function nextJob() {
  const index = queue.findIndex((job) => !job.preview);
  return queue.splice(index === -1 ? 0 : index, 1)[0];
}

async function waitForEngine(job) {
  const deadline = Date.now() + ENGINE_WAIT_MS;
  while (!state.ready) {
    if (job.abort.signal.aborted) throw new QueueError(499, "client went away");
    if (state.status !== "starting_engine" || Date.now() > deadline) {
      throw new QueueError(503, `transcription unavailable: ${state.status}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function runJob(job) {
  for (let attempt = 1; ; attempt++) {
    await waitForEngine(job);
    if (job.abort.signal.aborted) throw new QueueError(499, "client went away");
    job.startedAt = Date.now();
    job.cpuBefore = engineCpuTimes();
    try {
      return await inferenceRequest(job.wav, job.fields, job.abort.signal, job.preview);
    } catch (err) {
      if (job.abort.signal.aborted) {
        throw new QueueError(job.displaced ? 503 : 499, job.displaced ? "displaced by a dictation" : "client went away");
      }
      // The engine died under this request. It is restarted on its own, so
      // give the request one more go on the new process.
      if (attempt === 1 && ENGINE_LOST.has(err.cause && err.cause.code)) {
        log(`${ENGINE_BIN} dropped a request (${err.message}); retrying once it is back`);
        await new Promise((resolve) => setTimeout(resolve, 300));
        continue;
      }
      throw err;
    }
  }
}

async function pump() {
  if (active) return;
  while (queue.length > 0) {
    const job = nextJob();
    if (job.abort.signal.aborted) {
      job.reject(new QueueError(499, "client went away"));
      continue;
    }
    active = job;
    try {
      const result = await runJob(job);
      const cpuAfter = engineCpuTimes();
      job.resolve({
        result,
        queueMs: job.startedAt - job.enqueuedAt,
        engineMs: Date.now() - job.startedAt,
        cpu:
          job.cpuBefore && cpuAfter
            ? { runNs: cpuAfter.runNs - job.cpuBefore.runNs, waitNs: cpuAfter.waitNs - job.cpuBefore.waitNs }
            : null,
      });
    } catch (err) {
      job.reject(err);
    } finally {
      active = null;
    }
  }
}

// --- Request body collection ---

function readBody(req, res, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let received = 0;
    req.on("data", (chunk) => {
      received += chunk.length;
      if (received > limit) {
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

// Shared by every route: read the upload, convert it, run the engine.
// Returns the engine's reply, or null when a response has already been sent.
async function transcribe(req, res, pickFields, { preview = false } = {}) {
  // A model that is still downloading can take minutes; an engine that is
  // starting takes seconds, and the queue waits for it.
  if (!state.ready && state.status !== "starting_engine") {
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
    const wav = await convertToWav(parsed.file.content);
    const audioSec = wavDurationSeconds(wav);
    const { result, queueMs, engineMs, cpu } = await enqueue({ wav, fields, preview, abort });
    if (result.statusCode === 200) recordSpeed(audioSec, engineMs, queueMs, cpu);
    // One line per dictation, not one per preview: live text asks about once
    // a second for as long as the user is speaking.
    if (!preview) {
      const rate = engineMs > 0 ? `, ${((audioSec * 1000) / engineMs).toFixed(1)}x realtime` : "";
      log(
        `transcribed ${audioSec.toFixed(1)}s of audio in ${engineMs}ms` +
          `${queueMs >= 50 ? ` after ${queueMs}ms in the queue` : ""}${rate}`,
      );
    }
    return { ...result, fields };
  } catch (err) {
    if (res.destroyed || res.writableEnded) return null;
    if (err instanceof QueueError) {
      if (err.statusCode === 499) return null; // nobody is listening
      sendJson(res, err.statusCode, { error: err.message });
      return null;
    }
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
// `preview` marks the gateway's live-text requests (see PREVIEW_PREFIX).
async function handleTranscription(req, res, preview = false) {
  const pickFields = (fields) => {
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
  };
  const result = await transcribe(req, res, pickFields, { preview });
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

// --- Voice editing and the language model ---

// What GET /health reports under `editing`, and the dashboard shows.
const editing = {
  model: LLM_CONFIGURED ? LLM_MODEL : null,
  // null until the model has been asked; then true, or false with a `problem`:
  // unreachable | certificate | unauthorized | not_found | model_missing | error
  modelReachable: null,
  problem: null,
  byRule: 0,
  byModel: 0,
  failed: 0,
  // Cleanups a model did, and those dropped because the answer was not the
  // dictation tidied (the dictation was returned as it was).
  cleaned: 0,
  cleanupsDiscarded: 0,
  recentMs: [],
};

let modelCheckTimer = null;

function editingReport() {
  const recent = editing.recentMs;
  return {
    model: editing.model,
    modelReachable: editing.modelReachable,
    problem: editing.problem,
    byRule: editing.byRule,
    byModel: editing.byModel,
    failed: editing.failed,
    cleaned: editing.cleaned,
    cleanupsDiscarded: editing.cleanupsDiscarded,
    averageMs: recent.length ? Math.round(recent.reduce((a, b) => a + b, 0) / recent.length) : null,
  };
}

class ModelError extends Error {
  constructor(problem, detail) {
    super(detail);
    this.problem = problem;
  }
}

function problemForStatus(status) {
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 404 || status === 405) return "not_found";
  return "error";
}

// fetch() reports every network failure as "fetch failed"; the reason is in
// the cause.
function modelErrorFrom(err) {
  if (err instanceof ModelError) return err;
  const cause = err && err.cause ? err.cause : err;
  const code = String((cause && cause.code) || (err && err.name) || "");
  const detail = `${code || "error"}: ${(cause && cause.message) || (err && err.message) || "request failed"}`;
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|ERR_SSL/i.test(code)) return new ModelError("certificate", detail);
  if (/ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|TIMEOUT|Timeout|UND_ERR/i.test(code)) {
    return new ModelError("unreachable", detail);
  }
  return new ModelError("error", detail);
}

function noteModel(problem, detail) {
  const reachable = problem === null;
  if (editing.modelReachable !== reachable || editing.problem !== problem) {
    log(
      reachable
        ? `language model ${LLM_MODEL} at ${llmBase} answers`
        : `language model ${LLM_MODEL} at ${llmBase} cannot be used (${problem}): ${String(detail).slice(0, 300)}`,
    );
  }
  editing.modelReachable = reachable;
  editing.problem = problem;
}

function modelFetch(pathname, init, signal, timeoutMs) {
  const headers = { "Content-Type": "application/json" };
  if (LLM_API_KEY) headers.Authorization = `Bearer ${LLM_API_KEY}`;
  const signals = [AbortSignal.timeout(timeoutMs)];
  if (signal) signals.push(signal);
  const { base, ...options } = init;
  return fetch(`${base || llmBase}${pathname}`, { ...options, headers, signal: AbortSignal.any(signals) });
}

// The model names a server lists, in the OpenAI shape and in Ollama's own.
function listedModels(body) {
  try {
    const parsed = JSON.parse(body);
    const rows = Array.isArray(parsed.data) ? parsed.data : Array.isArray(parsed.models) ? parsed.models : [];
    return rows.map((row) => String((row && (row.id || row.name || row.model)) || "")).filter(Boolean);
  } catch {
    return [];
  }
}

const sameModel = (a, b) => a === b || a === `${b}:latest` || `${a}:latest` === b;

// A server that runs a single model (llama.cpp, LM Studio) answers to any
// name, whatever it lists. Asking for one token tells such a server from one
// that really lacks the model, which refuses at once without loading anything.
async function modelAnswersToName() {
  const res = await modelFetch(
    "/chat/completions",
    {
      method: "POST",
      body: JSON.stringify({ model: LLM_MODEL, messages: [{ role: "user", content: "ok" }], max_completion_tokens: 1 }),
    },
    null,
    30000,
  );
  await res.text();
  return res.ok;
}

// What a server answers when asked for its models at `base`.
async function listModels(base) {
  const res = await modelFetch("/models", { method: "GET", base }, null, 8000);
  const body = await res.text();
  if (res.status === 401 || res.status === 403) return { problem: "unauthorized", detail: `GET ${base}/models answered ${res.status}` };
  if (res.status === 404 || res.status === 405) return { problem: "not_found", detail: `GET ${base}/models answered ${res.status}` };
  if (!res.ok) return { problem: "error", detail: `GET ${base}/models answered ${res.status}: ${body.slice(0, 200)}` };
  try {
    const parsed = JSON.parse(body);
    if (parsed && (Array.isArray(parsed.data) || Array.isArray(parsed.models))) return { problem: null, names: listedModels(body) };
  } catch {}
  // A web page, for instance: something is there, but not the API.
  return { problem: "not_found", detail: `GET ${base}/models did not answer with a list of models` };
}

// Asks the server which models it has. Cheap, and unlike a test edit it does
// not make an idle Ollama load a model into memory.
async function checkModel() {
  try {
    let found = await listModels(llmBase);
    // The usual slip is the address without its path. Ollama and most others
    // serve the API under /v1, Open WebUI under /api.
    if (found.problem === "not_found" && new URL(LLM_BASE_URL).pathname.replace(/\/+$/, "") === "") {
      for (const suffix of ["/v1", "/api"]) {
        const tried = await listModels(LLM_BASE_URL + suffix);
        if (tried.problem === "not_found") continue;
        llmBase = LLM_BASE_URL + suffix;
        log(`the model server's API is at ${llmBase}; using that address`);
        found = tried;
        break;
      }
    }
    if (found.problem) {
      noteModel(found.problem, found.detail);
    } else if (found.names.length && !found.names.some((name) => sameModel(name, LLM_MODEL)) && !(await modelAnswersToName())) {
      noteModel("model_missing", `the server has ${found.names.slice(0, 12).join(", ")}`);
    } else {
      noteModel(null);
    }
  } catch (err) {
    const failure = modelErrorFrom(err);
    noteModel(failure.problem, failure.message);
  }
  scheduleModelCheck(editing.modelReachable ? LLM_CHECK_EVERY_MS : LLM_RECHECK_AFTER_FAILURE_MS);
}

function scheduleModelCheck(delayMs) {
  if (!LLM_CONFIGURED || shuttingDown) return;
  clearTimeout(modelCheckTimer);
  modelCheckTimer = setTimeout(checkModel, delayMs);
  modelCheckTimer.unref();
}

function sendChat(res, text, how) {
  res.setHeader("X-OpenWhispr-Edit", how);
  sendJson(res, 200, {
    id: `chatcmpl-${crypto.randomUUID()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: LLM_CONFIGURED ? LLM_MODEL : "openwhispr-editor",
    choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  });
}

function sendChatError(res, status, type, message) {
  sendJson(res, status, { error: { message, type } });
}

// Asks the configured model for one step of an edit and returns what it wrote.
async function askModel(edit, step, signal) {
  const res = await modelFetch(
    "/chat/completions",
    { method: "POST", body: JSON.stringify(editor.modelRequest(edit, LLM_MODEL, step)) },
    signal,
    LLM_EDIT_TIMEOUT_MS,
  );
  const body = await res.text();
  if (!res.ok) throw new ModelError(problemForStatus(res.status), `answered ${res.status}: ${body.slice(0, 200)}`);
  try {
    const content = JSON.parse(body).choices[0].message.content;
    if (typeof content === "string" && content.trim()) return content;
  } catch {}
  throw new ModelError("error", "answered without any text");
}

function recordEdit(ms) {
  editing.recentMs.push(ms);
  if (editing.recentMs.length > SPEED_WINDOW) editing.recentMs.shift();
}

// One voice edit. The text and the instruction are the user's own words and
// are never logged; the log says how the edit was done and how long it took.
async function answerEdit(edit, res) {
  const started = Date.now();
  const gone = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) gone.abort();
  });

  const plan = editor.planEdit(edit);
  let result = plan && plan.text !== undefined ? plan : null;
  let why = null;
  // The model is asked only for what the rules cannot do. Where both can
  // answer the rules are the better editor: on edits written by someone who
  // had not seen them, a 3B model got wrong what they got right.
  if (plan && plan.ask && LLM_CONFIGURED) {
    // One deadline for every step: a second attempt that would run past the
    // gateway's own limit is not started.
    const deadline = AbortSignal.any([AbortSignal.timeout(LLM_EDIT_TIMEOUT_MS), gone.signal]);
    try {
      let applied = null;
      for (const step of editor.modelSteps(edit)) {
        if (Date.now() - started > LLM_EDIT_TIMEOUT_MS / 2 && step !== editor.modelSteps(edit)[0]) break;
        applied = editor.applyModelAnswer(edit, step, await askModel(edit, step, deadline));
        noteModel(null);
        if (applied) break;
      }
      if (applied) result = applied;
      else why = "the model's answer could not be applied to the text";
    } catch (err) {
      if (gone.signal.aborted) return;
      const failure = modelErrorFrom(err);
      why = `the model did not answer (${failure.problem}: ${failure.message})`;
      noteModel(failure.problem, failure.message);
      scheduleModelCheck(LLM_RECHECK_AFTER_FAILURE_MS);
    }
  } else if (!result) {
    why =
      plan && plan.ask
        ? "this instruction needs a language model, and none is configured"
        : "nothing in the text matches the instruction";
  }

  const ms = Date.now() - started;
  if (result && result.text.trim() !== "") {
    if (result.how.startsWith("model")) editing.byModel++;
    else editing.byRule++;
    recordEdit(ms);
    log(`edit (${edit.mode}) done by ${result.how} in ${ms}ms`);
    sendChat(res, result.text, result.how);
    return;
  }
  editing.failed++;
  log(`edit (${edit.mode}) not applied after ${ms}ms: ${why || "the result was empty"}`);
  sendChatError(res, 422, "edit_not_applied", why || "the edit left no text");
}

// A cleanup by the user's model. The answer is only passed on when it is the
// dictation tidied; one that left the speaker's words behind is dropped and
// the dictation goes back as it was said. Neither is logged.
async function answerCleanup(cleanup, res) {
  const started = Date.now();
  const gone = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) gone.abort();
  });
  try {
    const upstream = await modelFetch(
      "/chat/completions",
      { method: "POST", body: JSON.stringify(cleanup.body) },
      gone.signal,
      LLM_FORWARD_TIMEOUT_MS,
    );
    const body = await upstream.text();
    if (!upstream.ok) {
      // The gateway falls back to the plain transcript on an error, and logs it.
      noteModel(problemForStatus(upstream.status), `answered ${upstream.status}: ${body.slice(0, 200)}`);
      scheduleModelCheck(LLM_RECHECK_AFTER_FAILURE_MS);
      sendBody(res, upstream.status, upstream.headers.get("content-type") || "application/json", body);
      return;
    }
    noteModel(null);
    let content = "";
    try {
      content = JSON.parse(body).choices[0].message.content;
    } catch {}
    const result = editor.cleanupAnswer(cleanup.transcript, content, cleanup.toned, cleanup.writeIn);
    const kind = cleanup.writeIn ? "cleanup (write in)" : "cleanup";
    if (result.how === "unchanged") {
      editing.cleanupsDiscarded++;
      log(
        `${kind} discarded after ${Date.now() - started}ms: the model's answer ${cleanup.writeIn ? "was empty or not the length of what was said" : "did not keep the dictated words"}`,
      );
    } else {
      editing.cleaned++;
      log(`${kind} done by model in ${Date.now() - started}ms`);
    }
    sendChat(res, result.text, result.how);
  } catch (err) {
    if (gone.signal.aborted) return;
    const failure = modelErrorFrom(err);
    noteModel(failure.problem, failure.message);
    scheduleModelCheck(LLM_RECHECK_AFTER_FAILURE_MS);
    sendChatError(res, 502, "model_unavailable", `the language model did not answer (${failure.problem})`);
  }
}

// Everything else that is not an edit (suggestions, summaries, chat) goes to
// the user's model as the gateway wrote it, with the model name and key set here.
async function forwardChat(request, res) {
  const gone = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) gone.abort();
  });
  try {
    const upstream = await modelFetch(
      "/chat/completions",
      { method: "POST", body: JSON.stringify({ ...request, model: LLM_MODEL }) },
      gone.signal,
      LLM_FORWARD_TIMEOUT_MS,
    );
    const contentType = upstream.headers.get("content-type") || "application/json";
    if (request.stream === true && upstream.ok && upstream.body) {
      noteModel(null);
      res.writeHead(upstream.status, { "Content-Type": contentType, "Cache-Control": "no-cache" });
      Readable.fromWeb(upstream.body)
        .on("error", () => res.destroy())
        .pipe(res);
      return;
    }
    const body = await upstream.text();
    if (upstream.ok) noteModel(null);
    else {
      noteModel(problemForStatus(upstream.status), `answered ${upstream.status}: ${body.slice(0, 200)}`);
      scheduleModelCheck(LLM_RECHECK_AFTER_FAILURE_MS);
    }
    sendBody(res, upstream.status, contentType, body);
  } catch (err) {
    if (gone.signal.aborted) return;
    const failure = modelErrorFrom(err);
    noteModel(failure.problem, failure.message);
    scheduleModelCheck(LLM_RECHECK_AFTER_FAILURE_MS);
    if (!res.headersSent) sendChatError(res, 502, "model_unavailable", `the language model did not answer (${failure.problem})`);
    else res.destroy();
  }
}

// Polish (gateway v17): the gateway's request, unchanged, to the user's model.
// When a selection comes back with the text around it copied in, the copy is
// taken off, which the gateway would otherwise fail the whole request for.
async function answerPolish(polish, request, res) {
  const started = Date.now();
  const gone = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) gone.abort();
  });
  try {
    const upstream = await modelFetch(
      "/chat/completions",
      { method: "POST", body: JSON.stringify({ ...request, model: LLM_MODEL, stream: false }) },
      gone.signal,
      LLM_FORWARD_TIMEOUT_MS,
    );
    let body = await upstream.text();
    const contentType = upstream.headers.get("content-type") || "application/json";
    if (!upstream.ok) {
      noteModel(problemForStatus(upstream.status), `answered ${upstream.status}: ${body.slice(0, 200)}`);
      scheduleModelCheck(LLM_RECHECK_AFTER_FAILURE_MS);
      sendBody(res, upstream.status, contentType, body);
      return;
    }
    noteModel(null);
    let trimmed = false;
    try {
      const reply = JSON.parse(body);
      const message = reply.choices[0].message;
      if (typeof message.content === "string" && reply.choices[0].finish_reason !== "length") {
        const text = editor.polishAnswer(polish, message.content);
        if (text !== message.content) {
          message.content = text;
          body = JSON.stringify(reply);
          trimmed = true;
        }
      }
    } catch {}
    log(`polish answered by model in ${Date.now() - started}ms${trimmed ? " (the surrounding text it copied was taken off)" : ""}`);
    sendBody(res, 200, contentType, body);
  } catch (err) {
    if (gone.signal.aborted) return;
    const failure = modelErrorFrom(err);
    noteModel(failure.problem, failure.message);
    scheduleModelCheck(LLM_RECHECK_AFTER_FAILURE_MS);
    sendChatError(res, 502, "model_unavailable", `the language model did not answer (${failure.problem})`);
  }
}

async function handleChat(req, res) {
  let request;
  try {
    request = JSON.parse((await readBody(req, res, MAX_CHAT_BODY_BYTES)).toString("utf8"));
  } catch {
    if (!res.headersSent) sendChatError(res, 400, "invalid_request", "the request body is not JSON");
    return;
  }
  const messages = request && Array.isArray(request.messages) ? request.messages : [];
  const textOf = (message) => (message && typeof message.content === "string" ? message.content : "");
  const system = textOf(messages.find((message) => message && message.role === "system"));
  const user = textOf([...messages].reverse().find((message) => message && message.role === "user"));

  const edit = editor.parseEditRequest(system, user);
  if (edit) {
    await answerEdit(edit, res);
    return;
  }
  if (system.startsWith(editor.EDIT_PROMPT) || system.startsWith(editor.EDIT_SELECTED_PROMPT)) {
    sendChatError(res, 422, "edit_not_applied", "the edit request could not be read");
    return;
  }
  if (LLM_CONFIGURED) {
    const cleanup = editor.cleanupRequest(request, LLM_MODEL);
    const polish = cleanup ? null : editor.polishRequest(system, user);
    if (cleanup) await answerCleanup(cleanup, res);
    else if (polish) await answerPolish(polish, request, res);
    else await forwardChat(request, res);
    return;
  }
  const plain = editor.answerWithoutModel(system, user);
  if (plain) {
    sendChat(res, plain.text, plain.how);
    return;
  }
  sendChatError(res, 503, "no_model", "no language model is configured");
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
    sendJson(res, 200, { ...state, speed: speedReport(), editing: editingReport() });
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
  if (req.method === "POST" && pathname === `${PREVIEW_PREFIX}/v1/audio/transcriptions`) {
    handleTranscription(req, res, true);
    return;
  }
  if (req.method === "POST" && pathname === "/inference") {
    handleInference(req, res);
    return;
  }
  if (req.method === "POST" && pathname === `${LLM_PREFIX}/v1/chat/completions`) {
    // A fault in the editor must never reach the process: dictation runs in it.
    // The message of an error can quote the user's text, so only its kind and
    // place are logged.
    handleChat(req, res).catch((err) => {
      const where = String((err && err.stack) || "").split("\n")[1] || "";
      log(`edit request failed: ${(err && err.name) || "error"} ${where.trim().slice(0, 120)}`);
      if (!res.headersSent) sendChatError(res, 500, "internal_error", "the request could not be handled");
      else res.destroy();
    });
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
  log(`cpu: ${describeCpu()}`);
  log(
    LLM_CONFIGURED
      ? `voice editing: built-in rules, then ${LLM_MODEL} at ${LLM_BASE_URL}${LLM_API_KEY ? " (with an API key)" : ""}`
      : "voice editing: built-in rules only (no language model configured)",
  );
  scheduleModelCheck(0);
  downloadModel()
    .then(() => spawnEngine())
    .catch((err) => {
      state.status = "download_failed";
      log(`FATAL: model download failed permanently: ${err.message}`);
    });
});
