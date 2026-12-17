#!/usr/bin/env node
/**
 * Two real turns through the built adapter with the selected plugin key, no DSH process or profile writes.
 * --compare includes a direct codex exec + resume. --with-native also runs the same stdio client
 * outside DSH and pi-ai. --server-pair runs just the two app-server paths with a shared
 * read-only fixture and in-memory comparison. --with-edit checks one applied diff in the
 * plugin's disposable workspace. Each arm spends quota. --rounds N rotates order.
 */
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BlockAssembler, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { Context } from '@deepseek-ai/cordis'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import {
  CODEX_TOOL, createCodexBridge, createCodexTransport, createGroupReader, createKeyChooser, createRouteAdapter,
  DEFAULT_API_HOST, DEFAULT_STATUS_HOST, isGptResponsesModel, PACKYCODE_MODEL_IDS, PACKYCODE_MODELS, PackyCodeKeyRing,
} from '../lib/index.js'
import { locateCodex, openCodexSession } from '../src/codex-app-server.js'
import { directCodex } from './codex-direct.mjs'
import { createServerPair } from './codex-pair.mjs'
import { readStoredKey } from './stored-key.mjs'

function option(name) {
  const index = process.argv.indexOf(name)
  if (index === -1) return
  const value = process.argv[index + 1]
  if (!value || value.startsWith('--')) throw new Error('Missing value for ' + name)
  return value
}

const model = option('--model') ?? 'gpt-6.2-sol'
if (!PACKYCODE_MODEL_IDS.includes(model) || !isGptResponsesModel(model)) throw new Error('Choose a catalog GPT model.')
const compare = process.argv.includes('--compare')
const native = process.argv.includes('--with-native')
const pairOnly = process.argv.includes('--server-pair')
const withEdit = process.argv.includes('--with-edit')
if (withEdit && (compare || native || pairOnly)) throw new Error('--with-edit runs on the plugin route only.')
if (pairOnly && (compare || native)) throw new Error('Use --server-pair on its own with --rounds N.')
if (native && !compare) throw new Error('--with-native requires --compare.')
const rounds = Number(option('--rounds') ?? 1)
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 10) throw new Error('Choose 1 to 10 rounds.')
const binary = locateCodex()
if (!binary) throw new Error('No local Codex CLI.')
const wrapper = binary.endsWith('.js')
const versionText = execFileSync(wrapper ? process.execPath : binary, wrapper ? [binary, '--version'] : ['--version'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 })
const version = /^codex-cli ([0-9.]+)$/u.exec(versionText.trim())?.[1]
if (!version) throw new Error('Cannot check Codex CLI version.')
const contextWindow = PACKYCODE_MODELS.find(m => m.id === model).contextWindow
const key = await readStoredKey({ label: option('--key-label') })
let record
const ring = new PackyCodeKeyRing({
  readRecord: async () => record,
  modifyRecord: async (_id, update) => { record = await update(record) ?? record; return record },
})
await ring.add(key, 'live check')
const groups = createGroupReader({ listKeys: () => ring.secrets(), getHosts: () => ({ apiHost: DEFAULT_API_HOST, statusHost: DEFAULT_STATUS_HOST }) })
const reading = (await groups.read()).keys[0]
if (!reading.groups?.includes('codex') || reading.groups.includes('azure-officially') || reading.coverage?.[model] !== true) {
  throw new Error('Need a confirmed codex key covering this model without another GPT group.')
}
const keys = createKeyChooser({ ring, groups })

/** Isolate the vendor process and its stdio wrapper from the adapter, tool display and DSH history. */
async function nativeTrial({ cwd, code, report, launch }, check) {
  const signal = AbortSignal.timeout(240_000)
  const spec = {
    binary, apiKey: key, model, contextWindow, cwd, signal, effort: 'low', serviceTier: 'default',
    tools: true, sandbox: 'read-only', observeFailure: facts => { report.failure = facts },
  }
  const cli = await openCodexSession(spec, launch)
  try {
    await check(async text => {
      let answer = ''
      await cli.prompt([{ type: 'text', text }], {
        signal, effort: spec.effort, serviceTier: spec.serviceTier,
        respond: () => ({ decision: 'decline' }),
        notify(method, { item }) {
          if (method === 'item/started' && item?.type === 'commandExecution') report.started = true
          if (method !== 'item/completed') return
          if (item.type === 'commandExecution' && item.exitCode === 0 && item.aggregatedOutput?.includes(code)) report.read = true
          if (item.type === 'agentMessage' && item.phase !== 'commentary') answer = item.text
        },
      })
      return answer
    })
  } finally { await cli.close() }
}

