import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { BlockAssembler, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'

import { CODEX_TOOL, codexAccess, createCodexBridge } from '../src/codex-agent.js'
import { codexFailureFacts, locateCodex, openCodexSession } from '../src/codex-app-server.js'
import { createCodexTransport } from '../src/codex-transport.js'
import { usesCodexCli } from '../src/gpt-fast-mode.js'
import { createKeyChooser } from '../src/key-chooser.js'
import { PackyCodeKeyRing } from '../src/key-ring.js'
import { createRouteAdapter } from '../src/route.js'
import { fakeCredentials } from './helpers.mjs'
import { dshTitleRequest } from './fixtures/dsh-session-title.mjs'
import { createServerPair } from '../scripts/codex-pair.mjs'

const model = 'gpt-6.2-sol'
const binary = fileURLToPath(new URL('fixtures/fake-codex.mjs', import.meta.url))
const user = (text, kind = 'user') => createUserMessage({ source: { kind }, content: [{ type: 'text', text }] })
const key = 'sk-fake-codex-' + randomUUID()

async function setup(t, { locate = () => binary, launch } = {}) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'dsh-codex-test-')))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const session = { id: randomUUID() }
  const approvals = []
  const state = { mode: 'read-only', plan: false, answer: 'rejected', groups: ['codex'], fast: false, processCount: 0 }
  const services = {
    sandboxPolicy: { resolve: () => ({ mode: state.mode }) },
    approval: { request: async request => { approvals.push(request); return state.answer } },
    planMode: { get: () => ({ active: state.plan }) },
  }
  const agent = { session, ctx: { tools: { register(tool) { state.tool = tool; return () => { state.tool = undefined } } } } }
  const bridge = createCodexBridge({ serviceFor: (_, name) => services[name] })
  bridge.attach(agent)
  const codex = createCodexTransport({
    launch,
    revision: () => state.revision,
    groupsFor: () => state.groups,
    binary: () => { state.processCount++; return locate() },
    observeFailure: facts => { state.failure = facts },
    access: request => bridge.access(agent, request),
  })
  t.after(async () => { bridge.close(); await codex.close() })
  const ring = new PackyCodeKeyRing(fakeCredentials())
  await ring.add('sk-unrelated-fixture', 'other')
  await ring.add(key, 'codex')
  const otherId = (await ring.activeKey()).id
  const groups = {
    read: async () => {}, hasReading: () => true,
    groupsOf: id => id !== otherId ? state.groups : ['deepseek-officially'],
    covers: id => id !== otherId,
  }
  const keys = createKeyChooser({ ring, groups })
  const adapter = createRouteAdapter({
    ring, keys, codex, resolveWorkingDirectory: () => state.cwd ?? cwd, getGptFastMode: () => state.fast, getGptContextWindow: () => '272k',
  })
  const http = []
  t.mock.method(globalThis, 'fetch', async () => { http.push(1); throw Error('HTTP forbidden') })
  const prepared = await adapter.prepareCall('packycode', model)
  async function step(messages, extra = {}, call = prepared) {
    const builder = new BlockAssembler()
    const request = { provider: 'packycode', model, sessionId: session.id, messages, tools: [state.tool],
      system: 'DSH-only system', reasoningEffort: 'high', signal: AbortSignal.timeout(5000), ...extra }
    for await (const chunk of call.stream(request)) {
      builder.push(chunk)
      if (chunk.type === 'reasoning-delta') state.activity?.()
    }
    const blocks = builder.blocks()
    return {
      finish: builder.finish, usage: builder.usage,
      answer: blocks.filter(b => b.type === 'text').map(b => b.text).join(''),
      call: blocks.find(b => b.type === 'tool-call'),
      message: () => builder.message({ kind: 'model', provider: 'packycode', model, replayState: builder.replayState }),
    }
  }
  async function receipt(result) {
    const call = result.call
    const args = JSON.parse(call.arguments)
    const exec = { callId: call.id, agent }
    const answer = await state.tool.execute(args, exec)
    await assert.rejects(state.tool.execute(args, exec), /no longer/)
    return createToolResultMessage({ callId: call.id, content: state.tool.output.render(args, answer), isError: false })
  }
  return { step, agent, adapter, state, codex, receipt, ring, http, cwd, approvals }
}

