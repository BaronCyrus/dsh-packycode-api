#!/usr/bin/env node
/** Real Codex app-server + DSH adapter against a local scripted Responses server.
 * No stored key, host profile or external model calls. Run after building.
 * node scripts/codex-steer-check.mjs [gpt-6.3-astra|gpt-6.2-sol] [--with-compaction] [--window=400k]
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { BlockAssembler, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  CODEX_TOOL, createCodexBridge, createCodexTransport, createRouteAdapter,
  DEFAULT_API_HOST, PackyCodeKeyRing, isGptResponsesModel,
} from '../lib/index.js'
import { createCodexCliManager } from '../src/codex-install.js'

const withCompaction = process.argv.includes('--with-compaction')
const model = process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? 'gpt-6.3-astra'
assert.ok(isGptResponsesModel(model))
const windowId = process.argv.find(arg => arg.startsWith('--window='))?.slice(9) ?? '1m'
const windowTokens = { '272k': 272_000, '400k': 400_000, '1m': 1_050_000 }[windowId]
assert.ok(Number.isInteger(windowTokens), 'Choose --window=272k, --window=400k or --window=1m')
const count = 10
// The response chain crosses the 1M window in aggregate. Every individual
// request, including its cached prefix, fits comfortably in that window.
const inputTokens = 96_000
const cachedTokens = 80_000
const original = randomUUID()
const queued = randomUUID()
const markers = Array.from({ length: count }, () => randomUUID())
const checkpointMarker = randomUUID()
const fixture = randomUUID()
const key = 'loopback-only-' + randomUUID()
const cwd = await realpath(await mkdtemp(join(tmpdir(), 'dsh-steering-')))
const user = text => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
const inbox = { nextStep: [], nextTurn: [] }
let requests = 0, questions = 0, receipts = 0, inserted = 0, steers = 0, starts = 0, failure
const seen = []
function response(index) {
  const call = (name, args, namespace) => ({
    id: 'fc_' + index, type: 'function_call', call_id: 'call_' + index, status: 'completed',
    name, arguments: JSON.stringify(args), ...(namespace ? { namespace } : {}),
  })
  if (index === 1) return call('request_user_input', { questions: [{
    id: 'color', header: 'Color', question: 'Choose a color',
    options: [{ label: 'red', description: 'Warm' }, { label: 'blue', description: 'Cool' }],
  }] }, 'message_user')
  if (index <= count + 1) return call('exec_command', {
    cmd: process.platform === 'win32'
      ? 'Start-Sleep -Milliseconds 450; Get-Content sample.txt'
      : 'sleep 0.45 && cat sample.txt',
  })
  return { id: 'msg_' + index, type: 'message', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: index === count + 2 ? 'series finished' : 'queued response' }] }
}
const server = createServer(async (req, res) => {
  try {
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"models":[]}')
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const data = Buffer.concat(chunks)
    const body = JSON.parse((req.headers['content-encoding'] === 'zstd' ? zstdDecompressSync(data) : data).toString())
    const index = ++requests
    assert.equal(body.model, model)
    assert.ok(index <= count + 3)
    const input = JSON.stringify(body.input)
    seen.push({
      original: input.split(original).length - 1, queued: input.split(queued).length - 1,
      checkpoint: input.includes(checkpointMarker),
      notes: markers.map(m => input.split(m).length - 1),
      results: body.input.filter(m => m.type === 'function_call_output' && JSON.stringify(m.output).includes(fixture)).length,
      choice: body.input.some(m => m.type === 'function_call_output' && JSON.stringify(m.output).includes('blue')),
    })
    const item = response(index)
    const isCall = item.type === 'function_call'
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const emit = (type, fields) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...fields }) + '\n\n')
    emit('response.created', { response: { id: 'r' + index, status: 'in_progress', output: [] } })
    emit('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', ...(isCall ? { arguments: '' } : { content: [] }) } })
    emit(isCall ? 'response.function_call_arguments.delta' : 'response.output_text.delta',
      { item_id: item.id, output_index: 0, content_index: 0, delta: isCall ? item.arguments : item.content[0].text })
    emit('response.output_item.done', { output_index: 0, item })
    emit('response.completed', { response: { id: 'r' + index, status: 'completed', output: [item],
      usage: { input_tokens: inputTokens, input_tokens_details: { cached_tokens: cachedTokens },
        output_tokens: 2, total_tokens: inputTokens + 2 } } })
    res.end()
  } catch (error) {
    failure = error
    res.writeHead(400)
    res.end()
  }
})

const sessionId = randomUUID()
let tool, record
const agent = { session: { id: sessionId }, inbox, ctx: { tools: { register(def) { tool = def; return () => {} } } } }
const services = {
  sandboxPolicy: { resolve: () => ({ mode: 'read-only' }) },
  approval: { request: () => 'rejected' },
  userQuestions: { ask: async req => {
    questions++
    assert.equal(req.agent, agent)
    assert.deepEqual(req.questions[0].options.map(o => o.label), ['red', 'blue'])
    return { answers: [{ id: req.questions[0].id, selected: ['blue'] }] }
  } },
}
const bridge = createCodexBridge({ serviceFor: (_, name) => services[name] })
const manager = createCodexCliManager()
const codex = createCodexTransport({
  binary: manager.binary,
  access: request => bridge.access(agent, request),
  launch(program, args, options) {
    const file = join(options.cwd, 'config.toml')
    const base = 'http://127.0.0.1:' + server.address().port
    const config = readFileSync(file, 'utf8').replaceAll(DEFAULT_API_HOST, base)
    assert.ok(config.includes('base_url = "' + base + '/v1"'))
    assert.ok(!config.includes(DEFAULT_API_HOST))
    writeFileSync(file, config)
    const child = spawn(program, args, options)
    const write = child.stdin.write
    child.stdin.write = function (chunk, ...rest) {
      const frame = JSON.parse(chunk.toString())
      if (frame.method === 'turn/steer') steers++
      if (frame.method === 'turn/start') starts++
      return write.call(this, chunk, ...rest)
    }
    return child
  },
})
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  await writeFile(join(cwd, 'sample.txt'), fixture, { mode: 0o400 })
  const ring = new PackyCodeKeyRing({ readRecord: async () => record, modifyRecord: async (_, fn) => { record = await fn(record) } })
  await ring.add(key, 'local')
  const keys = { active: () => ring.activeKey(), idOf: () => 'local', forRequest: () => key, groupsOf: () => ['codex'], onKeyFailure() {} }
  const adapter = createRouteAdapter({ ring, keys, codex, resolveWorkingDirectory: () => cwd, getGptContextWindow: () => windowId })
  const prepared = await adapter.prepareCall('packycode', model)
  assert.equal(prepared.model.context.contextWindow, windowTokens)
  const messages = []
  const signal = AbortSignal.timeout(60_000)
  bridge.attach(agent)
  async function run(message, steering) {
    messages.push(message)
    for (let i = 0; i < count * 3 + 4; i++) {
      messages.push(...inbox.nextStep.splice(0))
      const builder = new BlockAssembler()
      for await (const chunk of prepared.stream({ provider: 'packycode', model, sessionId, messages,
        tools: [tool], reasoningEffort: 'high', signal })) {
        builder.push(chunk)
        if (steering && chunk.type === 'reasoning-delta' && chunk.text?.includes('sample.txt') && inserted < count) {
          if (!inserted) inbox.nextTurn.push(user(queued))
          inbox.nextStep.push(user(markers[inserted++]))
          codex.wakeForSteering(sessionId)
        }
      }
      if (failure) throw failure
      assert.notEqual(builder.finish.kind, 'error', 'Codex step failed at request ' + requests)
      messages.push(builder.message({ kind: 'model', provider: 'packycode', model, replayState: builder.replayState }))
      const call = builder.blocks().find(b => b.type === 'tool-call')
      if (!call) {
        if (inbox.nextStep.length) continue
        assert.equal(builder.usage.inputTokens, inputTokens - cachedTokens)
        assert.equal(builder.usage.cacheReadTokens, cachedTokens)
        assert.equal(builder.usage.totalTokens, inputTokens + 2)
        return builder.blocks().filter(b => b.type === 'text').map(b => b.text).join('')
      }
      assert.equal(call.name, CODEX_TOOL)
      const args = JSON.parse(call.arguments)
      const result = await tool.execute(args, { agent, callId: call.id, signal })
      assert.ok(result.text.includes(fixture), 'Unexpected command result')
      receipts++
      messages.push(createToolResultMessage({ callId: call.id, content: tool.output.render(args, result), isError: false }))
      if (withCompaction && [3, 6, 8].includes(receipts)) {
        // Model DSH replacing the prefix while retaining the last tool pair.
        // The active native turn must not receive the checkpoint a second time.
        const checkpoint = createUserMessage({
          source: { kind: 'compact-checkpoint', compactionId: randomUUID() },
          content: [{ type: 'text', text: [checkpointMarker, original, ...markers.slice(0, inserted)].join(' ') }],
        })
        messages.splice(0, messages.length - 2, checkpoint)
      }
    }
    throw new Error('Too many host steps')
  }
  assert.equal(await run(user(original), true), 'series finished')
  assert.equal(inbox.nextTurn.length, 1)
  assert.equal(codex.stats().opened, 1)
  const usage = codex.usage(sessionId)
  assert.equal(usage.contextWindow, windowTokens)
  assert.equal(usage.cliContextWindow, Math.floor(windowTokens * 0.95))
  assert.equal(usage.lastRequestInputTokens, inputTokens)
  assert.equal(usage.threadInputTokens, inputTokens * (count + 2))
  assert.ok(usage.threadInputTokens > usage.contextWindow)
  assert.equal(await run(inbox.nextTurn.shift(), false), 'queued response')
  assert.equal(requests, count + 3)
  assert.equal(questions, 1)
  assert.equal(receipts, count)
  assert.equal(starts, 2)
  assert.equal(steers, count)
  assert.equal(codex.stats().opened, withCompaction ? 2 : 1)
  for (const [index, data] of seen.entries()) {
    const completed = Math.min(count, Math.max(0, index - 1))
    assert.equal(data.original, 1)
    const restored = withCompaction && index === count + 2
    assert.equal(data.checkpoint, restored)
    assert.equal(data.choice, !restored && index >= 1)
    assert.equal(data.queued, Number(index === count + 2))
    assert.equal(data.results, restored ? 0 : completed)
    assert.deepEqual(data.notes, markers.map((_, n) => Number(n < completed)), 'Steering history at request ' + (index + 1))
  }
  console.log(JSON.stringify({ model, version: (await manager.binary()).version, requests, questions, receipts, starts, steers,
    withCompaction, windowId, cliContextWindow: usage.cliContextWindow,
    lastRequestInputTokens: usage.lastRequestInputTokens, threadInputTokens: usage.threadInputTokens, verified: true }))
} catch (error) {
  console.error(JSON.stringify({ requests, questions, receipts, starts, steers, inserted, seen }))
  throw error
} finally {
  await codex.close()
  bridge.close()
  manager.close()
  server.closeAllConnections()
  server.close()
  await rm(cwd, { recursive: true, force: true })
}