async function pluginTrial({ cwd, code, report, launch }, check) {
  const sessionId = randomUUID()
  const ctx = new Context()
  const session = { id: sessionId, header: { cwd }, append() { return { seq: 1 } } }
  const agent = { session, ctx }
  ctx.provide('systemPrompt', { tools() {}, section() {}, getSectionOrder: () => 1 })
  ctx.provide('agents', { currentInitiator: () => agent })
  const tools = new ToolRuntime(ctx, { mode: 'native' })
  const services = {
    sandboxPolicy: { resolve: () => ({ mode: withEdit ? 'workspace-write' : 'read-only' }) },
    approval: { request: async () => 'rejected' },
  }
  const bridge = createCodexBridge({ serviceFor: (_, name) => services[name] })
  const codex = createCodexTransport({
    launch,
    binary: () => ({ path: binary, version }),
    observeFailure: facts => { report.failure = facts },
    access: request => bridge.access(agent, request),
  })
  try {
    let definition
    agent.ctx = { tools: { register(tool) { definition = tool; return tools.register(tool) } } }
    bridge.attach(agent)
    if (definition?.name !== CODEX_TOOL) throw new Error('Missing Codex activity tool.')
    const adapter = createRouteAdapter({ ring, keys, codex, resolveWorkingDirectory: () => cwd })
    const prepared = await adapter.prepareCall('packycode', model)
    const messages = []
    async function turn(text) {
      messages.push(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      const signal = AbortSignal.timeout(120_000)
      for (let step = 0; step < 8; step++) {
        if (launch) report.steps = (report.steps ?? 0) + 1
        const builder = new BlockAssembler()
        const options = { provider: 'packycode', model, sessionId, messages, tools: [definition], reasoningEffort: 'low', signal }
        for await (const chunk of prepared.stream(options)) {
          builder.push(chunk)
          if (chunk.type === 'reasoning-delta' && chunk.text?.includes('Codex CLI ·')) report.started = true
        }
        if (builder.finish?.kind === 'error') throw new Error(builder.finish.failure?.message)
        messages.push(builder.message({ kind: 'model', provider: 'packycode', model, replayState: builder.replayState }))
        if (builder.finish?.kind === 'stop') return builder.blocks().filter(b => b.type === 'text').map(b => b.text).join('')
        const call = builder.blocks().find(b => b.type === 'tool-call')
        if (!call || call.name !== CODEX_TOOL) throw new Error('Unexpected Codex step.')
        const args = JSON.parse(call.arguments)
        if (launch) report.receipts = (report.receipts ?? 0) + 1
        const result = await tools.execute({ agent, signal, name: call.name, callId: call.id, arguments: args })
        if (result.isError) throw new Error('DSH could not display the Codex action.')
        if (result.meta?.kind !== 'codex-activity' || JSON.stringify(result).includes(key)) throw new Error('Invalid Codex receipt.')
        if (args.activity === 'commandExecution' && result.meta.exitCode === 0
          && result.content.some(block => block.text?.includes(code) && block.text.includes('exit 0'))) {
          report.read = true
        }
        if (args.activity === 'fileChange' && result.meta.status === 'completed') {
          const card = definition.presentResult(args, result)
          report.diff = card?.card === 'diff' && card.diffs.some(diff =>
            diff.path.endsWith('measurement.txt') && diff.oldText?.includes(code) && diff.newText?.includes('verified-' + code))
        }
        messages.push(createToolResultMessage({ callId: call.id, content: result.content, isError: false }))
      }
      throw new Error('Too many Codex steps.')
    }
    await check(turn)
  } finally {
    bridge.close()
    await codex.close()
    await ctx.fiber.dispose()
  }
}

/** Fresh thread per arm. Only paired app-servers share the immutable test workspace. */
async function trial(route, pair, note, code, prompts, shared) {
  const cwd = shared?.cwd ?? await realpath(await mkdtemp(join(tmpdir(), 'packy-codex-check-')))
  const report = { pair, route, model, version, time: new Date().toISOString(), first: false, started: false, read: false, ok: false }
  const check = async turn => {
    const first = await turn(prompts[0])
    if (!first.includes(note)) throw new Error('First answer mismatch.')
    report.first = true
    const second = await turn(prompts[1])
    report.recall = second.includes(note)
    report.measurement = second.includes(code)
    if (!report.read || !report.recall || !report.measurement) throw new Error('The read, tool receipt or two-turn recall did not match.')
    if (withEdit) {
      await turn('Use apply_patch to prefix the single line of measurement.txt with verified-. Keep the value unchanged and make no other edits.')
      report.file = (await readFile(join(cwd, 'measurement.txt'), 'utf8')).trim() === 'verified-' + code
      if (!report.diff || !report.file) throw new Error('Applied diff and final file did not match.')
    }
    report.ok = true
  }
  try {
    if (!shared) await writeFile(join(cwd, 'measurement.txt'), code + '\n', { mode: 0o600 })
    const spec = { cwd, report, binary, code, key, model, contextWindow, launch: shared?.measure(report) }
    if (route === 'exec') {
      const cli = await directCodex(spec)
      try { await check(cli.turn) } finally { await cli.close() }
    } else if (route === 'native') await nativeTrial(spec, check)
    else await pluginTrial(spec, check)
  } catch (error) {
    if (!report.failure) {
      report.reason = /mismatch|did not match/u.test(error.message) ? 'validation' : 'transport'
      if (!compare && !pairOnly) console.error(String(error.message).replaceAll(key, '[redacted]').slice(0, 240))
    }
  } finally {
    if (!shared) await rm(cwd, { recursive: true, force: true })
  }
  if (report.read) report.started = true
  report.seconds = Math.round((Date.now() - Date.parse(report.time)) / 100) / 10
  console.log(JSON.stringify(report))
  return report
}

const routes = pairOnly ? ['native', 'plugin'] : compare ? (native ? ['exec', 'native', 'plugin'] : ['exec', 'plugin']) : ['plugin']
for (let pair = 1; pair <= rounds; pair++) {
  const note = randomBytes(6).toString('hex')
  const code = randomBytes(6).toString('hex')
  const prompts = [
    'Remember my order ID ' + note + ' for this conversation. Reply with the ID only. Do not use tools.',
    'Run cat measurement.txt in the current workspace. Return the order ID from my previous message and the measurement, separated by a slash.',
  ]
  const cwd = pairOnly ? await realpath(await mkdtemp(join(tmpdir(), 'packy-codex-pair-'))) : undefined
  try {
    const shared = cwd && { cwd, ...createServerPair({ key, binary, cwd, model, contextWindow, prompts }) }
    if (cwd) await writeFile(join(cwd, 'measurement.txt'), code + '\n', { mode: 0o400 })
    for (const route of routes) {
      const report = await trial(route, pair, note, code, prompts, shared)
      if (!report.ok) process.exitCode = 1
      if ([401, 402, 429].includes(report.failure?.status)) throw new Error('Aborting comparison due to authentication, quota or rate limit.')
      if (cwd && ((await readdir(cwd)).length !== 1 || await readFile(join(cwd, 'measurement.txt'), 'utf8') !== code + '\n')) {
        throw new Error('The shared fixture changed during a read-only comparison.')
      }
    }
    if (shared) {
      const comparison = shared.compare()
      if (!comparison.prefixEqual || !comparison.settingsEqual || !comparison.sameLength) process.exitCode = 1
      console.log(JSON.stringify({ pair, comparison }))
    }
  } finally {
    if (cwd) await rm(cwd, { recursive: true, force: true })
  }
  routes.push(routes.shift())
}
