import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { directCodex } from '../scripts/codex-direct.mjs'

// A local JSONL peer exercises exec and resume without starting a vendor CLI.
const fixture = `
const fs = require('node:fs')
const path = require('node:path')
const args = process.argv.slice(2)
const home = process.env.CODEX_HOME
if (args.join(' ') === 'debug models --bundled') {
  if (process.env.DSH_CODEX_PROVIDER_TOKEN) process.exit(3)
  console.log(JSON.stringify({ models: [{ slug: 'gpt-6.2-sol', base_instructions: 'fixture' }] }))
  process.exit(0)
}
const config = fs.readFileSync(path.join(home, 'config.toml'), 'utf8')
const prompt = fs.readFileSync(0, 'utf8')
const event = message => console.log(JSON.stringify(message))
const token = process.env.DSH_CODEX_PROVIDER_TOKEN
if (!token || process.env.OPENAI_API_KEY || process.env.PACKY_CODE_API_KEY || config.includes(token)
  || home !== process.env.HOME || args.includes(token) || !config.includes('approval_policy = "on-request"')
  || !config.includes('request_max_retries = 0') || !config.includes('stream_max_retries = 0')
  || args[0] !== 'exec' || !args.includes('--json')) process.exit(2)
const coding = prompt === 'coding'
const sandbox = coding ? 'workspace-write' : 'read-only'
const effort = coding ? 'high' : 'low'
if (args[args.indexOf('--sandbox') + 1] !== sandbox || args.includes('--ephemeral') !== coding
  || !config.includes('model_reasoning_effort = "' + effort + '"')
  || !config.includes('sandbox_mode = "' + sandbox + '"')) process.exit(4)
if (args.includes('resume')) {
  if (args[args.indexOf('resume') + 1] !== 'thread-one' || !fs.existsSync(path.join(home, 'marker'))) process.exit(3)
} else {
  fs.writeFileSync(path.join(home, 'marker'), 'started')
  fs.writeFileSync('cli-home', home)
}
event({type:'thread.started',thread_id: 'thread-one'})
if (prompt === 'timeout') {
  event({type:'error',message:'HTTP 403 temporary notification ' + token})
  setInterval(() => {}, 10_000)
  return
}
if (coding) event({type:'error',message:'temporary failure ' + token})
if (prompt === 'first') event({type:'item.completed',item:{type:'agent_message',text:'ok'}})
else {
  event({type:'item.started',item:{type:'command_execution'}})
  event({type:'item.completed',item:{type:'command_execution',status:'completed',exit_code:0,aggregated_output:'fixture'}})
  if (prompt === 'fail') {
    event({type:'turn.failed',error:{message:'unexpected status 403 Forbidden: 请使用标准 Codex 客户端 ' + token}})
    process.exitCode = 1
  } else event({type:'item.completed',item:{type:'agent_message',text:'read'}})
}
if (!process.exitCode) event({type:'turn.completed'})
`

test('a local deadline after a CLI notice does not count as a gateway refusal', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'codex-direct-timeout-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const binary = join(cwd, 'codex.js')
  await writeFile(binary, fixture)
  const report = {}
  const cli = await directCodex({ binary, key: 'fixture-only-token', model: 'gpt-6.2-sol',
    contextWindow: 1050000, cwd, timeoutMs: 1000, report })
  try {
    await assert.rejects(cli.turn('timeout'), /timed out/)
    assert.deepEqual(report, { notices: 1, outcome: 'timeout' })
  } finally { await cli.close() }
})

for (const failure of [false, true]) test('direct Codex comparison isolates credentials and verifies the resumed command' + (failure ? ' before a policy refusal' : ''), async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'codex-direct-fixture-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const binary = join(cwd, 'codex.js')
  await writeFile(binary, fixture)
  const report = {}
  const key = 'fixture-only-token'
  const cli = await directCodex({ binary, key, model: 'gpt-6.2-sol', contextWindow: 1050000, cwd, code: 'fixture', report })
  try {
    assert.equal(await cli.turn('first'), 'ok')
    if (failure) {
      await assert.rejects(cli.turn('fail'), /CLI turn failed/)
      assert.deepEqual(report.failure, { status: 403, policy: true })
    } else assert.equal(await cli.turn('second'), 'read')
    assert.equal(report.read, true)
    assert.equal(report.exit, 0)
    assert.ok(!JSON.stringify(report).includes(key))
  } finally { await cli.close() }
  assert.equal(existsSync(await readFile(join(cwd, 'cli-home'), 'utf8')), false)
})

test('Sol comparison sets High, enables only workspace writes and uses a fresh non-resumable thread', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'codex-direct-coding-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const binary = join(cwd, 'codex.js')
  await writeFile(binary, fixture)
  const events = []
  const options = {
    binary, key: 'fixture-only-token', model: 'gpt-6.2-sol', contextWindow: 1050000,
    cwd, report: {}, effort: 'high', sandbox: 'workspace-write', ephemeral: true,
    observeItem: (type, item) => events.push([type, item.type]),
  }
  for (const update of [{ effort: 'unsafe-value' }, { sandbox: 'danger-full-access' }]) {
    await assert.rejects(directCodex({ ...options, ...update }), /Invalid Codex comparison/)
  }
  const cli = await directCodex(options)
  try {
    assert.equal(await cli.turn('coding'), 'read')
    assert.equal(options.report.notices, 1)
    assert.equal(options.report.failure, undefined)
    assert.ok(!JSON.stringify(options.report).includes(options.key))
    assert.ok(events.some(([type, item]) => type === 'item.completed' && item === 'command_execution'))
    await assert.rejects(cli.turn('again'), /ephemeral/)
  } finally { await cli.close() }
})
