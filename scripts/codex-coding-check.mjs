#!/usr/bin/env node
/** A paired coding benchmark on the same official binary. Each pair consumes live quota.
 * node scripts/codex-coding-check.mjs --model gpt-6.2-sol --rounds 10
 * Requires macOS sandbox-exec for independent, read-only validation of the edited module.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_API_HOST, DEFAULT_STATUS_HOST, PACKYCODE_MODELS, createGroupReader } from '../lib/index.js'
import { locateCodex, openCodexSession } from '../src/codex-app-server.js'
import { directCodex } from './codex-direct.mjs'
import { createServerPair } from './codex-pair.mjs'
import { readStoredKey } from './stored-key.mjs'

const modelIndex = process.argv.indexOf('--model')
const model = modelIndex === -1 ? 'gpt-6.2-sol' : process.argv[modelIndex + 1]
if (!['gpt-6.2-sol', 'gpt-6.3-astra'].includes(model)) throw new Error('Choose GPT-6.2 Sol or GPT-6.3 Astra.')
const effort = 'high'
const contextWindow = PACKYCODE_MODELS.find(m => m.id === model).contextWindow
const sandbox = 'workspace-write'
const serviceTier = 'default'
const timeoutMs = 180_000
const file = 'stock.mjs'
const suite = 'stock.test.mjs'
const source = 'export function total(movements) {\n  return movements.at(-1) ?? 0\n}\n'
const tests = `import {test} from 'node:test'
import assert from 'node:assert/strict'
import {total} from './stock.mjs'
test('incoming and outgoing', () => assert.equal(total([8,-3,2]),7))
test('empty batch', () => assert.equal(total([]),0))
test('negative balance', () => assert.equal(total([1,-2,-3]),-4))
`
const prompt = '请修复本目录的库存累计错误。先读取 stock.mjs 与 stock.test.mjs，运行 node --test 复现失败，再用 apply_patch 只修改 stock.mjs，保留导出接口。total 应累加所有带符号的变动，空数组返回 0，不改变输入。最后再执行 node --test 确认通过。不要改测试、联网或安装依赖，简短回复根因和测试结果。'

async function verify(cwd) {
  const safe = async name => {
    const stat = await lstat(join(cwd, name))
    return stat.isFile() && stat.size < 65_536
  }
  if (!await safe(file) || !await safe(suite)) return false
  if (await readFile(join(cwd, suite), 'utf8') !== tests || await readFile(join(cwd, file), 'utf8') === source) return false
  const checker = `import {total} from './stock.mjs'
import assert from 'node:assert/strict'
for (const arr of [[],[2],[8,-3,2],[1,-2,-3],[2,-2],[91,0,-90,-2],[1.5,-0.5]]) {
  assert.equal(total(Object.freeze(arr)),arr.reduce((a,b)=>a+b,0))
}
console.log('verified')`
  const child = spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny network*)(deny file-write*)(deny process-fork)',
    process.execPath, '--permission', '--allow-fs-read=' + cwd, '--no-addons', '--input-type=module', '-'],
  { cwd, env: { HOME: cwd, PATH: '/usr/bin:/bin' }, input: checker, encoding: 'utf8', timeout: 8000, maxBuffer: 32768 })
  return child.status === 0 && child.stdout.trim() === 'verified'
}

async function trial(route, pair, spec) {
  const { cwd, key } = spec
  const started = Date.now()
  const report = { pair, route, model, effort, version: spec.version, start: new Date(started).toISOString(),
    commands: 0, edits: 0, red: false, green: false, finished: false, verified: false }
  const observed = {}
  function itemEvent(type, item) {
    if (!item) return
    const completed = type === 'item.completed' || type === 'item/completed'
    const command = item.type === 'command_execution' || item.type === 'commandExecution'
    if (command && (type === 'item.started' || type === 'item/started')) report.toolStarted = true
    if (!completed) return
    if (item.type === 'fileChange' || item.type === 'file_change') {
      if (item.status === 'completed' || item.status === 'succeeded') report.edits++
    }
    if (!command) return
    report.commands++
    const exit = item.exit_code ?? item.exitCode
    if (/\bnode\s+--test\b/u.test(item.command ?? '')) {
      if (exit === 1 && !report.edits) report.red = true
      if (exit === 0 && report.red) report.green = true
    }
  }
  let cli, signal
  try {
    if (route === 'exec') {
      cli = await directCodex({ ...spec, report: observed, sandbox, effort, ephemeral: true, timeoutMs, observeItem: itemEvent })
      report.finished = !!(await cli.turn(prompt)).trim()
    } else {
      signal = AbortSignal.timeout(timeoutMs)
      const launch = createServerPair({ ...spec, prompts: [prompt] }).measure(observed)
      cli = await openCodexSession({ binary: spec.binary, apiKey: key, model, contextWindow, cwd, tools: true,
        sandbox, signal, effort, serviceTier, observeFailure: facts => { observed.failure = facts } }, launch)
      let answered = false
      await cli.prompt([{ type: 'text', text: prompt }], {
        signal, effort, serviceTier, respond: () => ({ decision: 'decline' }),
        notify(method, params) {
          itemEvent(method, params.item)
          if (method === 'item/completed' && params.item?.type === 'agentMessage' && params.item.phase !== 'commentary' && params.item.text?.trim()) answered = true
        },
      })
      report.finished = answered
    }
  } catch {
    if (!observed.failure) report.problem = observed.outcome ?? (signal?.aborted ? 'timeout' : 'local-or-transport')
  } finally { await cli?.close() }
  if (observed.failure) report.failure = observed.failure
  if (observed.notices) report.notices = observed.notices
  if (observed.cli) {
    const m = observed.cli
    report.inputChecked = m.inputs && m.thread && m.turns === 1 && m.credential && m.config && m.environment && m.launch
    report.retryNotices = m.retries
    report.approvals = m.approvals
    if (m.retryEvents) report.retryEvents = m.retryEvents
  }
  report.verified = await verify(cwd).catch(() => false)
  report.ok = report.finished && !report.failure && report.verified && report.red && report.green && report.inputChecked !== false
  report.seconds = Math.round((Date.now() - started) / 100) / 10
  console.log(JSON.stringify(report))
  return report
}

const idx = process.argv.indexOf('--rounds')
const rounds = idx === -1 ? 1 : Number(process.argv[idx+1])
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 10) throw new Error('Choose one to ten rounds.')
if (process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec')) throw new Error('macOS sandbox-exec required.')
const binary = locateCodex()
const version = /^codex-cli ([0-9.]+)$/u.exec(spawnSync(binary, ['--version'], { encoding: 'utf8', timeout: 8000 }).stdout?.trim())?.[1]
if (!version) throw new Error('Codex CLI version unavailable.')
const key = await readStoredKey()
const groups = createGroupReader({ listKeys: async () => [{ id: 'coding', key, disabled: false }],
  getHosts: () => ({ apiHost: DEFAULT_API_HOST, statusHost: DEFAULT_STATUS_HOST }), timeoutMs: 15000 })
const reading = (await groups.read()).keys[0]
if (!reading.groups?.includes('codex') || reading.groups.includes('azure-officially') || !reading.coverage?.[model]) {
  throw new Error('The selected model requires verified codex coverage on the active plugin key.')
}
for (let pair = 1; pair <= rounds; pair++) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-codex-comparison-')))
  const cwd = join(root, 'project')
  try {
    for (const route of (pair % 2 ? ['exec', 'app-server'] : ['app-server', 'exec'])) {
      await mkdir(cwd, { mode: 0o700 })
      await writeFile(join(cwd, file), source, { mode: 0o600, flag: 'wx' })
      await writeFile(join(cwd, suite), tests, { mode: 0o400, flag: 'wx' })
      const report = await trial(route, pair, { cwd, binary, version, model, contextWindow, key })
      if (!report.ok) process.exitCode = 1
      if ([401,402,429].includes(report.failure?.status)) throw new Error('Stopped on authentication, quota or rate limit.')
      await rm(cwd, { recursive: true, force: true })
    }
  } finally { await rm(root, { recursive: true, force: true }) }
}