function data(answer) {
  assert.equal(answer.finish.kind, 'stop', answer.finish.failure?.message)
  return JSON.parse(answer.answer)
}

test('Codex selects only gated GPT groups and absolute executables', () => {
  assert.equal(usesCodexCli(['cc', 'codex']), true)
  assert.equal(usesCodexCli(['codex-sale']), true)
  assert.equal(usesCodexCli(['azure-officially']), false)
  assert.equal(usesCodexCli(undefined), false)
  assert.equal(locateCodex({ platform: 'linux', home: '/user', env: { PATH: '.:/safe' }, exists: () => true }), '/safe/codex')
  const wrapper = 'C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js'
  assert.equal(locateCodex({ platform: 'win32', env: { Path: 'C:\\npm' }, exists: p => p === wrapper }), undefined)
})

test('a reply reuses the hidden server until idle, session disposal or plugin shutdown', async t => {
  const children = []
  const { step, agent, codex } = await setup(t, { launch(program, args, options) {
    assert.equal(options.windowsHide, true)
    assert.equal(options.shell, false)
    assert.deepEqual(options.stdio, ['pipe', 'pipe', 'ignore'])
    const child = spawn(program, args, options)
    const closed = new Promise(resolve => child.once('close', resolve))
    children.push({ child, closed, home: options.cwd })
    return child
  } })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const idle = 5 * 60_000
  const first = user('first')
  const reply = await step([first])
  assert.equal(data(reply).turns, 1)
  await codex.endTurn(agent.session.id)
  t.mock.timers.tick(idle - 1)
  assert.equal(data(await step([first, reply.message(), user('next')])).turns, 2)
  t.mock.timers.tick(idle - 1)
  assert.equal(children.length, 1)
  assert.equal(children[0].child.killed, false)
  assert.equal(codex.stats().live, 1)
  t.mock.timers.tick(1)
  assert.equal(codex.stats().live, 0)
  await children[0].closed
  assert.equal(data(await step([user('new session')])).turns, 1)
  await codex.closeSession(agent.session.id, true)
  assert.equal(codex.stats().live, 0)
  assert.equal(existsSync(children[1].home), false)
  assert.equal(data(await step([user('last session')])).turns, 1)
  await codex.close()
  assert.equal(children.length, 3)
  for (const { child, home } of children) {
    assert.ok(child.exitCode !== null || child.signalCode !== null)
    assert.equal(existsSync(home), false)
  }
})

test('disposing a session waits for a starting title process and leaves other sessions running', async t => {
  const started = Promise.withResolvers()
  let otherStarted = false
  const { step, agent, adapter, codex } = await setup(t, { launch(program, args, options) {
    const child = spawn(program, args, options)
    if (otherStarted) child.once('spawn', () => started.resolve({ child, home: options.cwd }))
    return child
  } })
  const other = { sessionId: 'still-open' }
  const first = user('unrelated')
  const reply = await step([first], other)
  assert.equal(data(reply).turns, 1)
  otherStarted = true
  const title = dshTitleRequest(['name this conversation'], { model, sessionId: agent.session.id })
  const running = step(title.messages, title, adapter)
  const { child, home } = await started.promise
  await codex.closeSession(agent.session.id, true)
  assert.ok(child.exitCode !== null || child.signalCode !== null)
  assert.equal(existsSync(home), false)
  assert.notEqual((await running).finish.kind, 'stop')
  assert.equal(codex.stats().live, 1)
  assert.equal(data(await step([first, reply.message(), user('follow-up')], other)).turns, 2)
})

