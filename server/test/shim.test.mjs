// Tests for the shim's request handling, run against a fake engine so they
// need no model, no engine binary and no network: `node --test server/test`.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const shimPath = path.join(here, '..', 'shim', 'server.js')
const fakeEngine = path.join(here, 'fake-engine.mjs')
const TOKEN = 'test-token'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// 16 kHz mono 16-bit WAV of silence, the format the shim forwards untouched.
function wav(seconds) {
  const data = Buffer.alloc(Math.round(seconds * 16000) * 2)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(16000, 24)
  header.writeUInt32LE(32000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

let nextPort = 19400

// Starts the shim with a fake engine and a pre-placed model file.
async function startShim(model, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-test-'))
  fs.writeFileSync(path.join(dir, `ggml-${model}.bin`), 'not a real model')
  const logFile = path.join(dir, 'engine.jsonl')
  fs.writeFileSync(logFile, '')
  const port = nextPort++
  const child = spawn('node', [shimPath], {
    env: {
      ...process.env,
      OW_TOKEN: TOKEN,
      OW_MODEL: model,
      PORT: String(port),
      WHISPER_PORT: String(nextPort++),
      MODELS_DIR: dir,
      WHISPER_SERVER_BIN: fakeEngine,
      PARAKEET_SERVER_BIN: fakeEngine,
      FAKE_ENGINE_LOG: logFile,
      ...env,
    },
    stdio: 'ignore',
  })
  const base = `http://127.0.0.1:${port}`
  const events = () =>
    fs
      .readFileSync(logFile, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  let health = {}
  for (let i = 0; i < 100 && !health.ready; i++) {
    await sleep(100)
    health = await fetch(`${base}/health`)
      .then((r) => r.json())
      .catch(() => ({}))
  }
  assert.equal(health.ready, true, 'shim did not become ready')

  const post = async (route, fields, seconds, headers) => {
    const form = new FormData()
    if (seconds) form.append('file', new Blob([wav(seconds)]), 'audio.wav')
    for (const [name, value] of Object.entries(fields)) form.append(name, value)
    const response = await fetch(base + route, {
      method: 'POST',
      body: form,
      headers: headers ?? { authorization: `Bearer ${TOKEN}` },
    })
    return {
      status: response.status,
      type: response.headers.get('content-type') ?? '',
      body: await response.text(),
    }
  }
  // Fields the engine received for the most recent request.
  const lastFields = () => events().findLast((e) => e.event === 'request').fields
  const stop = () => {
    child.kill('SIGTERM')
    fs.rmSync(dir, { recursive: true, force: true })
  }
  return { base, port, health, events, post, lastFields, stop }
}

describe('whisper engine', () => {
  let shim
  before(async () => {
    shim = await startShim('base', { OW_LANGUAGE: 'en', OW_THREADS: '3' })
  })
  after(() => shim.stop())

  test('starts whisper-server with the model, threads and language', () => {
    const { args } = shim.events().find((e) => e.event === 'start')
    assert.equal(args[args.indexOf('--threads') + 1], '3')
    assert.equal(args[args.indexOf('--language') + 1], 'en')
    assert.match(args[args.indexOf('--model') + 1], /ggml-base\.bin$/)
  })

  test('/health reports engine, language and threads', () => {
    assert.deepEqual(
      { ...shim.health },
      { status: 'ok', model: 'base', engine: 'whisper', language: 'en', threads: 3, ready: true },
    )
  })

  test('requires the bearer token', async () => {
    assert.equal((await shim.post('/v1/audio/transcriptions', {}, 1, {})).status, 401)
    const wrong = { authorization: 'Bearer nope' }
    assert.equal((await shim.post('/inference', {}, 1, wrong)).status, 401)
  })

  test('sizes the audio context to a short clip, with a floor', async () => {
    await shim.post('/v1/audio/transcriptions', {}, 3)
    assert.equal(shim.lastFields().audio_ctx, '384') // 3 s * 50 + 128 = 278, below the floor
    await shim.post('/v1/audio/transcriptions', {}, 11)
    assert.equal(shim.lastFields().audio_ctx, '678') // 11 s * 50 + 128
  })

  test('leaves the full window for clips near or over 30 s', async () => {
    await shim.post('/v1/audio/transcriptions', {}, 27.5)
    assert.equal(shim.lastFields().audio_ctx, undefined)
    await shim.post('/v1/audio/transcriptions', {}, 45)
    assert.equal(shim.lastFields().audio_ctx, undefined)
  })

  test('uses the configured language unless the client names one', async () => {
    await shim.post('/v1/audio/transcriptions', {}, 1)
    assert.equal(shim.lastFields().language, 'en')
    await shim.post('/v1/audio/transcriptions', { language: 'auto' }, 1)
    assert.equal(shim.lastFields().language, 'en')
    await shim.post('/v1/audio/transcriptions', { language: 'es' }, 1)
    assert.equal(shim.lastFields().language, 'es')
  })

  test('forwards prompt and temperature, drops unknown fields on the OpenAI route', async () => {
    const fields = { prompt: 'Start9, StartOS', temperature: '0.2', model: 'whisper-1' }
    const reply = await shim.post('/v1/audio/transcriptions', fields, 1)
    assert.equal(reply.status, 200)
    assert.deepEqual(JSON.parse(reply.body), { text: 'fake transcript' })
    const sent = shim.lastFields()
    assert.equal(sent.prompt, 'Start9, StartOS')
    assert.equal(sent.temperature, '0.2')
    assert.equal(sent.model, undefined)
    assert.equal(sent.response_format, 'json')
  })

  test('serves the bare /audio/transcriptions alias', async () => {
    assert.equal((await shim.post('/audio/transcriptions', {}, 1)).status, 200)
  })

  test('returns text as text/plain', async () => {
    const reply = await shim.post('/v1/audio/transcriptions', { response_format: 'text' }, 1)
    assert.equal(reply.status, 200)
    assert.match(reply.type, /^text\/plain/)
    assert.equal(reply.body, 'fake transcript')
  })

  test('rejects formats the OpenAI route does not offer, and uploads with no file', async () => {
    const srt = await shim.post('/v1/audio/transcriptions', { response_format: 'srt' }, 1)
    assert.equal(srt.status, 400)
    assert.equal((await shim.post('/v1/audio/transcriptions', { model: 'x' }, 0)).status, 400)
    assert.equal((await shim.post('/inference', { model: 'x' }, 0)).status, 400)
  })

  test('/inference passes every client field through and keeps a client audio_ctx', async () => {
    const fields = { response_format: 'srt', audio_ctx: '1500', beam_size: '5' }
    const reply = await shim.post('/inference', fields, 2)
    assert.equal(reply.status, 200)
    assert.match(reply.type, /subrip/)
    const sent = shim.lastFields()
    assert.equal(sent.audio_ctx, '1500')
    assert.equal(sent.beam_size, '5')
    assert.equal(sent.response_format, 'srt')
  })

  test('/inference also gets a sized audio context when the client sends none', async () => {
    await shim.post('/inference', { response_format: 'json' }, 5)
    assert.equal(shim.lastFields().audio_ctx, '384') // 5 s * 50 + 128 = 378, below the floor
  })

  test('drops the labels Whisper writes for clips with no speech', async () => {
    const say = async (text, format = 'json') => {
      const fields = { prompt: `say:${text}`, response_format: format }
      const reply = await shim.post('/v1/audio/transcriptions', fields, 1)
      return format === 'text' ? reply.body : JSON.parse(reply.body)
    }
    assert.equal((await say(' [BLANK_AUDIO]')).text, '')
    assert.equal((await say(' [BIRDS SQUAWKING]')).text, '')
    assert.equal((await say(' (wind blowing)')).text, '')
    assert.equal(await say(' [MUSIC]', 'text'), '')
    assert.equal((await say(' Hello [MUSIC] there.')).text, 'Hello there.')
    const verbose = await say(' [no audio]', 'verbose_json')
    assert.deepEqual(verbose, { language: 'english', text: '', segments: [{ id: 0, text: ' ' }] })
    // parentheses inside speech are speech
    assert.equal((await say(' Call me (after five) please.')).text, 'Call me (after five) please.')
  })

  test('joins the lines whisper-server breaks a transcript into', async () => {
    const fields = { prompt: 'say: We can discover\n in it but little.\n Next sentence.' }
    const json = await shim.post('/v1/audio/transcriptions', fields, 1)
    assert.equal(JSON.parse(json.body).text, 'We can discover in it but little. Next sentence.')
    const text = await shim.post('/v1/audio/transcriptions', { ...fields, response_format: 'text' }, 1)
    assert.equal(text.body, 'We can discover in it but little. Next sentence.')
  })

  test('/inference returns the engine reply untouched', async () => {
    const reply = await shim.post('/inference', { prompt: 'say: [BLANK_AUDIO]' }, 1)
    assert.deepEqual(JSON.parse(reply.body), { text: ' [BLANK_AUDIO]' })
  })

  test('a client that hangs up aborts the engine request', async () => {
    const before = shim.events().filter((e) => e.event === 'aborted').length
    const body = new FormData()
    body.append('file', new Blob([wav(1)]), 'audio.wav')
    body.append('prompt', 'slow')
    const request = new Request(`${shim.base}/v1/audio/transcriptions`, { method: 'POST', body })
    const payload = Buffer.from(await request.arrayBuffer())
    await new Promise((resolve) => {
      const req = http.request({
        host: '127.0.0.1',
        port: shim.port,
        path: '/v1/audio/transcriptions',
        method: 'POST',
        headers: {
          authorization: `Bearer ${TOKEN}`,
          'content-type': request.headers.get('content-type'),
          'content-length': payload.length,
        },
      })
      req.on('error', () => {})
      req.end(payload)
      setTimeout(() => {
        req.destroy()
        resolve()
      }, 500)
    })
    let aborted = before
    for (let i = 0; i < 30 && aborted === before; i++) {
      await sleep(100)
      aborted = shim.events().filter((e) => e.event === 'aborted').length
    }
    assert.equal(aborted, before + 1)
  })
})

describe('whisper engine with OW_AUDIO_CTX=full', () => {
  test('never sends an audio context', async () => {
    const shim = await startShim('small', { OW_AUDIO_CTX: 'full' })
    try {
      await shim.post('/v1/audio/transcriptions', {}, 3)
      assert.equal(shim.lastFields().audio_ctx, undefined)
      assert.equal(shim.lastFields().language, 'auto')
    } finally {
      shim.stop()
    }
  })
})

describe('whisper models that lose accuracy with a shortened context', () => {
  for (const model of ['tiny', 'large-v3-turbo']) {
    test(`${model} keeps the full window`, async () => {
      const shim = await startShim(model)
      try {
        await shim.post('/v1/audio/transcriptions', {}, 3)
        assert.equal(shim.lastFields().audio_ctx, undefined)
        await shim.post('/inference', {}, 3)
        assert.equal(shim.lastFields().audio_ctx, undefined)
      } finally {
        shim.stop()
      }
    })
  }
})

describe('parakeet engine', () => {
  let shim
  before(async () => {
    shim = await startShim('parakeet-tdt-0.6b-v3-q8_0', { OW_LANGUAGE: 'en' })
  })
  after(() => shim.stop())

  test('starts parakeet-server without a language argument', () => {
    const { args } = shim.events().find((e) => e.event === 'start')
    assert.equal(args.includes('--language'), false)
    assert.match(args[args.indexOf('--model') + 1], /ggml-parakeet-tdt-0\.6b-v3-q8_0\.bin$/)
    assert.ok(Number(args[args.indexOf('--threads') + 1]) >= 1)
    assert.equal(shim.health.engine, 'parakeet')
  })

  test('sends no audio context', async () => {
    const reply = await shim.post('/v1/audio/transcriptions', {}, 3)
    assert.equal(reply.status, 200)
    assert.equal(shim.lastFields().audio_ctx, undefined)
  })
})
