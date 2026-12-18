#!/usr/bin/env node
/** Paid Codex check (Sol Low by default) using only the plugin's stored key.
 * node scripts/codex-steer-live.mjs [--rounds 1..10] [--read-first] [--control]
 *   [--model gpt-6.2-sol|gpt-6.3-astra] [--effort low|high]
 * Each trial uses a disposable workspace, five sequential commands, three
 * in-flight additions and a queued follow-up. Never print prompts or raw errors.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BlockAssembler, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  CODEX_TOOL, createCodexBridge, createCodexTransport, createGroupReader, createKeyChooser,
  createRouteAdapter, DEFAULT_API_HOST, DEFAULT_STATUS_HOST, isGptResponsesModel, PackyCodeKeyRing,
} from '../lib/index.js'
import { createCodexCliManager } from '../src/codex-install.js'
import { readStoredKey } from './stored-key.mjs'

function option(name, fallback) {
  const index = process.argv.indexOf(name)
  return index === -1 ? fallback : process.argv[index + 1]
}
const rounds = Number(option('--rounds', 1))
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 10) throw Error('Choose 1 to 10 rounds.')
const model = option('--model', 'gpt-6.2-sol')
const effort = option('--effort', 'low')
if (!isGptResponsesModel(model) || !['low', 'high'].includes(effort)) throw Error('Choose a catalog GPT model and low or high effort.')
const control = process.argv.includes('--control')
const token = () => randomBytes(5).toString('hex')
const user = text => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
const manager = createCodexCliManager()

async function trial(keys, ring, round) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'dsh-sol-steer-')))
  const sessionId = randomUUID()
  const inbox = { nextStep: [], nextTurn: [] }
  const writable = round % 2 === (process.argv.includes('--read-first') ? 0 : 1)
  const mode = writable ? 'workspace-write' : 'read-only'
  const batch = token(), queued = token(), notes = Array.from({ length: control ? 0 : 3 }, token)
  const files = Array.from({ length: 5 }, token)
  const report = { round, model, mode, control, effort, receipts: 0, submitted: 0, order: [], passed: false }
  const start = Date.now()
  let tool
  const agent = { session: { id: sessionId }, inbox, ctx: { tools: { register(def) { tool = def; return () => {} } } } }
  const services = { sandboxPolicy: { resolve: () => ({ mode }) }, approval: { request: () => 'rejected' } }
  const bridge = createCodexBridge({ serviceFor: (_, name) => services[name] })
  const codex = createCodexTransport({
    binary: manager.binary, access: request => bridge.access(agent, request),
    groupsFor: key => keys.groupsOf(keys.idOf(key)),
  })
  const messages = []
  let signal
  const adapter = createRouteAdapter({ ring, keys, codex, resolveWorkingDirectory: () => cwd, getGptContextWindow: () => '400k' })
  async function send(message, steer) {
    // A slow main task must not consume the queued follow-up's timeout.
    signal = AbortSignal.timeout(240_000)
    const call = await adapter.prepareCall('packycode', model)
    messages.push(message)
    for (let step = 0; step < 24; step++) {
      messages.push(...inbox.nextStep.splice(0))
      const builder = new BlockAssembler()
      for await (const chunk of call.stream({ provider: 'packycode', model, sessionId, messages,
        tools: [tool], signal, reasoningEffort: effort })) {
        builder.push(chunk)
        if (steer && chunk.type === 'reasoning-delta' && chunk.text?.includes('Codex CLI ·')
          && chunk.text.includes('verify.mjs')) {
          if (!inbox.nextTurn.length) {
            inbox.nextTurn.push(user('不调用工具，只列出上一轮的初始批号和所有补充号，再列出排队号 ' + queued + '。'))
          }
          if (report.submitted >= notes.length) continue
          inbox.nextStep.push(user('补充号 ' + notes[report.submitted++] + '，请将它加入最后的报告。继续原顺序，已完成的命令不要重复。'))
          codex.wakeForSteering(sessionId)
        }
      }
      if (builder.finish.kind === 'error') {
        const failure = builder.finish.failure?.message ?? ''
        report.unknown = failure.includes('未确认补充消息')
        report.stopped = failure.includes('已停止自动重试')
        throw Error('step failed')
      }
      messages.push(builder.message({ kind: 'model', provider: 'packycode', model, replayState: builder.replayState }))
      const action = builder.blocks().find(b => b.type === 'tool-call')
      if (!action) {
        if (inbox.nextStep.length) continue
        await codex.endTurn(sessionId)
        return builder.blocks().filter(b => b.type === 'text').map(b => b.text).join('')
      }
      if (action.name !== CODEX_TOOL) throw Error('Unexpected tool')
      const args = JSON.parse(action.arguments)
      const result = await tool.execute(args, { callId: action.id, agent, signal })
      report.receipts++
      for (const [index, marker] of files.entries()) {
        const occurrences = result.text.split(marker).length - 1
        for (let n = 0; n < occurrences; n++) report.order.push(index + 1)
      }
      messages.push(createToolResultMessage({ callId: action.id, content: tool.output.render(args, result), isError: false }))
    }
    throw Error('Too many steps')
  }
  try {
    bridge.attach(agent)
    report.cli = (await manager.binary()).version
    // A second execution is observable even if a UI coalesces duplicate results.
    const script = [
      "import { readFileSync, appendFileSync } from 'node:fs'",
      'const index = Number(process.argv[2])',
      "if (!Number.isInteger(index) || index < 1 || index > 5) throw Error('invalid index')",
      ...(writable ? ["appendFileSync('executions.log', String(index) + '\\n')"] : []),
      'await new Promise(resolve => setTimeout(resolve, 650))',
      "console.log(readFileSync('part-' + index + '.txt', 'utf8'))",
    ].join('\n')
    await writeFile(join(cwd, 'verify.mjs'), script, { mode: 0o400 })
    for (const [i, value] of files.entries()) await writeFile(join(cwd, 'part-' + (i + 1) + '.txt'), value, { mode: 0o400 })
    const answer = await send(user('请核对本目录的 5 个库存分片。初始批号 ' + batch
      + '。按顺序调用五次独立的 exec_command，每次只运行 node verify.mjs N，N 从 1 到 5，等上一条完成再执行下一条。'
      + (writable ? '脚本会自动追加执行记录。' : '脚本只读取分片。')
      + '不要合并、并行、重试或执行其他命令，不联网。最后列出初始批号、每个分片输出和途中收到的全部补充号。'), true)
    const matches = (text, values) => values.filter(value => text.includes(value)).length
    report.first = { batch: answer.includes(batch), files: matches(answer, files), notes: matches(answer, notes), early: answer.includes(queued) }
    if (inbox.nextTurn.length) {
      const next = await send(inbox.nextTurn.shift(), false)
      report.next = { batch: next.includes(batch), notes: matches(next, notes), queued: next.includes(queued) }
    }
    report.processes = codex.stats().opened
  } catch {
    report.failed = true
    if (signal?.aborted) report.timeout = report.first ? 'follow-up' : 'task'
  } finally {
    const events = codex.events(sessionId)
    report.confirmed = events.filter(e => e.kind === 'steering').reduce((sum, e) => sum + e.confirmed, 0)
    report.incidents = events.filter(e => e.kind !== 'steering')
    await codex.close()
    bridge.close()
    if (writable) {
      const log = await readFile(join(cwd, 'executions.log'), 'utf8').catch(() => '')
      report.executions = log.trim().split('\n').filter(v => /^[1-5]$/u.test(v)).map(Number)
      report.auditOk = log === '1\n2\n3\n4\n5\n'
    }
    await rm(cwd, { recursive: true, force: true })
    report.seconds = Math.round((Date.now() - start) / 1000)
  }
  report.passed = !!(!report.failed && report.processes === 1 && report.submitted === notes.length && report.confirmed === notes.length
    && report.receipts === 5 && report.order.join() === '1,2,3,4,5' && (!writable || report.auditOk)
    && report.first?.batch && !report.first.early && report.first.notes === notes.length && report.first.files === 5
    && report.next?.queued && report.next.batch && report.next.notes === notes.length)
  return report
}

async function main() {
  let record
  const ring = new PackyCodeKeyRing({ readRecord: async () => record, modifyRecord: async (_, fn) => { record = await fn(record) } })
  await ring.add(await readStoredKey(), 'local')
  const groups = createGroupReader({ listKeys: () => ring.secrets(), timeoutMs: 20_000,
    getHosts: () => ({ apiHost: DEFAULT_API_HOST, statusHost: DEFAULT_STATUS_HOST }) })
  const keys = createKeyChooser({ ring, groups, logger: { info() {}, warn() {} } })
  for (let i = 1; i <= rounds; i++) {
    let group = (await groups.read()).keys[0]
    if (!group?.groups && !group?.rejected) group = (await groups.read({ force: true })).keys[0]
    if (!group?.groups?.includes('codex') || group.groups.includes('azure-officially') || !group.coverage?.[model]) {
      throw Error('Unconfirmed Codex route')
    }
    // Each scheduled sample has a new workspace, session and batch. Never rerun a failed sample.
    const report = await trial(keys, ring, i)
    console.log(JSON.stringify(report))
    if (!report.passed) process.exitCode = 1
  }
}
try { await main() } catch {
  console.error('Codex check stopped. Verify the stored Codex group, model coverage and CLI availability.')
  process.exitCode = 1
} finally { manager.close() }