test('the isolated app-server and DSH adapter deliver the same two turns to the CLI', async t => {
  let launch
  const { cwd, step } = await setup(t, { launch: (...args) => launch(...args) })
  const prompts = ['Remember the sample number.', 'Return the sample number.']
  const pair = createServerPair({ key, binary, cwd, model, contextWindow: 272000, prompts })
  const direct = {}, plugin = {}
  launch = pair.measure(plugin)
  const signal = AbortSignal.timeout(8000)
  const options = { signal, effort: 'low', serviceTier: 'default' }
  const cli = await openCodexSession({
    ...options, binary, cwd, apiKey: key, contextWindow: 272000, model, tools: true, sandbox: 'read-only',
  }, pair.measure(direct))
  t.after(() => cli.close())
  const messages = [user('private host context', 'runtime-context')]
  for (const text of prompts) {
    let native
    await cli.prompt([{ type: 'text', text }], {
      ...options, notify(method, { item }) {
        if (method === 'item/completed' && item?.type === 'agentMessage') native = JSON.parse(item.text)
      },
    })
    messages.push(user(text))
    const reply = await step(messages, { reasoningEffort: 'low' })
    assert.deepEqual(data(reply), native)
    messages.push(reply.message())
  }
  assert.deepEqual(pair.compare(), { common: 5, prefixEqual: true, sameLength: true, settingsEqual: true })
  for (const report of [direct, plugin]) {
    assert.equal(report.cli.inputs, true)
    assert.equal(report.cli.turnMs.length, 2)
    assert.equal(report.cli.thread, true)
    assert.equal(report.cli.turns, 2)
    assert.equal(report.cli.replies, 0)
    assert.equal(report.cli.processes, 1)
    assert.ok(!JSON.stringify(report).includes(key))
    assert.ok(!JSON.stringify(report).includes(cwd))
    assert.ok(!JSON.stringify(report).includes(prompts[0]))
  }
})

test('app-server comparison distinguishes an input difference from a shorter session', async t => {
  const { cwd } = await setup(t)
  const prompts = ['first', 'second']
  const pair = createServerPair({ key, binary, cwd, model, contextWindow: 272000, prompts })
  const spec = { binary, cwd, model, apiKey: key, contextWindow: 272000, tools: true, sandbox: 'read-only',
    signal: AbortSignal.timeout(5000), effort: 'low', serviceTier: 'default' }
  const reports = [{}, {}]
  for (const report of reports) {
    const cli = await openCodexSession(spec, pair.measure(report))
    try {
      const ask = text => cli.prompt([{ type: 'text', text }], { ...spec, notify() {} })
      if (report === reports[0]) {
        await ask('first')
        await ask('second')
      } else await ask('changed')
    } finally { await cli.close() }
  }
  assert.equal(reports[0].cli.inputs, true)
  assert.equal(reports[1].cli.inputs, false)
  assert.deepEqual(pair.compare(), { common: 4, prefixEqual: false, sameLength: false, settingsEqual: true })
})

test('a recovered native error has an independent redacted counter, with no extra turn', async t => {
  let launch
  const { cwd, step, state } = await setup(t, { launch: (...args) => launch(...args) })
  const report = {}
  launch = createServerPair({ key, binary, cwd, model, contextWindow: 272000, prompts: ['retry'] }).measure(report)
  const reply = await step([user('retry')])
  assert.equal(reply.answer, 'recovered')
  assert.equal(reply.finish.kind, 'stop')
  assert.equal(state.failure, undefined)
  assert.equal(report.cli.turns, 1)
  assert.equal(report.cli.retries, 1)
  assert.deepEqual(report.cli.retryEvents, [{ turn: 1, status: 503, policy: false }])
  assert.ok(!JSON.stringify(report).includes(key))
})

