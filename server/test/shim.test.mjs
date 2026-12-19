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
    const { speed, editing, ...rest } = shim.health
    assert.deepEqual(editing, {
      model: null,
      modelReachable: null,
      problem: null,
      byRule: 0,
      byModel: 0,
      failed: 0,
      cleaned: 0,
      cleanupsDiscarded: 0,
      averageMs: null,
    })
    assert.deepEqual(rest, {
      status: 'ok',
      model: 'base',
      engine: 'whisper',
      language: 'en',
      threads: 3,
      ready: true,
    })
    assert.deepEqual(speed, {
      jobs: 0,
      realtimeFactor: null,
      averageQueueMs: null,
      waitingForCpu: 0,
      queued: 0,
    })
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

describe('engine settings', () => {
  const start = (shim) => shim.events().findLast((e) => e.event === 'start')

  test('engine threads wait briefly for each other and then sleep', async () => {
    const parakeet = await startShim('parakeet-tdt-0.6b-v3-q4_k')
    const whisper = await startShim('base')
    try {
      assert.equal(start(parakeet).spin, '1000')
      assert.equal(start(whisper).spin, '1000')
    } finally {
      parakeet.stop()
      whisper.stop()
    }
  })

  test('a spin setting from the environment is kept', async () => {
    const shim = await startShim('base', { GOMP_SPINCOUNT: '5' })
    try {
      assert.equal(start(shim).spin, '5')
    } finally {
      shim.stop()
    }
  })

  test('a wait policy from the environment is left to decide', async () => {
    const shim = await startShim('base', { OMP_WAIT_POLICY: 'passive' })
    try {
      assert.equal(start(shim).spin, null)
    } finally {
      shim.stop()
    }
  })
})

describe('live-text previews', () => {
  const PREVIEW = '/preview/v1/audio/transcriptions'
  const FINAL = '/v1/audio/transcriptions'

  test('Whisper decodes a preview once and a dictation with its retries', async () => {
    const shim = await startShim('base')
    try {
      assert.equal((await shim.post(PREVIEW, {}, 2)).status, 200)
      assert.equal(shim.lastFields().temperature_inc, '0')
      assert.equal((await shim.post(FINAL, {}, 2)).status, 200)
      assert.equal(shim.lastFields().temperature_inc, undefined)
    } finally {
      shim.stop()
    }
  })

  test('Parakeet previews are sent as they are', async () => {
    const shim = await startShim('parakeet-tdt-0.6b-v3-q4_k')
    try {
      assert.equal((await shim.post(PREVIEW, {}, 2)).status, 200)
      assert.equal(shim.lastFields().temperature_inc, undefined)
    } finally {
      shim.stop()
    }
  })
})

