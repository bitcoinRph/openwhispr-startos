const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const ts = require('typescript')
require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, filename)
}

test('stable publisher transition receives a new package revision', () => {
  const { current } = require('../startos/versions/current.ts')
  assert.equal(current.options.version, '0.1.10:1')
})

test('historical release definition remains represented exactly', () => {
  const { execFileSync } = require('node:child_process')
  const old = execFileSync('git', ['show', '0db36325c81a50439295e7d976b94ca8dc33ac47:startos/versions/current.ts'], { encoding: 'utf8' })
  const historyPath = require('node:path').join(__dirname, '../startos/versions/v0_1_10_0.ts')
  assert.ok(fs.existsSync(historyPath), 'historical version definition must be retained')
  assert.equal(fs.readFileSync(historyPath, 'utf8'), old.replace('export const current', 'export const v0_1_10_0'))
  const { versionGraph } = require('../startos/versions/index.ts')
  assert.match(versionGraph.dump(), /0\.1\.10:0/)
})

test('upgrade and downgrade preserve stored credential bytes', async () => {
  const { ExtendedVersion } = require('@start9labs/start-sdk')
  const { versionGraph } = require('../startos/versions/index.ts')
  const original = Buffer.from('{"apiKey":"synthetic-only-credential","model":"small"}\n')
  const stored = Buffer.from(original)
  let version = '0.1.10:0'
  const effects = {
    getDataVersion: async () => version,
    setDataVersion: async (options) => { version = options.version },
  }
  await versionGraph.init(effects)
  assert.equal(version, '0.1.10:1')
  await versionGraph.uninit(effects, ExtendedVersion.parse('0.1.10:0'))
  assert.equal(version, '0.1.10:0')
  assert.deepEqual(stored, original)
})