test('the selected key, real workspace, provider, effort and Fast stay in the isolated native thread', async t => {
  const { step, http, cwd, state, ring } = await setup(t)
  const original = [process.env.OPENAI_API_KEY, process.env.PACKY_CODE_API_KEY]
  process.env.OPENAI_API_KEY = process.env.PACKY_CODE_API_KEY = 'unrelated-login'
  t.after(() => ['OPENAI_API_KEY', 'PACKY_CODE_API_KEY'].forEach((name, i) => {
    if (original[i] === undefined) delete process.env[name]
    else process.env[name] = original[i]
  }))
  const msgs = [user('DSH-only context', 'runtime-context'), user('hello')]
  const first = await step(msgs)
  const value = data(first)
  assert.equal(value.cwd, cwd)
  assert.equal(value.ephemeral, true)
  assert.equal(value.limited, true)
  assert.equal(value.noShell, false)
  assert.equal(value.sandbox, 'read-only')
  assert.equal(value.effort, 'high')
  assert.equal(value.tier, 'default')
  assert.deepEqual(value.input, [{ type: 'text', text: 'hello' }])
  assert.equal(first.usage.cacheReadTokens, 3)
  state.fast = true
  msgs.push(first.message(), user('next'))
  const next = await step(msgs, { reasoningEffort: 'low' })
  assert.equal(data(next).turns, 2)
  assert.equal(data(next).tier, 'priority')
  assert.equal(data(next).effort, 'low')
  assert.deepEqual(data(next).input, [{ type: 'text', text: 'next' }])
  assert.equal(next.usage.cacheReadTokens, 3)
  assert.equal(state.processCount, 1)
  assert.equal((await ring.activeKey()).label, 'other')
  assert.deepEqual(http, [])
})

test('Codex tool display consumes a single receipt, then resumes without issuing another turn', async t => {
  const { step, state, agent, receipt } = await setup(t)
  const msgs = [user('action')]
  const result = await step(msgs)
  assert.equal(result.finish.kind, 'tool-calls', result.finish.failure?.message)
  assert.equal(result.call.name, CODEX_TOOL)
  const args = JSON.parse(result.call.arguments)
  assert.equal(args.detail, 'cat measurement.txt')
  await assert.rejects(state.tool.execute(args, { agent: {}, callId: result.call.id }), /no longer/)
  await assert.rejects(state.tool.execute({ ...args, detail: 'changed' }, { agent, callId: result.call.id }), /no longer/)
  const outcome = await receipt(result)
  assert.match(outcome.content[0].text, /fixture result/)
  msgs.push(result.message(), outcome)
  const end = await step(msgs)
  assert.equal(end.answer, 'command complete', end.finish.failure?.message)
  assert.equal((await step(msgs)).finish.kind, 'error')
  msgs.push(end.message(), user('next'))
  const next = data(await step(msgs))
  assert.equal(next.turns, 2)
  assert.deepEqual(next.input, [{ type: 'text', text: 'next' }])
})

test('a gateway 403 alone does not identify the client policy or authorize raw diagnostic strings', () => {
  const id = '01M4Q6FJ05BX8Z4SWZ01RXSNSS'
  const error = { message: 'unexpected status 403 Forbidden: Usage not included in your plan. request id: ' + key }
  assert.deepEqual(codexFailureFacts(error, key), { status: 403, policy: false, planAccess: true })
  assert.deepEqual(codexFailureFacts({ message: '请使用标准 Codex 客户端 (Request ID: ' + id + ')',
    codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 403 } } }, key),
  { policy: true, status: 403, requestId: id })
  assert.deepEqual(codexFailureFacts({ message: 'request id: ' + id }, 'sk-' + id), { policy: false })
  assert.deepEqual(codexFailureFacts({ message: 'request id: ' + id + 'more' }, key), { policy: false })
})

test('CLI refusals and fragmented secrets stay out of logs and cannot rotate or fall back to HTTP', async t => {
  const { step, ring, http, state } = await setup(t)
  const result = await step([user('refusal')])
  assert.equal(result.finish.kind, 'error')
  assert.equal(result.finish.failure.code, 'PI_AI_ERROR')
  assert.match(result.finish.failure.message, /官方 Codex CLI/)
  assert.match(result.finish.failure.message, /Request ID 01M4Q6FJ05BX8Z4SWZ01RXSNSS/)
  assert.deepEqual(state.failure, { status: 403, policy: true, requestId: '01M4Q6FJ05BX8Z4SWZ01RXSNSS' })
  assert.equal(JSON.stringify(result).includes(key), false)
  assert.equal((await step([user('reflect')])).answer, '[redacted] protected')
  assert.equal((await ring.list()).keys.some(k => k.disabled), false)
  assert.deepEqual(http, [])
})

