#!/usr/bin/env node
// Stand-in for whisper-server / parakeet-server in the shim tests. Takes the
// same command line, answers GET / and POST /inference, and appends what it
// saw (start-up arguments, each request's form fields, aborted requests) to
// the JSON-lines file named by FAKE_ENGINE_LOG.
import fs from 'node:fs'
import http from 'node:http'

const args = process.argv.slice(2)
const port = Number(args[args.indexOf('--port') + 1])
const record = (entry) =>
  fs.appendFileSync(process.env.FAKE_ENGINE_LOG, JSON.stringify(entry) + '\n')

record({
  event: 'start',
  args,
  spin: process.env.GOMP_SPINCOUNT ?? null,
})

function formFields(body, contentType) {
  const boundary = '--' + /boundary=(.+)$/.exec(contentType)[1]
  const fields = {}
  for (const part of body.toString('latin1').split(boundary)) {
    const name = /name="([^"]+)"/.exec(part)
    if (!name) continue
    const value = part.slice(part.indexOf('\r\n\r\n') + 4, -2)
    fields[name[1]] = name[1] === 'file' ? `${value.length} bytes` : value
  }
  return fields
}

http
  .createServer((req, res) => {
    if (req.method !== 'POST') return res.end('fake-engine')
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      const fields = formFields(Buffer.concat(chunks), req.headers['content-type'])
      record({ event: 'request', fields })
      res.on('close', () => {
        if (!res.writableFinished) record({ event: 'aborted' })
      })
      // A prompt of "slow" holds the reply so a test can hang up first,
      // "wait:<ms>:<text>" holds it for that long, and a prompt starting with
      // "say:" sets the transcript. "die-once" kills the engine the first
      // time it is seen, the way a crash would, and answers after that.
      const prompt = fields.prompt ?? ''
      if (prompt === 'die-once' && !fs.readFileSync(process.env.FAKE_ENGINE_LOG, 'utf8').includes('"died"')) {
        record({ event: 'died' })
        process.exit(1)
      }
      const wait = /^wait:(\d+):(.*)$/.exec(prompt)
      const delay = prompt === 'slow' ? 5000 : wait ? Number(wait[1]) : 0
      const text = wait ? wait[2] : prompt.startsWith('say:') ? prompt.slice(4) : 'fake transcript'
      setTimeout(() => {
        if (res.destroyed) return
        record({ event: 'reply', text })
        if (fields.response_format === 'text') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(text)
        } else if (fields.response_format === 'verbose_json') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ language: 'english', text, segments: [{ id: 0, text }] }))
        } else if (fields.response_format === 'srt') {
          res.writeHead(200, { 'Content-Type': 'application/x-subrip' })
          res.end('1\n00:00:00,000 --> 00:00:01,000\nfake transcript\n')
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ text }))
        }
      }, delay)
    })
  })
  .listen(port, '127.0.0.1')
