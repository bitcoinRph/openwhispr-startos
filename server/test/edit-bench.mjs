// Scores spoken edits against a running server, sent the way the Diction
// gateway sends them. Not part of `npm test`: it needs a model or a shim to
// talk to and takes minutes. The numbers in the README come from it.
//
//   node server/test/edit-bench.mjs <base url> <model> <stock|shim> [--set <name>] [--key <bearer token>]
//
//   stock  the gateway's own edit prompts, straight to a model server:
//          node server/test/edit-bench.mjs http://localhost:11434/v1 llama3.2:3b stock
//   shim   this package's edit route (rules first, then the configured model):
//          node server/test/edit-bench.mjs http://localhost:8081/llm/v1 x shim --key <token>
//
// Sets: dev (edit-cases.mjs, the default), heldout, heldout2, heldout3, heldout4.
import { cases as dev, passes } from './edit-cases.mjs'

const args = process.argv.slice(2)
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null)
const [base, model, prompts] = args
if (!base || !model || !['stock', 'shim'].includes(prompts)) {
  console.error('usage: edit-bench.mjs <base url> <model> <stock|shim> [--set <name>] [--key <token>]')
  process.exit(2)
}
const setName = option('--set') ?? 'dev'
const key = option('--key')
const set = setName === 'dev' ? dev : (await import(`./edit-cases-${setName}.mjs`)).cases

// The gateway gives an edit this long before it reports it as failed.
const BUDGET_MS = 20000
const GIVE_UP_MS = 45000
const CURSOR = '\u2038'
const PROMPTS = {
  stock: {
    cursor: `You are a text editor. The text contains ${CURSOR} marking where the user's cursor is. Apply the user's spoken instruction to that text. Return only the full modified text, without the ${CURSOR} marker, and nothing else.`,
    selected:
      "You are a text editor. Apply the user's spoken instruction to the selected portion of text. Return only the edited selection, nothing else.",
  },
  shim: { cursor: '[openwhispr:edit]', selected: '[openwhispr:edit-selected]' },
}

const rows = []
for (const t of set) {
  let user
  if (t.mode === 'cursor') user = `Text: ${t.before}${CURSOR}${t.after}\nInstruction: ${t.instruction}`
  else {
    user = `Text: ${t.selected}\nInstruction: ${t.instruction}`
    if (t.before || t.after) user += `\nContext before: ${t.before}\nContext after: ${t.after}`
  }
  const body = {
    model,
    messages: [
      { role: 'system', content: PROMPTS[prompts][t.mode] },
      { role: 'user', content: user },
    ],
    // as the gateway sizes it
    max_completion_tokens: Math.min(16384, Math.floor(Buffer.byteLength(user) / 2) + 4000),
    temperature: 0,
  }
  const started = Date.now()
  let out = null
  let failure = null
  let how = ''
  try {
    const response = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(GIVE_UP_MS),
    })
    how = response.headers.get('x-openwhispr-edit') ?? ''
    if (!response.ok) failure = `http ${response.status}`
    else {
      const reply = await response.json()
      out = (reply.choices?.[0]?.message?.content ?? '').replaceAll(CURSOR, '').trim()
      if (reply.choices?.[0]?.finish_reason === 'length') failure = 'cut off'
    }
  } catch (err) {
    failure = err.name === 'TimeoutError' ? 'timeout' : String(err.message)
  }
  const ms = Date.now() - started
  const right = !failure && passes(t, out)
  rows.push({ needsModel: Boolean(t.needsModel), ms, right, inTime: ms <= BUDGET_MS })
  const verdict = right && ms <= BUDGET_MS ? 'ok  ' : right ? 'SLOW' : 'FAIL'
  console.log(`${verdict} ${String(ms).padStart(6)} ms  ${t.id.padEnd(24)} ${how.padEnd(13)} ${failure ?? ''}`)
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0
const report = (name, keep) => {
  const part = rows.filter(keep)
  if (!part.length) return
  const right = part.filter((r) => r.right).length
  const inTime = part.filter((r) => r.right && r.inTime).length
  const times = part.map((r) => r.ms)
  console.log(
    `${name.padEnd(22)} right ${right}/${part.length}, right within 20 s ${inTime}/${part.length}, median ${median(times)} ms, slowest ${Math.max(...times)} ms`,
  )
}
console.log(`\n${prompts}, set ${setName}`)
report('name their change', (r) => !r.needsModel)
report('need judgement', (r) => r.needsModel)
report('all', () => true)