test('a gateway refusal after a real tool receipt never replays the command', async t => {
  const { step, state, receipt, http } = await setup(t)
  const messages = [user('interrupted')]
  const result = await step(messages)
  const outcome = await receipt(result)
  const failed = await step([...messages, result.message(), outcome])
  assert.equal(failed.finish.failure.code, 'PI_AI_ERROR')
  assert.match(failed.finish.failure.message, /官方 Codex CLI/)
  assert.match(failed.finish.failure.message, /已完成工具操作/)
  assert.match(failed.finish.failure.message, /已停止自动重试/)
  assert.equal((await step(messages)).finish.kind, 'error')
  assert.equal(state.processCount, 1)
  assert.deepEqual(http, [])
})

test('only a DSH grant on this session can approve a Codex request', async t => {
  const { step, state, approvals, agent } = await setup(t)
  assert.deepEqual(data(await step([user('permission')])), { decision: 'decline' })
  state.answer = 'allowed-once'
  assert.deepEqual(data(await step([user('permission')])), { decision: 'accept' })
  assert.equal(approvals.length, 2)
  assert.equal(approvals[0].agent, agent)
  assert.match(approvals[0].reason, /measurement.txt/)
  assert.match(approvals[0].reason.split('\n')[1], /^cat measurement\.txt$/)
  assert.doesNotMatch(approvals[0].reason, /threadId|turnId|commandActions/)
  assert.ok(approvals[0].displayReason.zh.includes('单次授权'))
  state.plan = true
  state.mode = 'workspace-write'
  assert.deepEqual(data(await step([user('permission')])), { decision: 'decline' })
  assert.equal(approvals.length, 2)
})

test('a Codex title uses a private tool-disabled thread and never takes over the chat', async t => {
  const { step, adapter, agent, state, cwd, codex } = await setup(t)
  state.fast = true
  const messages = [user('hello')]
  const first = await step(messages)
  const titleDirs = []
  for (const selected of ['gpt-6.3-astra', 'gpt-6.2-sol']) {
    const prepared = await adapter.prepareCall('packycode', selected)
    const title = dshTitleRequest(['summarize'], {
      model: selected, sessionId: agent.session.id, reasoningEffort: 'max',
      currentTitle: selected === model ? 'Previous title' : undefined,
    })
    const value = data(await step(title.messages, title, prepared))
    assert.equal(value.model, 'gpt-6.2-sol')
    assert.equal(value.effort, 'low')
    assert.equal(value.tier, 'default')
    assert.equal(value.noShell, true)
    assert.notEqual(value.cwd, cwd)
    titleDirs.push(value.cwd)
  }
  assert.notEqual(titleDirs[0], titleDirs[1])
  assert.equal(data(await step([...messages, first.message(), user('next')])).turns, 2)
  await codex.close()
  for (const dir of titleDirs) assert.equal(existsSync(dir), false)
})

test('a missing CLI and unknown groups stop without opening another route', async t => {
  const { step, state, http } = await setup(t, { locate: () => undefined })
  assert.match((await step([user('test')])).finish.failure.message, /@openai\/codex/)
  state.groups = undefined
  assert.match((await step([user('test')])).finish.failure.message, /分组/)
  assert.deepEqual(http, [])
})

test('cancelled Codex tool work closes the process and makes replay impossible', async t => {
  let child
  const { step, state, codex } = await setup(t, { launch: (...args) => (child = spawn(...args)) })
  const messages = [user('wait')]
  const controller = new AbortController()
  state.activity = () => controller.abort()
  const running = step(messages, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]) })
  assert.notEqual((await running).finish.kind, 'stop')
  assert.equal(controller.signal.aborted, true)
  assert.equal(codex.stats().live, 0)
  assert.match((await step(messages)).finish.failure.message, /已停止自动重试/)
  assert.equal(state.processCount, 1)
  await codex.close()
  assert.ok(child.exitCode !== null || child.signalCode !== null)
})