describe('engine queue', () => {
  let shim
  before(async () => {
    shim = await startShim('parakeet-tdt-0.6b-v3-q4_k')
  })
  after(() => shim.stop())

  const PREVIEW = '/preview/v1/audio/transcriptions'
  const FINAL = '/v1/audio/transcriptions'
  // What the engine saw since `from`, as "request:<prompt>" / "reply:<text>" / "aborted".
  const seen = (from) =>
    shim
      .events()
      .slice(from)
      .map((e) => (e.event === 'request' ? `request:${e.fields.prompt}` : e.event === 'reply' ? `reply:${e.text}` : e.event))
  const text = (reply) => JSON.parse(reply.body).text

  test('gives the engine one request at a time', async () => {
    const from = shim.events().length
    const replies = await Promise.all(
      ['a', 'b', 'c'].map((name) => shim.post(FINAL, { prompt: `wait:200:${name}` }, 2)),
    )
    assert.deepEqual(replies.map((r) => r.status), [200, 200, 200])
    const order = seen(from)
    assert.equal(order.length, 6)
    for (let i = 0; i < order.length; i += 2) {
      assert.match(order[i], /^request:/)
      assert.match(order[i + 1], /^reply:/)
    }
  })

  test('serves the preview route like the transcription route', async () => {
    const reply = await shim.post(PREVIEW, { prompt: 'say:live text' }, 2)
    assert.equal(reply.status, 200)
    assert.equal(text(reply), 'live text')
    assert.equal((await shim.post(PREVIEW, {}, 2, {})).status, 401)
  })

  test('runs a waiting dictation before a waiting preview', async () => {
    const from = shim.events().length
    const busy = shim.post(FINAL, { prompt: 'wait:500:busy' }, 2)
    await sleep(150)
    const preview = shim.post(PREVIEW, { prompt: 'say:preview' }, 2)
    await sleep(100)
    const dictation = shim.post(FINAL, { prompt: 'say:dictation' }, 2)
    assert.equal(text(await dictation), 'dictation')
    assert.equal(text(await preview), 'preview')
    await busy
    assert.deepEqual(
      seen(from).filter((e) => e.startsWith('request:')),
      ['request:wait:500:busy', 'request:say:dictation', 'request:say:preview'],
    )
  })

  test('a dictation displaces a preview the engine is working on', async () => {
    const from = shim.events().length
    const preview = shim.post(PREVIEW, { prompt: 'wait:4000:preview' }, 2)
    await sleep(200)
    const started = Date.now()
    const dictation = await shim.post(FINAL, { prompt: 'say:dictation' }, 2)
    assert.equal(text(dictation), 'dictation')
    assert.ok(Date.now() - started < 2000, 'the dictation waited for the preview')
    assert.equal((await preview).status, 503)
    assert.ok(seen(from).includes('aborted'))
  })

  test('never starts a request whose client hung up while it waited', async () => {
    const from = shim.events().length
    const busy = shim.post(FINAL, { prompt: 'wait:700:busy' }, 2)
    await sleep(150)
    const body = new FormData()
    body.append('file', new Blob([wav(1)]), 'audio.wav')
    body.append('prompt', 'say:abandoned')
    const request = new Request(shim.base + FINAL, { method: 'POST', body })
    const payload = Buffer.from(await request.arrayBuffer())
    const req = http.request({
      host: '127.0.0.1',
      port: shim.port,
      path: FINAL,
      method: 'POST',
      headers: {
        authorization: `Bearer ${TOKEN}`,
        'content-type': request.headers.get('content-type'),
        'content-length': payload.length,
      },
    })
    req.on('error', () => {})
    req.end(payload)
    await sleep(200)
    req.destroy()
    await busy
    assert.equal(text(await shim.post(FINAL, { prompt: 'say:next' }, 2)), 'next')
    assert.equal(seen(from).includes('request:say:abandoned'), false)
  })

  test('reports how fast the engine has been', async () => {
    const { speed } = await fetch(`${shim.base}/health`).then((r) => r.json())
    assert.ok(speed.jobs >= 6)
    assert.equal(typeof speed.realtimeFactor, 'number')
    assert.equal(typeof speed.averageQueueMs, 'number')
    assert.ok(speed.waitingForCpu >= 0 && speed.waitingForCpu < 1)
    assert.equal(speed.queued, 0)
  })

  test('a request survives an engine crash, and so does one that arrives during the restart', async () => {
    const crashed = shim.post(FINAL, { prompt: 'die-once' }, 2)
    await sleep(400)
    const during = shim.post(FINAL, { prompt: 'say:during the restart' }, 2)
    const [first, second] = await Promise.all([crashed, during])
    assert.equal(first.status, 200)
    assert.equal(text(first), 'fake transcript')
    assert.equal(second.status, 200)
    assert.equal(text(second), 'during the restart')
    assert.equal(shim.events().filter((e) => e.event === 'start').length, 2)
  })
})

// --- Voice editing: the route the Diction gateway uses as its "LLM" ---

const EDIT = '[openwhispr:edit]'
const EDIT_SELECTED = '[openwhispr:edit-selected]'
const CURSOR = '\u2038'
// Long enough that a model is asked for the change, not for the whole text again.
const PAGE = 'The hall is booked and the food is ordered. '.repeat(10)

