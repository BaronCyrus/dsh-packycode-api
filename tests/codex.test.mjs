import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { BlockAssembler, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'

import { CODEX_TOOL, codexAccess, createCodexBridge } from '../src/codex-agent.js'
import { codexFailureFacts, locateCodex, openCodexSession } from '../src/codex-app-server.js'
import { createCodexTransport } from '../src/codex-transport.js'
import { transientCodexFailure } from '../src/codex-recovery.js'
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
    userQuestions: { ask: req => state.ask?.(req) },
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
    getRouteSettings: () => ({ maxRetries: state.maxRetries }),
    ring, keys, codex, resolveWorkingDirectory: () => state.cwd ?? cwd, getGptFastMode: () => state.fast, getGptContextWindow: () => state.window ?? '272k',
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

test('DSH 0.2 string reminders do not hide a first prompt or a follow-up after a model change', async t => {
  const { step, adapter } = await setup(t)
  const astra = 'gpt-6.3-astra'
  const prepared = await adapter.prepareCall('packycode', astra)
  const wrapped = text => '<system-reminder>\n' + text + '\n</system-reminder>'
  const messages = [
    user(wrapped('private AGENTS.md'), 'agent-instructions'),
    user('private environment', 'runtime-context'),
    user(wrapped('private catalog'), 'skill-catalog'),
    user('private clock', 'time-context'),
    user('hello'),
  ]
  const first = await step(messages, { model: astra }, prepared)
  assert.deepEqual(data(first).input, [{ type: 'text', text: 'hello' }])
  messages.push(first.message(), user('[model changed: Astra]', 'model-selection'),
    user('new private clock', 'time-context'), user(wrapped('literal user input')))
  const followUp = await step(messages, { model: astra }, prepared)
  assert.deepEqual(data(followUp).input, [{ type: 'text', text: wrapped('literal user input') }])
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
  assert.match(result.finish.failure.message, /诊断信息/)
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
    transport: 'app-server', reasoningEffort: 'high', serviceTier: 'default', threadOrigin: 'fresh',
    kind: 'client-policy', stage: 'before-tool', retry: false, requestId: '01M4Q6FJ05BX8Z4SWZ01RXSNSS',
  })
  for (const [text, kind] of [['plan-access', 'plan-access'], ['bare', 'forbidden']]) {
    const failed = await step([user(text)])
    assert.equal(failed.finish.failure.code, 'PI_AI_ERROR')
    assert.equal(metadata().at(-1).kind, kind)
    assert.equal(codex.stats().live, 0)
    assert.ok(!failed.finish.failure.message.includes(key))
  }
  await step([user('unfinished')])
  assert.equal(metadata().at(-1).stage, 'tool-started')
  assert.equal(codex.stats().live, 0)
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
  assert.equal(codex.hasPendingTurn(agent.session.id), false)
  assert.equal(codex.stats().live, 1)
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

for (const plan of [false, true]) test('Codex sends selectable questions and custom answers through DSH in ' + (plan ? 'plan' : 'default') + ' mode', async t => {
  const { step, state, agent } = await setup(t)
  state.plan = plan
  state.ask = request => {
    assert.equal(request.agent, agent)
    assert.equal(request.questions[0].header, 'Choice')
    assert.equal(request.questions[0].options[1].description, 'Cool')
    return { answers: [{ id: 'q1', selected: ['blue'] }, { id: 'q2', custom: ' more detail ' }] }
  }
  assert.deepEqual(data(await step([user('choose')])), {
    answers: { color: { answers: ['blue'] }, note: { answers: ['more detail'] } },
  })
})

for (const warm of [false, true]) test('10 consecutive Codex tool receipts with steering ' + (warm ? 'after a prior turn' : 'in a new conversation'), async t => {
  const { step, state, receipt, codex } = await setup(t)
  const messages = []
  if (warm) {
    messages.push(user('previous context'))
    messages.push((await step(messages)).message())
  }
  messages.push(user('sequence'))
  const expected = []
  for (let i = 1; i <= 10; i++) {
    const result = await step(messages)
    assert.equal(result.finish.kind, 'tool-calls', result.finish.failure?.message)
    assert.equal(JSON.parse(result.call.arguments).detail, 'echo ' + i)
    const notes = ['note ' + i, 'same text']
    expected.push(notes.map(text => ({ type: 'text', text })))
    messages.push(result.message(), await receipt(result), user(notes[0]), user('host reminder', 'runtime-context'), user(notes[1]))
  }
  const final = await step(messages)
  assert.deepEqual(data(final), { notes: expected, turns: warm ? 2 : 1, text: 'sequence' })
  messages.push(final.message(), user('ordinary follow-up'))
  const next = data(await step(messages))
  assert.equal(next.turns, warm ? 3 : 2)
  assert.deepEqual(next.input, [{ type: 'text', text: 'ordinary follow-up' }])
  assert.equal(state.processCount, 1)
  assert.equal(codex.stats().opened, 1)
})

test('a busy tool yields for DSH input admission, leaving the next-turn queue intact', async t => {
  const { step, agent, state, receipt, codex } = await setup(t)
  const queued = user('after this task')
  agent.inbox = { nextTurn: [queued], nextStep: [] }
  const messages = [user('wait')]
  let inserted = false
  state.activity = () => {
    if (inserted) return
    inserted = true
    agent.inbox.nextStep.push(user('add this now'))
    codex.wakeForSteering(agent.session.id)
  }
  const paused = await step(messages)
  assert.equal(paused.finish.kind, 'stop')
  assert.equal(paused.answer, '')
  messages.push(paused.message(), ...agent.inbox.nextStep.splice(0))
  const result = await step(messages)
  assert.equal(result.call?.name, CODEX_TOOL, result.finish.failure?.message)
  messages.push(result.message(), await receipt(result))
  const end = await step(messages)
  assert.deepEqual(data(end).notes, [[{ type: 'text', text: 'add this now' }]])
  assert.equal(data(end).turns, 1)
  assert.deepEqual(agent.inbox.nextTurn, [queued])
  messages.push(end.message(), agent.inbox.nextTurn.shift())
  const next = data(await step(messages))
  assert.equal(next.turns, 2)
  assert.deepEqual(next.input, [{ type: 'text', text: 'after this task' }])
  assert.equal(state.processCount, 1)
})

for (const mode of ['buffered', 'closing']) test('late steering is delivered once after the original turn ends: ' + mode, async t => {
  const { step, state, receipt } = await setup(t)
  const messages = [user(mode)]
  const first = await step(messages)
  messages.push(first.message(), await receipt(first), user('first addition'))
  const additions = ['first addition']
  if (mode === 'buffered') {
    const second = await step(messages)
    assert.equal(JSON.parse(second.call.arguments).detail, 'echo 2')
    messages.push(second.message(), await receipt(second), user('second addition'))
    additions.push('second addition')
  }
  const final = await step(messages)
  assert.equal(final.finish.kind, 'stop', final.finish.failure?.message)
  const [original, followup] = final.answer.split('\n\n')
  assert.equal(original, mode === 'buffered' ? 'buffered result' : 'original finished')
  const answer = JSON.parse(followup)
  assert.equal(answer.turns, 2)
  assert.deepEqual(answer.input, additions.map(text => ({ type: 'text', text })))
  assert.equal(state.processCount, 1)
})

test('completed tools without an extra text response end normally without replay', async t => {
  const { step, receipt, state } = await setup(t)
  const messages = [user('silent')]
  const result = await step(messages)
  const end = await step([...messages, result.message(), await receipt(result)])
  assert.equal(end.finish.kind, 'stop')
  assert.match(end.answer, /工具结果/)
  assert.equal(state.processCount, 1)
})

test('an unconfirmed steer is never replayed on another turn', async t => {
  const { step, receipt, state, codex } = await setup(t)
  const messages = [user('unconfirmed')]
  const action = await step(messages)
  messages.push(action.message(), await receipt(action), user('new instruction'))
  const rejected = await step(messages)
  assert.match(rejected.finish.failure.message, /未确认补充消息/)
  assert.equal((await step(messages)).finish.kind, 'error')
  assert.equal(state.processCount, 1)
  assert.equal(codex.stats().live, 0)
})

test('an interrupted response retains the thread and tool history only for a new user instruction', async t => {
  const { step, receipt, state, codex, agent } = await setup(t)
  const messages = [user('disconnected')]
  const action = await step(messages)
  messages.push(action.message(), await receipt(action))
  const failed = await step(messages)
  assert.equal(failed.finish.failure.code, 'PI_AI_ERROR')
  assert.ok(!failed.finish.failure.message.includes(key))
  assert.match(failed.finish.failure.message, /已停止自动重试/)
  assert.match(failed.finish.failure.message, /线程已保留/)
  const failure = codex.events(agent.session.id).at(-1)
  assert.equal(failure.status, 503)
  assert.equal(failure.stage, 'after-tool')
  assert.equal(failure.kind, 'transport')
  await codex.endTurn(agent.session.id)
  assert.equal((await step(messages)).finish.kind, 'error')
  const next = data(await step([...messages, user('重新开始未完成的任务')]))
  assert.equal(next.turns, 2)
  assert.deepEqual(next.input, [{ type: 'text', text: '重新开始未完成的任务' }])
  assert.equal(state.processCount, 1)
})

for (const [prompt, cause, nativeCode, status, label] of [
  ['post-tool-stream', 'stream', 'other', undefined, '上游响应流中断'],
  ['post-tool-timeout', 'timeout', 'responseStreamDisconnected', undefined, '上游响应超时'],
  ['post-tool-retries', 'exhausted', 'responseTooManyFailedAttempts', 503, '重试次数已用尽'],
  ['post-tool-auth', 'auth', 'httpConnectionFailed', 401, '身份验证失败'],
  ['post-tool-rate', 'rate', 'rateLimitExceeded', undefined, '请求频率受限'],
  ['post-tool-context', 'context', 'contextWindowExceeded', undefined, '上下文超限'],
  ['post-tool-unknown', 'unknown', 'other', undefined, '原因未知'],
]) test('post-tool failure reports only safe evidence and never replays: ' + prompt, async t => {
  const { step, state, receipt, agent, codex, http, ring } = await setup(t)
  state.mode = 'workspace-write'
  const messages = [user(prompt)]
  const first = await step(messages)
  messages.push(first.message(), await receipt(first))
  const failed = await step(messages)
  const failure = failed.finish.failure
  assert.equal(failure.code, 'PI_AI_ERROR')
  assert.ok(failure.message.includes(label))
  assert.match(failure.message, /已完成工具操作.*已停止自动重试.*原线程已保留/)
  assert.match(failure.message, /诊断信息/)
  assert.match(failure.message, /Request ID 01M4Q6FJ05BX8Z4SWZ01RXSNSS/)
  if (status) assert.ok(failure.message.includes('HTTP ' + status))
  const events = codex.events(agent.session.id)
  assert.equal(events.length, 1)
  const [event] = events
  assert.deepEqual([event.cause, event.nativeCode, event.status], [cause, nativeCode, status])
  assert.equal(event.requestId, '01M4Q6FJ05BX8Z4SWZ01RXSNSS')
  assert.equal(event.threadRetained, true)
  assert.equal(event.toolCount, 1)
  assert.equal(event.stage, 'after-tool')
  assert.equal(event.retry, false)
  assert.equal(event.turnStatus, 'failed')
  const report = JSON.stringify([failed.finish, events, state.failure])
  for (const privateValue of [key, 'unrelated-secret', '/private/project', 'private-command-and-output', 'echo 1', agent.session.id]) {
    assert.ok(!report.includes(privateValue))
  }
  assert.ok((await ring.list()).keys.every(k => !k.disabled))
  assert.equal((await step(messages)).finish.kind, 'error')
  await codex.endTurn(agent.session.id)
  const next = data(await step([...messages, user('report the result only')]))
  assert.equal(next.turns, 2)
  assert.deepEqual(next.input, [{ type: 'text', text: 'report the result only' }])
  assert.equal(state.processCount, 1)
  assert.deepEqual(http, [])
})

test('a stream retry after a completed command stops before the repeated command, even read-only', async t => {
  const { step, receipt, state, codex, agent } = await setup(t)
  const messages = [user('post-tool-retry-notice')]
  const first = await step(messages)
  messages.push(first.message(), await receipt(first))
  const failed = await step(messages)
  assert.equal(failed.call, undefined)
  assert.equal(failed.finish.failure.code, 'PI_AI_ERROR')
  assert.match(failed.finish.failure.message, /responseStreamDisconnected.*HTTP 503/)
  assert.equal((await step(messages)).finish.kind, 'error')
  assert.equal(state.processCount, 1)
  assert.deepEqual(codex.events(agent.session.id).map(e => [e.retry, e.toolCount, e.threadRetained]), [[false, 1, false]])
})

test('a tool reported only by the terminal frame cannot cause a new turn or fabricated receipt', async t => {
  const { step, state, codex, agent } = await setup(t)
  const messages = [user('post-tool-unseen')]
  const result = await step(messages)
  assert.equal(result.finish.failure.code, 'PI_AI_ERROR')
  assert.match(result.finish.failure.message, /HTTP 503/)
  assert.doesNotMatch(result.finish.failure.message, /private tool failure|原线程已保留/)
  assert.equal(result.call, undefined)
  assert.equal(codex.events(agent.session.id).at(-1).threadRetained, false)
  assert.equal((await step(messages)).finish.kind, 'error')
  assert.equal(state.processCount, 1)
})

for (const prompt of ['post-tool-exit', 'post-tool-unfinished']) {
  test('no thread recovery on ' + prompt, async t => {
    const { step, receipt, agent, codex, state } = await setup(t)
    const messages = [user(prompt)]
    const first = await step(messages)
    messages.push(first.message(), await receipt(first))
    const failed = await step(messages)
    assert.equal(failed.finish.failure.code, 'PI_AI_ERROR')
    assert.doesNotMatch(failed.finish.failure.message, /原线程已保留/)
    const event = codex.events(agent.session.id).at(-1)
    assert.equal(event.threadRetained, false)
    assert.equal(event.cause, prompt === 'post-tool-exit' ? 'exit' : 'server')
    assert.equal(codex.stats().live, 0)
    assert.equal((await step(messages)).finish.kind, 'error')
    assert.equal(state.processCount, 1)
  })
}

test('a policy refusal with an unfinished action closes the thread even after an earlier success', async t => {
  const { step, receipt, codex } = await setup(t)
  const messages = [user('partial-refusal')]
  const action = await step(messages)
  messages.push(action.message(), await receipt(action))
  const failed = await step(messages)
  assert.match(failed.finish.failure.message, /已停止自动重试/)
  assert.doesNotMatch(failed.finish.failure.message, /线程已保留/)
  assert.equal(codex.stats().live, 0)
  assert.equal((await step(messages)).finish.kind, 'error')
})

test('client refusals after completed tools preserve native results for explicit follow-ups only', async t => {
  const { step, agent, codex, receipt, state, http, ring } = await setup(t)
  const messages = []
  for (const [task, count] of [['policy-after-commands', 4], ['interrupted', 1], ['refusal', 0]]) {
    messages.push(user(task))
    for (let i = 0; i < count; i++) {
      const action = await step(messages)
      messages.push(action.message(), await receipt(action))
    }
    const failed = await step(messages)
    assert.equal(failed.finish.failure.code, 'PI_AI_ERROR')
    assert.match(failed.finish.failure.message, /app-server/)
    assert.match(failed.finish.failure.message, /线程已保留/)
    assert.equal(failed.finish.failure.message.includes('已完成工具操作'), count > 0)
    await codex.endTurn(agent.session.id)
    assert.equal(codex.hasPendingTurn(agent.session.id), false)
    assert.equal((await step(messages)).finish.kind, 'error', 'unchanged input cannot initiate another turn')
    assert.equal(state.processCount, 1)
  }
  assert.deepEqual(codex.events(agent.session.id).map(e => [e.stage, e.threadOrigin, e.retry]), [
    ['after-tool', 'fresh', false], ['after-tool', 'continued', false], ['before-tool', 'continued', false],
  ])
  messages.push(createUserMessage({ content: [], source: { kind: 'retry', rpcId: 'manual-2' } }))
  const next = data(await step(messages))
  assert.equal(next.turns, 4)
  assert.equal(next.input.length, 1)
  assert.match(next.input[0].text, /Do not repeat/)
  assert.deepEqual(http, [])
  assert.ok((await ring.list()).keys.every(k => !k.disabled))
})

for (const change of ['idle', 'sandbox', 'group', 'key']) test('a manual retry after a policy refusal starts cold after a change to ' + change, async t => {
  const { step, receipt, state, agent, codex, ring } = await setup(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const messages = [user('interrupted')]
  const action = await step(messages)
  messages.push(action.message(), await receipt(action))
  assert.equal((await step(messages)).finish.kind, 'error')
  await codex.endTurn(agent.session.id)
  assert.equal(codex.stats().live, 1)
  if (change === 'idle') {
    t.mock.timers.tick(5 * 60_000)
    assert.equal(codex.stats().live, 0)
  } else if (change === 'sandbox') state.mode = 'workspace-write'
  else if (change === 'group') state.groups = ['codex-sale']
  else {
    await ring.add('fixture-new-credential', 'second')
    await ring.select((await ring.list()).keys.find(k => k.label === 'second').id)
  }
  assert.equal((await step(messages)).finish.kind, 'error')
  assert.equal(state.processCount, 1)
  messages.push(createUserMessage({ content: [], source: { kind: 'retry', rpcId: 'manual-1' } }))
  const next = data(await step(messages))
  assert.match(next.input[0].text, /Prior conversation for context/)
  assert.match(next.input[0].text, /Previous run interrupted/)
  assert.match(next.input.at(-1).text, /Do not repeat/)
  assert.equal(next.input.length, 2)
  assert.equal(state.processCount, 2)
})

test('a refusal before the next tool cannot turn interrupted work back into a new instruction on cold start', async t => {
  const { step, receipt, agent, codex, state } = await setup(t)
  const messages = [user('interrupted')]
  const action = await step(messages)
  messages.push(action.message(), await receipt(action))
  assert.equal((await step(messages)).finish.kind, 'error')
  await codex.closeSession(agent.session.id)
  messages.push(user('refusal'))
  assert.equal((await step(messages)).finish.kind, 'error')
  assert.equal(codex.stats().live, 0)
  const next = data(await step([...messages, user('只核对结果')]))
  assert.match(next.input[0].text, /Previous run interrupted/)
  assert.ok(!next.input.some(item => item.text === 'interrupted'))
  assert.equal(next.input.at(-1).text, '只核对结果')
  assert.equal(state.processCount, 3)
})

test('a pending native receipt plus user input cannot cross into HTTP if the key group changes', async t => {
  const { step, state, receipt, http } = await setup(t)
  const messages = [user('sequence')]
  const action = await step(messages)
  messages.push(action.message(), await receipt(action), user('adjust this'))
  state.groups = ['azure-officially']
  assert.equal((await step(messages)).finish.kind, 'error')
  assert.deepEqual(http, [])
})

const checkpoint = id => createUserMessage({
  source: { kind: 'compact-checkpoint', compactionId: id },
  content: [{ type: 'text', text: 'Summary ' + id }],
})

function replaceThroughReceipt(session, receipt) {
  const summary = checkpoint('overflow')
  const end = { seq: 1, type: 'tool/result', data: { message: receipt } }
  const replacement = {
    seq: 2, type: 'user/message', data: summary,
    surfaceOp: { op: 'replace', startSeq: 0, endSeq: 1 }, sourceEventSeqs: [0, 1],
  }
  session.surface = { nodes: [2] }
  session.eventAt = seq => [undefined, end, replacement][seq]
  return { summary, end, replacement }
}

test('after compaction a confirmed receipt anchors an explicit follow-up on the retained CLI', async t => {
  const { step, state, receipt, codex, agent } = await setup(t)
  state.mode = 'workspace-write'
  const task = user('post-tool-stream')
  const action = await step([task])
  const messages = [checkpoint('prefix'), action.message(), await receipt(action)]
  const failed = await step(messages)
  assert.match(failed.finish.failure.message, /原线程已保留/)
  await codex.endTurn(agent.session.id)
  assert.equal((await step(messages)).finish.kind, 'error')
  assert.equal((await step([task])).finish.kind, 'error')
  const next = data(await step([...messages, user('only report saved results')]))
  assert.equal(next.turns, 2)
  assert.deepEqual(next.input, [{ type: 'text', text: 'only report saved results' }])
  assert.equal(state.processCount, 1)
})

test('policy refusals distinguish fresh, live, restored and cross-model turns without recording history', async t => {
  const { step, state, agent, codex, receipt } = await setup(t)
  const latest = () => codex.events(agent.session.id).at(-1)
  const first = user('private task')
  const answer = (await step([first])).message()
  const messages = [first, answer, user('policy-after-commands')]
  for (const expected of ['completed', 'failed', 'completed', 'completed']) {
    const call = await step(messages)
    const result = await receipt(call)
    assert.ok(result.content[0].text.startsWith(expected))
    messages.push(call.message(), result)
  }
  const failed = await step(messages)
  assert.match(failed.finish.failure.message, /Request ID 01M4Q6FJ05BX8Z4SWZ01RXSNSS/)
  assert.equal(latest().stage, 'after-tool')
  assert.equal(latest().status, 403)
  assert.equal(latest().kind, 'client-policy')
  assert.equal(latest().threadOrigin, 'continued')
  assert.equal((await step(messages)).finish.kind, 'error')
  assert.equal(state.processCount, 1)
  const mixed = { ...answer, source: { ...answer.source, model: 'gpt-6.3-astra' } }
  for (const [prefix, expected] of [
    [[], 'fresh'], [[first], 'multiple-inputs'], [[first, answer], 'history'],
    [[first, mixed], 'cross-model'], [[checkpoint('private summary'), first, mixed], 'checkpoint'],
  ]) {
    assert.equal((await step([...prefix, user('refusal')])).finish.kind, 'error')
    assert.equal(latest().threadOrigin, expected)
  }
  const log = JSON.stringify(codex.events(agent.session.id))
  for (const secret of [key, agent.session.id, 'private task', 'private summary', 'gpt-6.3-astra', 'measurement.txt']) {
    assert.ok(!log.includes(secret))
  }
})

test('steering after repeated compaction never replays summarized work, retained input or receipts', async t => {
  const { step, state, receipt, codex } = await setup(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let messages = [user('sequence')]
  const expected = []
  for (let n = 1; n <= 10; n++) {
    const action = await step(messages)
    assert.equal(action.call?.name, CODEX_TOOL, action.finish.failure?.message)
    assert.equal(JSON.parse(action.call.arguments).detail, 'echo ' + n)
    const shown = await receipt(action)
    // DSH is still working on this turn, not idle, while it compacts.
    t.mock.timers.tick(5 * 60_000 + 1)
    assert.equal(codex.stats().live, 1)
    const text = 'additional input ' + n
    messages = [checkpoint('cp-' + n), user('retained older input'), action.message(), shown,
      user('host reminder', 'runtime-context'), user(text)]
    expected.push([{ type: 'text', text }])
  }
  const final = await step(messages)
  assert.deepEqual(data(final), { notes: expected, turns: 1, text: 'sequence' })
  assert.equal(state.processCount, 1)
  // At the next ordinary turn the host's new checkpoint is authoritative.
  const next = data(await step([...messages, final.message(), user('next question')]))
  assert.equal(state.processCount, 2)
  assert.match(next.input[0].text, /Summary cp-10/)
  assert.deepEqual(next.input.at(-1), { type: 'text', text: 'next question' })
})

test('compaction at a steering pause delivers only input admitted after the pause', async t => {
  const { step, agent, receipt, state, codex } = await setup(t)
  agent.inbox = { nextStep: [] }
  state.activity = () => {
    if (agent.inbox.nextStep.length) return
    agent.inbox.nextStep.push(user('steer after summary'))
    codex.wakeForSteering(agent.session.id)
  }
  const paused = await step([user('wait')])
  state.activity = undefined
  const messages = [checkpoint('steer'), paused.message(), ...agent.inbox.nextStep.splice(0)]
  const action = await step(messages)
  assert.equal(action.call?.name, CODEX_TOOL, action.finish.failure?.message)
  const end = await step([...messages, action.message(), await receipt(action)])
  assert.deepEqual(data(end).notes, [[{ type: 'text', text: 'steer after summary' }]])
  assert.equal(state.processCount, 1)
})

test('a summary cannot authorize a stale tool result or explain a missing user without a new checkpoint', async t => {
  const { step, state, receipt } = await setup(t)
  const action = await step([checkpoint('before'), user('action')])
  const shown = await receipt(action)
  for (const messages of [
    [action.message(), shown],
    [checkpoint('before'), action.message(), shown],
    [checkpoint('after'), action.message(), { ...shown, toolCallId: 'codex_item_wrong' }],
    [checkpoint('after'), action.message(), { ...shown, source: { kind: 'user' } }],
    [action.message(), shown, checkpoint('after')],
  ]) {
    const rejected = await step(messages)
    assert.match(rejected.finish.failure?.message ?? '', /expired/)
  }
  assert.equal(state.processCount, 1)
  const end = await step([checkpoint('after'), action.message(), shown])
  assert.equal(end.answer, 'command complete')
  const replay = await step([checkpoint('after'), action.message(), shown])
  assert.match(replay.finish.failure?.message ?? '', /expired/)
  assert.equal(state.processCount, 1)
})

test('a compacted tool continuation is rejected after changing the sandbox', async t => {
  const { step, state, receipt, codex } = await setup(t)
  const action = await step([user('action')])
  const shown = await receipt(action)
  state.mode = 'workspace-write'
  const rejected = await step([checkpoint('after'), action.message(), shown, user('do not resend')])
  assert.match(rejected.finish.failure?.message ?? '', /expired/)
  assert.equal(codex.stats().live, 0)
  assert.equal(state.processCount, 1)
})

for (const [prompt, expected] of [
  ['oversize-final', 'Saved [result](result.txt) [redacted]'],
  ['oversize-silent', 'Codex CLI 本轮已结束，未返回额外文字。请查看上方工具结果。'],
]) test('a host overflow delivers only the completed reply once after compaction: ' + prompt, async t => {
  const { step, receipt, codex, state } = await setup(t)
  const first = user(prompt)
  const call = await step([first])
  const pair = [call.message(), await receipt(call)]
  const stop = await step([first, ...pair])
  assert.equal(stop.finish.failure.code, 'CONTEXT_WINDOW_EXCEEDED')
  assert.equal(stop.answer, expected)
  const compacted = [checkpoint('compressed'), ...pair, user('host reminder', 'runtime-context')]
  const recovered = await step(compacted)
  assert.equal(recovered.finish.kind, 'stop', recovered.finish.failure?.message)
  assert.equal(recovered.answer, expected)
  assert.equal(recovered.call, undefined)
  assert.equal(recovered.usage.totalTokens, 0)
  assert.equal((await step(compacted)).finish.kind, 'error')
  assert.deepEqual(codex.stats(), { live: 0, opened: 1, continued: 0 })
  assert.equal(state.processCount, 1)
})

async function overflowAtSteeringPause(t) {
  const fx = await setup(t)
  const { step, agent, state, codex, receipt } = fx
  agent.inbox = { nextStep: [], nextTurn: [user('next task')] }
  const first = user('oversize-steer')
  const before = checkpoint('before')
  const action = await step([before, first])
  const pair = [action.message(), await receipt(action)]
  state.activity = () => {
    state.activity = undefined
    agent.inbox.nextStep.push(user('new instruction'))
    codex.wakeForSteering(agent.session.id)
  }
  const failed = await step([before, first, ...pair])
  assert.equal(failed.finish.failure?.code, 'CONTEXT_WINDOW_EXCEEDED')
  assert.equal(codex.hasPendingTurn(agent.session.id), true)
  return { ...fx, pair, first }
}

test('a checkpoint covering the receipt resumes the same Codex turn with only the admitted steering input', async t => {
  const { step, agent, state, pair, http } = await overflowAtSteeringPause(t)
  const { summary } = replaceThroughReceipt(agent.session, pair[1])
  const end = await step([summary, user('host context', 'runtime-context'), ...agent.inbox.nextStep.splice(0)])
  assert.deepEqual(data(end), { notes: [[{ type: 'text', text: 'new instruction' }]], turns: 1, text: 'oversize-steer' })
  assert.equal(end.call, undefined)
  assert.equal(state.processCount, 1)
  assert.deepEqual(http, [])
})

for (const change of ['stale', 'source', 'uncited', 'append', 'receipt', 'ticket', 'permissions', 'new input']) {
  test('an overflow checkpoint cannot restore an unrelated Codex reply: ' + change, async t => {
    const { step, agent, receipt, state, codex, http } = await setup(t)
    const first = user('oversize-final')
    const action = await step([first])
    const result = await receipt(action)
    assert.equal((await step([first, action.message(), result])).finish.failure.code, 'CONTEXT_WINDOW_EXCEEDED')
    const { summary, end, replacement } = replaceThroughReceipt(agent.session, result)
    const messages = [summary]
    if (change === 'stale') agent.session.surface.nodes = []
    if (change === 'source') replacement.data = { ...summary, source: checkpoint('different').source }
    if (change === 'uncited') replacement.sourceEventSeqs = [0]
    if (change === 'append') replacement.surfaceOp = 'append'
    if (change === 'receipt') end.data.message = { ...result, id: 'other' }
    if (change === 'ticket') end.data.message = { ...result, toolCallId: 'codex_item_other' }
    if (change === 'permissions') state.mode = 'workspace-write'
    if (change === 'new input') messages.push(user('different task'))
    const rejected = await step(messages)
    assert.match(rejected.finish.failure?.message ?? '', /expired/)
    assert.equal(rejected.answer, '')
    assert.equal(rejected.call, undefined)
    assert.equal(state.processCount, 1)
    assert.equal(codex.stats().live, 0)
    assert.deepEqual(http, [])
  })
}

for (const admitted of [false, true]) test('overflow at a steering pause resumes the same turn with input ' +
  (admitted ? 'admitted during compaction' : 'still queued'), async t => {
  const { step, agent, state, codex, pair, http } = await overflowAtSteeringPause(t)
  const messages = [checkpoint('new'), user('retained older input'), ...pair, user('host reminder', 'runtime-context')]
  if (!admitted) {
    // Only the failed attempt was recorded. DSH has no assistant pause yet.
    const pause = await step(messages)
    assert.equal(pause.finish.kind, 'stop', pause.finish.failure?.message)
    assert.equal(pause.usage.totalTokens, 0)
    assert.equal(pause.call, undefined)
    assert.equal(codex.hasPendingTurn(agent.session.id), true)
    assert.match((await step(messages)).finish.failure?.message ?? '', /expired/)
    messages.push(pause.message())
  }
  messages.push(...agent.inbox.nextStep.splice(0))
  const end = await step(messages)
  assert.deepEqual(data(end), { notes: [[{ type: 'text', text: 'new instruction' }]], turns: 1, text: 'oversize-steer' })
  assert.equal(end.call, undefined)
  assert.equal(agent.inbox.nextTurn.length, 1)
  assert.equal(codex.hasPendingTurn(agent.session.id), false)
  assert.equal((await step(messages)).finish.kind, 'error', 'the same input cannot start another native turn')
  assert.equal((await step([checkpoint('again'), ...pair])).finish.kind, 'error')
  assert.equal(state.processCount, 1)
  assert.deepEqual(http, [])
  await codex.endTurn(agent.session.id)
  const next = data(await step([...messages, end.message(), agent.inbox.nextTurn.shift()]))
  assert.deepEqual(next.input.at(-1), { type: 'text', text: 'next task' })
})

for (const change of ['same history', 'no checkpoint', 'receipt', 'ticket', 'source', 'checkpoint order', 'permissions', 'binary', 'turn end']) {
  test('an overflowed steering pause cannot authorize a mismatched retry: ' + change, async t => {
    const { step, agent, codex, pair: [call, shown], first, state } = await overflowAtSteeringPause(t)
    const summary = checkpoint('changed')
    let messages = [summary, call, shown]
    if (change === 'same history') messages = [checkpoint('before'), first, call, shown]
    if (change === 'no checkpoint') messages = [first, call, shown]
    if (change === 'receipt') messages[2] = { ...shown, id: 'other' }
    if (change === 'ticket') messages[2] = { ...shown, toolCallId: 'codex_item_other' }
    if (change === 'source') messages[2] = { ...shown, source: { kind: 'user' } }
    if (change === 'checkpoint order') messages = [call, shown, summary]
    if (change === 'permissions') state.mode = 'workspace-write'
    if (change === 'binary') state.revision = 2
    if (change === 'turn end') await codex.endTurn(agent.session.id)
    const rejected = await step(messages)
    assert.match(rejected.finish.failure?.message ?? '', /expired/)
    assert.equal(rejected.call, undefined)
    assert.equal(state.processCount, 1)
    assert.equal(agent.inbox.nextStep.length, 1)
  })
}

for (const changed of ['unchanged history', 'receipt', 'permissions', 'binary', 'turn end', 'native error']) {
  test('a final answer cannot be redelivered after ' + changed, async t => {
    const { step, receipt, codex, agent, state } = await setup(t)
    const first = user(changed === 'native error' ? 'native-overflow' : 'oversize-final')
    const call = await step([first])
    const result = await receipt(call)
    const messages = [first, call.message(), result]
    const failed = await step(messages)
    assert.equal(failed.finish.kind, 'error')
    if (changed === 'turn end') await codex.endTurn(agent.session.id)
    if (changed === 'binary') state.revision = 2
    if (changed === 'permissions') state.mode = 'workspace-write'
    if (changed !== 'unchanged history') messages[0] = checkpoint('new-checkpoint')
    if (changed === 'receipt') messages[2] = { ...result, id: 'another-result' }
    const next = await step(messages)
    assert.equal(next.finish.kind, 'error')
    assert.equal(next.answer, '')
    assert.equal(next.call, undefined)
    assert.equal(state.processCount, 1)
  })
}

test('a GPT window change waits for the Codex receipts, then applies to the next task', async t => {
  const { step, state, adapter, receipt, codex } = await setup(t)
  const messages = [user('action')]
  const action = await step(messages)
  messages.push(action.message(), await receipt(action))
  state.window = '400k'
  const medium = await adapter.prepareCall('packycode', model)
  assert.equal(medium.model.context.contextWindow, 400_000)
  const end = await step(messages, {}, medium)
  assert.equal(end.answer, 'command complete', end.finish.failure?.message)
  assert.equal(codex.stats().opened, 1)
  messages.push(end.message(), user('next'))
  const next = await step(messages, {}, medium)
  assert.equal(data(next).contextWindow, 400_000)
  assert.equal(codex.stats().opened, 2)
  state.window = '1m'
  const large = await adapter.prepareCall('packycode', model)
  const last = data(await step([...messages, next.message(), user('another')], {}, large))
  assert.equal(last.contextWindow, 1_050_000)
  assert.equal(codex.stats().opened, 3)
})

test('all HTTP error shapes retain a structured 403 with a generic terminal frame', async t => {
  for (const kind of ['httpConnectionFailed', 'responseStreamConnectionFailed', 'responseStreamDisconnected', 'responseTooManyFailedAttempts']) {
    const frame = { message: 'Forbidden', codexErrorInfo: { [kind]: { httpStatusCode: 403 } } }
    assert.deepEqual(codexFailureFacts(frame, key), { status: 403, policy: false })
    assert.deepEqual(codexFailureFacts({ message: 'Failed', codexErrorInfo: 'other' }, key, frame), { status: 403, policy: false })
    assert.deepEqual(codexFailureFacts({ message: 'Failed', data: frame }, key), { status: 403, policy: false })
  }
  const { step, codex, agent, state } = await setup(t)
  const failure = await step([user('structured-refusal')])
  assert.equal(failure.finish.failure.code, 'PI_AI_ERROR')
  assert.deepEqual(codex.events(agent.session.id).map(e => [e.status, e.kind, e.retry]), [[403, 'forbidden', false]])
  assert.equal(state.processCount, 1)
})

test('normal chat inherits both CLI defaults and a lower ceiling disables nested HTTP retries', async t => {
  const limits = []
  const { step, state, agent } = await setup(t, { launch(program, args, options) {
    const config = readFileSync(join(options.cwd, 'config.toml'), 'utf8')
    limits.push(config.split('\n').filter(line => line.includes('_max_retries')))
    return spawn(program, args, options)
  } })
  const messages = [user('first')]
  messages.push((await step(messages)).message(), user('second'))
  state.maxRetries = 2
  messages.push((await step(messages)).message(), user('transient'))
  state.maxRetries = 0
  assert.equal((await step(messages)).finish.kind, 'error')
  state.maxRetries = 100
  state.plan = true
  await step([user('plan')])
  state.plan = false
  const title = dshTitleRequest(['title'], { model, sessionId: agent.session.id })
  await step(title.messages, title)
  const off = ['request_max_retries = 0', 'stream_max_retries = 0']
  assert.deepEqual(limits, [[], ['request_max_retries = 0', 'stream_max_retries = 2'], off, off, off])
})

test('successive safe CLI transport retries stay inside the original native turn', async t => {
  const { step, agent, codex, state } = await setup(t)
  const answer = data(await step([user('native-network-burst')]))
  assert.equal(answer.turns, 1)
  assert.equal(state.processCount, 1)
  assert.deepEqual(codex.events(agent.session.id).map(e => [e.retrySource, e.status, e.attempt, e.outcome]), [
    ['cli', 503, 1, 'recovered'], ['cli', 502, 2, 'recovered'], ['cli', 504, 3, 'recovered'],
  ])
})

test('zero disallows a native retry even if an older CLI ignores the setting', async t => {
  const { step, agent, codex, state } = await setup(t)
  state.maxRetries = 0
  const result = await step([user('native-network-burst')])
  assert.equal(result.finish.kind, 'error')
  assert.equal(codex.events(agent.session.id).some(e => e.retry), false)
  assert.equal(codex.stats().live, 0)
})

for (const prompt of ['stream-first', 'stream-after-tool']) test('the CLI can recover the same request without repeating the turn: ' + prompt, async t => {
  const { step, receipt, agent, state, codex, http } = await setup(t)
  state.mode = 'workspace-write'
  const messages = [user(prompt)]
  const first = await step(messages)
  const after = prompt === 'stream-after-tool'
  assert.equal(!!first.call, after)
  const answer = after ? await step([...messages, first.message(), await receipt(first)]) : first
  assert.equal(answer.answer, 'native success')
  const events = codex.events(agent.session.id)
  assert.deepEqual(events.map(e => [e.kind, e.status, e.retrySource, e.outcome, e.toolCount]), [
    ['client-policy', 403, 'cli', 'recovered', after ? 1 : undefined],
  ])
  assert.equal(events[0].requestId, '01M4Q6FJ05BX8Z4SWZ01RXSNSS')
  assert.ok(!JSON.stringify(events).includes(key))
  const next = data(await step([...messages, answer.message(), user('followup')]))
  assert.equal(next.turns, 2)
  assert.equal(state.processCount, 1)
  assert.deepEqual(http, [])
})

for (const prompt of ['stream-bare', 'stream-plan', 'stream-group', 'stream-redistribution', 'stream-abuse', 'stream-partial']) {
  test('stop the native retry on a terminal denial or partial output: ' + prompt, async t => {
    const { step, agent, codex, ring, http } = await setup(t)
    const result = await step([user(prompt)])
    assert.equal(result.finish.failure.code, 'PI_AI_ERROR')
    assert.ok(!result.answer.includes('native success'))
    assert.ok(!JSON.stringify(result).includes(key))
    assert.deepEqual(codex.events(agent.session.id).map(e => [e.status, e.retry]), [[403, false]])
    assert.equal(codex.stats().live, 0)
    assert.ok((await ring.list()).keys.every(k => !k.disabled))
    assert.deepEqual(http, [])
  })
}

for (const [prompt, reason] of [['stream-auth', 'invalid-key'], ['stream-quota', 'quota']]) {
  test('a stopped CLI retry retains the selected credential failure without forwarding details: ' + prompt, async t => {
    const { step, agent, codex, ring, http } = await setup(t)
    const result = await step([user(prompt)])
    assert.equal(result.finish.kind, 'error')
    assert.ok(!JSON.stringify(result).includes(key))
    assert.equal(codex.events(agent.session.id).some(e => e.retry), false)
    assert.equal(codex.stats().live, 0)
    assert.deepEqual(http, [])
    const accounts = (await ring.list()).keys
    assert.ok(!accounts[0].disabled)
    assert.equal(accounts[1].disabledReason, reason)
  })
}

test('a native retry never gets a second plugin continuation on a later connection failure', async t => {
  const { step, agent, codex } = await setup(t)
  assert.equal((await step([user('stream-exhausted')])).finish.kind, 'error')
  assert.deepEqual(codex.events(agent.session.id).map(e => [e.status, e.retrySource, e.outcome]), [
    [403, 'cli', 'failed'], [503, undefined, undefined],
  ])
})

test('retries on one prompt are marked recovered or failed independently', async t => {
  const { step, codex, agent } = await setup(t)
  const first = user('retry')
  const reply = await step([first])
  const second = await step([first, reply.message(), user('native-then-failed')])
  assert.equal(second.finish.kind, 'error')
  assert.deepEqual(codex.events(agent.session.id).map(e => [e.status, e.retrySource, e.attempt, e.outcome]), [
    [503, 'cli', 1, 'recovered'], [503, 'cli', 1, 'failed'], [403, undefined, undefined, undefined],
  ])
})

test('an explicit policy error survives an exit before turn/completed without exposing details', async t => {
  const { step, codex, agent } = await setup(t)
  const result = await step([user('exit-refusal')])
  const id = '01M4Q6FJ05BX8Z4SWZ01RXSNSS'
  assert.ok(result.finish.failure.message.includes(id))
  const events = codex.events(agent.session.id)
  assert.deepEqual(events.map(e => [e.status, e.kind, e.requestId, e.retry]), [[403, 'client-policy', id, false]])
  assert.ok(!JSON.stringify([result, events]).includes(key))
  assert.equal(codex.stats().live, 0)
})

for (const prompt of ['echo-first', 'lost-ack', 'end-echo', 'missing-echo', 'foreign-echo', 'missing-refused', 'cancelled-steer']) {
  test('steer delivery uses the matching user item exactly once: ' + prompt, async t => {
    const { step, codex, agent, receipt, state } = await setup(t)
    const messages = [user(prompt)]
    const action = await step(messages)
    messages.push(action.message(), await receipt(action), user('private addition'), user('private addition'))
    const end = await step(messages)
    const accepted = ['echo-first', 'lost-ack', 'end-echo'].includes(prompt)
    const events = codex.events(agent.session.id)
    const steers = events.filter(e => e.kind === 'steering')
    assert.deepEqual(steers.map(e => [e.submitted, e.confirmed, e.outcome]),
      [[2, accepted ? 2 : 0, accepted ? 'confirmed' : 'unconfirmed']])
    assert.equal(codex.events('unrelated').length, 0)
    assert.ok(!JSON.stringify(events).includes('private addition'))
    assert.ok(!JSON.stringify(events).includes(agent.session.id))
    if (accepted) assert.equal(end.finish.kind, 'stop')
    else {
      assert.match(end.finish.failure.message, /未确认补充消息/)
      if (prompt === 'missing-refused') {
        assert.match(end.finish.failure.message, /网关拒绝/)
        assert.ok(events.some(e => e.status === 403 && !e.retry))
      }
      assert.equal((await step(messages)).finish.kind, 'error')
    }
    assert.equal(state.processCount, 1)
  })
}

test('before any tool, a transient failure can continue once without reposting the input', async t => {
  const { step, codex, agent, state, http } = await setup(t)
  const answer = data(await step([user('transient')], { reasoningEffort: 'low' }))
  assert.deepEqual(answer, { turns: 2, text: 'transient', effort: 'low', serviceTier: 'default', notes: [] })
  assert.deepEqual(codex.events(agent.session.id).map(e => [e.stage, e.retrySource, e.outcome, e.attempt]), [
    ['before-tool', 'continuation', 'recovered', 1],
  ])
  assert.equal(state.processCount, 1)
  assert.equal(state.failure, undefined)
  assert.deepEqual(http, [])
})

for (const prompt of ['after-read', 'recover-steer']) {
  test('a failed read-only turn cannot start a second tool via an empty continuation: ' + prompt, async t => {
    const starts = [], steers = []
    const { step, codex, agent, receipt, state, http } = await setup(t, { launch(...args) {
      const child = spawn(...args)
      const write = child.stdin.write
      child.stdin.write = function (chunk, ...rest) {
        const frame = JSON.parse(chunk)
        if (frame.method === 'turn/start') starts.push(frame.params.input)
        if (frame.method === 'turn/steer') steers.push(frame.params.input)
        return write.call(this, chunk, ...rest)
      }
      return child
    } })
    const messages = [user(prompt)]
    const first = await step(messages)
    messages.push(first.message(), await receipt(first))
    const steered = prompt === 'recover-steer'
    if (steered) messages.push(user('hold the previous note'))
    const failed = await step(messages)
    assert.equal(failed.finish.failure.code, 'PI_AI_ERROR')
    assert.equal(failed.call, undefined)
    assert.match(failed.finish.failure.message, /原线程已保留/)
    assert.equal((await step(messages)).finish.kind, 'error')
    assert.deepEqual(starts, [[{ type: 'text', text: prompt }]])
    const events = codex.events(agent.session.id)
    assert.equal(events.some(e => e.retry), false)
    if (steered) assert.equal(events.find(e => e.kind === 'steering').confirmed, 1)
    await codex.endTurn(agent.session.id)
    assert.equal(data(await step([...messages, user('summarize only')])).turns, 2)
    assert.deepEqual(starts.slice(1), [[{ type: 'text', text: 'summarize only' }]])
    assert.deepEqual(steers, steered ? [[{ type: 'text', text: 'hold the previous note' }]] : [])
    assert.equal(state.processCount, 1)
    assert.deepEqual(http, [])
  })
}

for (const [prompt, status] of [['exhausted', 502], ['then-forbidden', 403]]) {
  test('a second failure ends recovery and records its own status: ' + prompt, async t => {
    const { step, codex, agent, state } = await setup(t)
    const end = await step([user(prompt)])
    assert.equal(end.finish.kind, 'error')
    assert.deepEqual(codex.events(agent.session.id).map(e => [e.status, e.retry, e.outcome]), [
      [503, true, 'failed'], [status, false, undefined],
    ])
    assert.equal(state.processCount, 1)
  })
}

for (const prompt of ['unrecorded', 'partial', 'inflight', 'after-read']) {
  test('never auto-continue an uncertain input, answer or side effect: ' + prompt, async t => {
    const { step, state, receipt, agent, codex } = await setup(t)
    if (prompt === 'after-read') state.mode = 'workspace-write'
    const messages = [user(prompt)]
    const first = await step(messages)
    const end = first.call ? await step([...messages, first.message(), await receipt(first)]) : first
    assert.equal(end.finish.kind, 'error')
    assert.equal(codex.events(agent.session.id).some(e => e.retry), false)
    assert.equal(state.processCount, 1)
  })
}

test('permission changes after the tool receipt stop the continuation', async t => {
  const { step, state, agent, codex, receipt } = await setup(t)
  const messages = [user('after-read')]
  const first = await step(messages)
  messages.push(first.message(), await receipt(first))
  state.mode = 'workspace-write'
  const result = await step(messages)
  assert.equal(result.finish.kind, 'error')
  assert.equal(codex.events(agent.session.id).some(e => e.retry), false)
  assert.equal(state.processCount, 1)
})

test('a later refusal cannot relabel an earlier recovered step or duplicate its receipt', async t => {
  const { step, agent, codex, receipt } = await setup(t)
  const messages = [user('recovered-before-refusal')]
  const action = await step(messages)
  const end = await step([...messages, action.message(), await receipt(action)])
  assert.equal(end.finish.kind, 'error')
  assert.deepEqual(codex.events(agent.session.id).map(e => [e.status, e.outcome, e.toolCount]), [
    [503, 'recovered', undefined], [403, undefined, 1],
  ])
})

test('late input on a failed tool turn cannot trigger automatic work or consume queued input', async t => {
  const { step, receipt, agent, codex } = await setup(t)
  const queued = user('queued')
  agent.inbox = { nextStep: [], nextTurn: [queued] }
  const messages = [user('after-read')]
  const action = await step(messages)
  messages.push(action.message(), await receipt(action))
  await delay(30)
  messages.push(user('late addition'))
  const answer = await step(messages)
  assert.equal(answer.finish.kind, 'error')
  assert.match(answer.finish.failure.message, /未确认补充消息/)
  assert.equal(answer.call, undefined)
  assert.equal((await step(messages)).finish.kind, 'error')
  assert.deepEqual(agent.inbox.nextTurn, [queued])
  assert.equal(codex.stats().live, 0)
  assert.equal(codex.events(agent.session.id).some(e => e.retry), false)
})

test('an in-progress native retry is cancelled with the owning session', async t => {
  const { step, agent, codex } = await setup(t)
  const input = step([user('retry-running')])
  const events = () => codex.events(agent.session.id)
  for (let i = 0; i < 100 && !events().length; i++) await delay(20)
  assert.equal(events()[0]?.outcome, 'pending')
  await codex.closeSession(agent.session.id)
  const result = await input
  assert.notEqual(result.finish.kind, 'stop')
  assert.equal(events()[0]?.outcome, 'cancelled')
  assert.equal(codex.stats().live, 0)
})

test('transient recovery uses a narrow allowlist even when the terminal frame is generic', () => {
  const frame = status => ({ codexErrorInfo: { httpConnectionFailed: { httpStatusCode: status } } })
  const generic = { codexErrorInfo: 'other', message: 'Failed' }
  for (const status of [null, 502, 503, 504]) assert.equal(transientCodexFailure(generic, frame(status), key), true)
  for (const status of [401, 403, 408, 429, 500, '403', undefined]) assert.equal(transientCodexFailure(generic, frame(status), key), false)
  for (const message of ['请使用标准 Codex 客户端', 'forbidden', 'usage_not_included', 'quota exhausted', 'HTTP 403']) {
    assert.equal(transientCodexFailure({ message }, frame(503), key), false)
  }
  assert.equal(transientCodexFailure({ message: 'stream disconnected before completion: error sending request' }, null, key), true)
  assert.equal(transientCodexFailure(frame(502), frame(403), key), false)
  assert.equal(transientCodexFailure({ message: 'HTTP 503 temporary' }, null, key), false)
})