test('Codex permission mapping checks the current preset and forwards structured questions to the initiating agent', async () => {
  const agent = { session: { id: 'session' } }
  const services = {
    permissionPresets: { current: () => 'danger-full-access', resolve: () => ({ sandbox: 'danger-full-access', approval: 'never' }) },
    approval: { config: { policy: 'never' }, request: async () => 'rejected' },
    userQuestions: { ask: async req => {
      assert.equal(req.agent, agent)
      assert.equal(req.questions[0].id, 'q1')
      return { answers: [{ id: 'q1', selected: ['green'] }] }
    } },
  }
  const access = id => codexAccess(agent, id, (_, name) => services[name])
  assert.deepEqual(access('another'), {})
  assert.equal(access('session').sandbox, 'danger-full-access')
  services.planMode = { get: () => ({ active: false, pending: true }) }
  assert.equal(access('session').sandbox, 'read-only')
  const params = { questions: [{ id: 'color', question: 'choose', options: [{ label: 'green' }] }] }
  assert.deepEqual(await access('session').respond('item/tool/requestUserInput', params, new AbortController().signal),
    { answers: { color: { answers: ['green'] } } })
})

test('a plan is reviewed by DSH, and a changed permission grant starts a new Codex thread', async t => {
  const { step, state, codex, agent } = await setup(t)
  state.plan = true
  const messages = [user('plan')]
  const start = await step(messages, { tools: [state.tool, { name: 'exit_plan_mode', description: 'Review plan', parameters: { type: 'object', properties: {} } }] })
  assert.equal(start.call?.name, 'exit_plan_mode', start.finish.failure?.message)
  assert.equal(JSON.parse(start.call.arguments).plan, '# Proposed changes')
  state.plan = false
  state.mode = 'workspace-write'
  await codex.closeSession(agent.session.id)
  messages.push(start.message(), createToolResultMessage({ callId: start.call.id, isError: false, content: [{ type: 'text', text: 'Plan approved.' }] }))
  const reply = data(await step(messages))
  assert.equal(reply.turns, 1)
  assert.equal(reply.sandbox, 'workspace-write')
  assert.match(reply.input.at(-1).text, /approved by the user/)
  assert.equal((await step(messages)).finish.kind, 'error')
})

test('the controller refuses continuation under a different group and never submits the previous action to HTTP', async t => {
  const { step, receipt, state, ring, http } = await setup(t)
  const messages = [user('action')]
  const result = await step(messages)
  messages.push(result.message(), await receipt(result))
  state.groups = ['azure-officially']
  assert.equal((await step(messages)).finish.kind, 'error')
  assert.deepEqual(http, [])
  assert.equal((await ring.list()).keys.some(k => k.disabled), false)
})

test('workspace, key and session changes never reuse another Codex thread', async t => {
  const { step, state, ring } = await setup(t)
  const messages = [user('first')]
  const first = await step(messages)
  messages.push(first.message(), user('second'))
  const other = data(await step(messages, { sessionId: 'different' }))
  assert.equal(other.turns, 1)
  assert.equal(other.noShell, true)
  state.mode = 'workspace-write'
  const next = await step(messages)
  assert.equal(data(next).turns, 1)
  assert.equal(data(next).sandbox, 'workspace-write')
  const selected = (await ring.list()).keys.find(k => k.label === 'codex')
  await ring.remove(selected.id)
  await ring.add('sk-fake-new-codex-fixture', 'codex')
  messages.push(next.message(), user('third'))
  const swapped = await step(messages)
  assert.equal(data(swapped).turns, 1)
  state.cwd = await realpath(tmpdir())
  messages.push(swapped.message(), user('fourth'))
  const moved = data(await step(messages))
  assert.equal(moved.turns, 1)
  assert.equal(moved.cwd, state.cwd)
  assert.equal(state.processCount, 5)
})