// The pinned gateway's cleanup prompt, read from its source when it is checked out.
const gatewaySource = path.join(here, '..', '..', 'diction', 'gateway', 'llm.go')
const STOCK_CLEANUP = fs.existsSync(gatewaySource)
  ? [...(/DefaultPromptCleanup = ((?:\s*"(?:[^"\\]|\\.)*"\s*\+?)+)/.exec(fs.readFileSync(gatewaySource, 'utf8'))?.[1] ?? '').matchAll(/"((?:[^"\\]|\\.)*)"/g)]
      .map((part) => JSON.parse(`"${part[1]}"`))
      .join('')
  : 'You are a transcript cleanup tool. Fix grammar. Return only the corrected transcript, nothing else.'

// What gateway v17 adds to that prompt when the speaker chose a language to write in.
const GATEWAY_WRITE_IN =
  ' A "(Write in: X)" line may follow the transcript: the speaker chose to have the text written in X. Then write the whole output in X.'

// A chat request as the gateway's callLLM sends it.
const chat = (base, system, user, headers) =>
  fetch(`${base}/llm/v1/chat/completions`, {
    method: 'POST',
    headers: headers ?? { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'openwhispr-editor',
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature: 0,
      max_completion_tokens: 512,
    }),
  }).then(async (response) => ({
    status: response.status,
    how: response.headers.get('x-openwhispr-edit'),
    body: await response.json().catch(() => null),
  }))
const answer = (reply) => reply.body?.choices?.[0]?.message?.content

// A stand-in for the user's own model server (Ollama, Open WebUI, llama.cpp).
async function startModelServer({ prefix = '/v1', key = null, models = ['llama3.2:3b'], reply }) {
  const requests = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      const send = (status, json) => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(json))
      }
      if (!req.url.startsWith(prefix)) return send(404, { error: 'not found' })
      if (key && req.headers.authorization !== `Bearer ${key}`) return send(401, { error: 'unauthorized' })
      if (req.method === 'GET' && req.url === `${prefix}/models`) return send(200, { data: models.map((id) => ({ id })) })
      if (req.method === 'POST' && req.url === `${prefix}/chat/completions`) {
        const request = JSON.parse(body)
        requests.push({ authorization: req.headers.authorization, request })
        if (!models.includes(request.model)) return send(404, { error: { message: `model "${request.model}" not found` } })
        const content = reply(request)
        return send(200, { choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] })
      }
      send(404, { error: 'not found' })
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${server.address().port}`, requests, stop: () => server.close() }
}

async function editingHealth(shim, settled = (e) => e.modelReachable !== null) {
  let editing = null
  for (let i = 0; i < 60; i++) {
    editing = (await fetch(`${shim.base}/health`).then((r) => r.json())).editing
    if (settled(editing)) break
    await sleep(100)
  }
  return editing
}

describe('voice editing without a language model', () => {
  let shim
  before(async () => {
    shim = await startShim('base')
  })
  after(() => shim.stop())

  test('requires the bearer token', async () => {
    const reply = await chat(shim.base, EDIT, `Text: Hello world${CURSOR}\nInstruction: Delete world.`, {
      'content-type': 'application/json',
    })
    assert.equal(reply.status, 401)
  })

  test('an edit that names its change is done at once, in the shape the gateway reads', async () => {
    const reply = await chat(shim.base, EDIT, `Text: See you on Monday.${CURSOR}\nInstruction: Change Monday to Friday.`)
    assert.equal(reply.status, 200)
    assert.equal(reply.how, 'command')
    assert.equal(answer(reply), 'See you on Friday.')
    assert.equal(reply.body.choices[0].finish_reason, 'stop')
  })

  test('a selection is replaced by what was said over it', async () => {
    const reply = await chat(
      shim.base,
      EDIT_SELECTED,
      'Text: Monday\nInstruction: Tuesday.\nContext before: See you on \nContext after:  at ten.',
    )
    assert.equal(reply.status, 200)
    assert.equal(answer(reply), 'Tuesday')
  })

  test('an edit that needs judgement fails cleanly instead of typing the instruction', async () => {
    const reply = await chat(shim.base, EDIT, `Text: See you on Monday.${CURSOR}\nInstruction: Make it more formal.`)
    assert.equal(reply.status, 422)
    assert.equal(reply.body.error.type, 'edit_not_applied')
  })

  test('cleanup hands the dictation back unchanged', async () => {
    const reply = await chat(shim.base, 'You are a transcript cleanup tool. Fix grammar.', 'so um hello there\n\n(Language: en)')
    assert.equal(reply.status, 200)
    assert.equal(answer(reply), 'so um hello there')
  })

  test('cleanup with "Write in" set hands back the dictation alone, never the line that asked', async () => {
    for (const user of ['so um hello there\n(Write in: German)', 'so um hello there\n\n(Language: en)\n(Write in: German)']) {
      const reply = await chat(shim.base, STOCK_CLEANUP + GATEWAY_WRITE_IN, user)
      assert.equal(reply.status, 200)
      assert.equal(answer(reply), 'so um hello there')
    }
  })

  test('Polish has no answer without a model: the gateway reports it failed and leaves the text', async () => {
    const reply = await chat(shim.base, 'You fix text that a user typed by hand on an iPhone keyboard.', '<instruction>Fix spelling.</instruction>\n<text>teh</text>')
    assert.equal(reply.status, 503)
    assert.equal(reply.body.error.type, 'no_model')
  })

  test('anything else has no answer, and a body that is not JSON is refused', async () => {
    assert.equal((await chat(shim.base, 'Suggest 2-3 concise alternative phrasings.', 'Selected: hi')).status, 503)
    const bad = await fetch(`${shim.base}/llm/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}` },
      body: 'not json',
    })
    assert.equal(bad.status, 400)
  })

  test('/health counts the edits', async () => {
    const editing = await editingHealth(shim, () => true)
    assert.equal(editing.model, null)
    assert.equal(editing.byRule, 2)
    assert.equal(editing.failed, 1)
    assert.equal(typeof editing.averageMs, 'number')
  })
})

describe('voice editing with a language model', () => {
  let shim
  let model
  before(async () => {
    model = await startModelServer({
      key: 'secret-key',
      reply: (request) => {
        const system = request.messages[0].content
        if (system.includes('FIND:')) return 'FIND: on Monday\nREPLACE: on Thursday'
        if (system.startsWith('You rewrite')) return 'Dear Sam, I look forward to seeing you on Monday.'
        if (system.startsWith('You write dictated text in German')) return 'Also, hallo zusammen.\n\n(Write in: Deutsch)'
        // A model that hands a selection back with the text around it.
        if (system.startsWith('You fix text') && request.messages.at(-1).content.includes('<before>')) return 'Hi Sam,\nLet\'s meet on Monday.\nThanks, Jo'
        const said = request.messages.at(-1).content
        // A model that hands back the gateway prompt's own example, as small ones do.
        if (said.includes('pharmacy')) return 'Can you write me a quick email to Tom?'
        if (said.includes('<transcript>')) return '<transcript>\nSo, hello there.\n</transcript>\n\nTone: neutral'
        return 'something else'
      },
    })
    shim = await startShim('base', { OW_LLM_BASE_URL: `${model.url}/v1`, OW_LLM_MODEL: 'llama3.2:3b', OW_LLM_API_KEY: 'secret-key' })
  })
  after(() => {
    shim.stop()
    model.stop()
  })

  test('the model is found and reported', async () => {
    const editing = await editingHealth(shim)
    assert.equal(editing.model, 'llama3.2:3b')
    assert.equal(editing.modelReachable, true)
    assert.equal(editing.problem, null)
  })

  test('an edit the rules can do never reaches the model', async () => {
    const before = model.requests.length
    const reply = await chat(shim.base, EDIT, `Text: See you on Monday.${CURSOR}\nInstruction: Change Monday to Friday.`)
    assert.equal(answer(reply), 'See you on Friday.')
    assert.equal(model.requests.length, before)
  })

  test('an edit about one spot is asked for as a change and applied here', async () => {
    const reply = await chat(shim.base, EDIT, `Text: ${PAGE}See you on Monday. Bring cake.${CURSOR}\nInstruction: Move it to the day after Wednesday.`)
    assert.equal(reply.status, 200)
    assert.equal(reply.how, 'model')
    assert.equal(answer(reply), `${PAGE}See you on Thursday. Bring cake.`)
    const sent = model.requests.at(-1)
    assert.equal(sent.authorization, 'Bearer secret-key')
    assert.equal(sent.request.model, 'llama3.2:3b')
    assert.ok(sent.request.max_completion_tokens <= 200)
  })

  test('an edit of the whole text is asked for as a rewrite', async () => {
    const reply = await chat(shim.base, EDIT, `Text: See you on Monday.${CURSOR}\nInstruction: Make it more formal.`)
    assert.equal(reply.how, 'model-rewrite')
    assert.equal(answer(reply), 'Dear Sam, I look forward to seeing you on Monday.')
  })

  test("cleanup is asked for in the shim's own words, with the dictation fenced off", async () => {
    const reply = await chat(shim.base, STOCK_CLEANUP, 'so um hello there\n\n(Language: en)')
    assert.equal(reply.how, 'model-cleanup')
    assert.equal(answer(reply), 'So, hello there.')
    const sent = model.requests.at(-1).request
    assert.equal(sent.model, 'llama3.2:3b')
    assert.ok(!sent.messages[0].content.includes('email to Tom'))
    assert.equal(sent.messages.at(-1).content, '<transcript>\nso um hello there\n</transcript>\n\n(Language: en)')
  })

  test('a cleanup that is not the dictation tidied is dropped, and the dictation returned', async () => {
    const reply = await chat(shim.base, STOCK_CLEANUP, 'what time does the pharmacy close on sundays')
    assert.equal(reply.status, 200)
    assert.equal(reply.how, 'unchanged')
    assert.equal(answer(reply), 'what time does the pharmacy close on sundays')
    const editing = await editingHealth(shim)
    assert.equal(editing.cleaned, 1)
    assert.equal(editing.cleanupsDiscarded, 1)
  })

  // Gateway v17: the speaker chose the language their text is written in.
  test('a cleanup with "Write in" is asked for as a translation, and the translation is passed on', async () => {
    const reply = await chat(shim.base, STOCK_CLEANUP + GATEWAY_WRITE_IN, 'so um hello there\n\n(Language: en)\n(Write in: German)')
    assert.equal(reply.status, 200)
    assert.equal(reply.how, 'model-cleanup')
    assert.equal(answer(reply), 'Also, hallo zusammen.')
    const sent = model.requests.at(-1).request
    assert.ok(sent.messages[0].content.startsWith('You write dictated text in German.'))
    assert.ok(!sent.messages[0].content.includes('(Write in: X)'))
    assert.equal(sent.messages.at(-1).content, '<transcript>\nso um hello there\n</transcript>\n\n(Language: en)')
  })

  test('Polish and the vocabulary judge reach the model as the gateway wrote them', async () => {
    const polish = '<instruction>Fix spelling.</instruction>\n<text>i got teh report</text>\n\nReturn only the edited <text>.'
    const whole = await chat(shim.base, 'You fix text that a user typed by hand on an iPhone keyboard.', polish)
    assert.equal(answer(whole), 'something else')
    assert.equal(model.requests.at(-1).request.messages.at(-1).content, polish)
    assert.equal(model.requests.at(-1).request.messages[0].content, 'You fix text that a user typed by hand on an iPhone keyboard.')
    assert.equal(model.requests.at(-1).request.model, 'llama3.2:3b')
    assert.equal(model.requests.at(-1).authorization, 'Bearer secret-key')
    // A selection: the request is still the gateway's, and what the model copied from around it is taken off.
    const selection = '<instruction>Fix spelling.</instruction>\n<before>Hi Sam,\n</before>\n<text>lets meet on monday</text>\n<after>\nThanks, Jo</after>\n\nReturn only the edited <text>.'
    const part = await chat(shim.base, 'You fix text that a user typed by hand on an iPhone keyboard.', selection)
    assert.equal(part.status, 200)
    assert.equal(answer(part), "Let's meet on Monday.")
    assert.equal(model.requests.at(-1).request.messages.at(-1).content, selection)
    const pairs = '{"language":"cs","pairs":[{"id":"p0","heard":"set in","typed":"Vsetín","count":2}]}'
    await chat(shim.base, 'You decide whether a spelling fix a user made while dictating should be saved to their personal word list.', pairs)
    assert.equal(model.requests.at(-1).request.messages.at(-1).content, pairs)
    assert.equal(model.requests.at(-1).request.model, 'llama3.2:3b')
  })

  test('anything else is forwarded as the gateway wrote it, with the model name and key', async () => {
    const reply = await chat(shim.base, 'Suggest 2-3 concise alternative phrasings.', 'Selected: hi')
    assert.equal(answer(reply), 'something else')
    const sent = model.requests.at(-1)
    assert.equal(sent.authorization, 'Bearer secret-key')
    assert.equal(sent.request.model, 'llama3.2:3b')
    assert.equal(sent.request.messages[0].content, 'Suggest 2-3 concise alternative phrasings.')
  })
})

describe('voice editing when the model cannot be used', () => {
  test('a wrong API key is reported, and rule edits still work', async () => {
    const model = await startModelServer({ key: 'right-key', reply: () => 'x' })
    const shim = await startShim('base', { OW_LLM_BASE_URL: `${model.url}/v1`, OW_LLM_MODEL: 'llama3.2:3b', OW_LLM_API_KEY: 'wrong' })
    try {
      const editing = await editingHealth(shim)
      assert.equal(editing.modelReachable, false)
      assert.equal(editing.problem, 'unauthorized')
      const ruled = await chat(shim.base, EDIT, `Text: See you on Monday.${CURSOR}\nInstruction: Change Monday to Friday.`)
      assert.equal(answer(ruled), 'See you on Friday.')
      const judged = await chat(shim.base, EDIT, `Text: See you on Monday.${CURSOR}\nInstruction: Make it more formal.`)
      assert.equal(judged.status, 422)
    } finally {
      shim.stop()
      model.stop()
    }
  })

  test('a model the server does not have is reported', async () => {
    const model = await startModelServer({ models: ['mistral:7b'], reply: () => 'x' })
    const shim = await startShim('base', { OW_LLM_BASE_URL: `${model.url}/v1`, OW_LLM_MODEL: 'llama3.2:3b' })
    try {
      assert.equal((await editingHealth(shim)).problem, 'model_missing')
    } finally {
      shim.stop()
      model.stop()
    }
  })

  test('nothing listening at the address is reported', async () => {
    // A port that was just closed: nothing answers there.
    const closed = await startModelServer({ reply: () => 'x' })
    closed.stop()
    const shim = await startShim('base', { OW_LLM_BASE_URL: `${closed.url}/v1`, OW_LLM_MODEL: 'llama3.2:3b' })
    try {
      assert.equal((await editingHealth(shim)).problem, 'unreachable')
    } finally {
      shim.stop()
    }
  })

  test('an address without its path is completed (/api for Open WebUI)', async () => {
    const model = await startModelServer({ prefix: '/api', reply: () => 'FIND: on Monday\nREPLACE: on Thursday' })
    const shim = await startShim('base', { OW_LLM_BASE_URL: model.url, OW_LLM_MODEL: 'llama3.2:3b' })
    try {
      assert.equal((await editingHealth(shim)).modelReachable, true)
      const reply = await chat(shim.base, EDIT, `Text: ${PAGE}See you on Monday.${CURSOR}\nInstruction: Move it to the day after Wednesday.`)
      assert.equal(answer(reply), `${PAGE}See you on Thursday.`)
    } finally {
      shim.stop()
      model.stop()
    }
  })
})