test('Codex declines grants broader than the precise DSH request and denies unknown methods', async () => {
  const agent = { session: { id: 'one' } }
  const requested = []
  const policy = codexAccess(agent, 'one', (_, name) => name === 'approval'
    ? { request: async req => { requested.push(req); return 'allowed-once' } } : undefined)
  const ctrl = new AbortController()
  const mode = 'item/fileChange/requestApproval'
  assert.deepEqual(await policy.respond(mode, { grantRoot: '/' }, ctrl.signal), { decision: 'decline' })
  assert.deepEqual(await policy.respond(mode, {}, ctrl.signal), { decision: 'decline' })
  assert.equal(await policy.respond('other', {}, ctrl.signal), undefined)
  assert.equal(requested.length, 0)
  const item = { changes: [{ path: 'sample', diff: '+test' }] }
  assert.deepEqual(await policy.respond(mode, {}, ctrl.signal, item), { decision: 'accept' })
  assert.match(requested[0].reason, /sample/)
  assert.match(requested[0].reason, /\+test/)
  ctrl.abort()
  assert.equal(await policy.respond(mode, {}, ctrl.signal, item), undefined)
})

test('per-session 403 records separate policy, plan and unknown refusals from recovered retries', async t => {
  const { step, codex, agent, state, receipt, ring } = await setup(t, { locate: () => ({ path: binary, version: '0.178.0' }) })
  state.groups = ['cc', 'codex']
  const metadata = () => codex.events(agent.session.id)
  assert.equal((await step([user('retry')])).answer, 'recovered')
  assert.deepEqual(metadata().map(e => [e.kind, e.retry, e.status]), [['transport', true, 503]])
  const split = await step([user('split-refusal')])
  assert.match(split.finish.failure.message, /app-server/)
  assert.match(split.finish.failure.message, /01M4Q6FJ05BX8Z4SWZ01RXSNSS/)
  const { time, ...result } = metadata().at(-1)
  assert.ok(Number.isFinite(Date.parse(time)))
  assert.deepEqual(result, {
    cliVersion: '0.178.0', groups: ['codex'], model, purpose: 'chat', status: 403,
    transport: 'app-server', reasoningEffort: 'high', serviceTier: 'default',
    kind: 'client-policy', stage: 'before-tool', retry: false, requestId: '01M4Q6FJ05BX8Z4SWZ01RXSNSS',
  })
  for (const [text, kind] of [['plan-access', 'plan-access'], ['bare', 'forbidden']]) {
    const failed = await step([user(text)])
    assert.equal(failed.finish.failure.code, 'PI_AI_ERROR')
    assert.equal(metadata().at(-1).kind, kind)
    assert.ok(!failed.finish.failure.message.includes(key))
  }
  await step([user('unfinished')])
  assert.equal(metadata().at(-1).stage, 'tool-started')
  const messages = [user('interrupted')]
  state.fast = true
  const start = await step(messages, { reasoningEffort: 'low' })
  state.fast = false
  await step([...messages, start.message(), await receipt(start)])
  assert.equal(metadata().at(-1).stage, 'after-tool')
  assert.equal(metadata().at(-1).reasoningEffort, 'low', 'the receipt cannot change the original turn effort')
  assert.equal(metadata().at(-1).serviceTier, 'priority')
  assert.deepEqual(codex.events('another-session'), [])
  const log = JSON.stringify(metadata())
  for (const value of [key, agent.session.id, 'cat measurement.txt', 'private', binary]) assert.ok(!log.includes(value))
  assert.equal((await ring.list()).keys.some(k => k.disabled), false)
  assert.equal(codex.stats().live, 0)
})

test('path revision takes effect at the next user turn and does not interrupt a tool receipt', async t => {
  const { step, state, codex, receipt } = await setup(t)
  const messages = [user('action')]
  const start = await step(messages)
  state.revision = 1
  messages.push(start.message(), await receipt(start))
  const end = await step(messages)
  assert.equal(end.answer, 'command complete')
  assert.deepEqual(codex.stats(), { live: 1, opened: 1, continued: 0 })
  messages.push(end.message(), user('new turn'))
  const next = await step(messages)
  assert.equal(data(next).turns, 1)
  messages.push(next.message(), user('keep going'))
  assert.equal(data(await step(messages)).turns, 2)
  assert.deepEqual(codex.stats(), { live: 1, opened: 2, continued: 1 })
})
