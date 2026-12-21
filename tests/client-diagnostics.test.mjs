import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import * as react from 'react'
import * as jsx from 'react/jsx-runtime'
import TestRenderer from 'react-test-renderer'

import { zh } from '../src/client-copy.js'

const { act, create } = TestRenderer
const settle = () => act(async () => { await new Promise(resolve => setImmediate(resolve)) })
const text = node => typeof node === 'string' ? node : node.children.map(text).join('')

const SESSIONS = [
  { id: 'session-new', createdAt: '2026-10-15T13:20:00.000Z', live: true, folder: 'project-a' },
  { id: 'session-old', createdAt: '2026-10-14T08:05:00.000Z', live: false, folder: 'project-b' },
]

/** The built settings page against a channel that answers the diagnostics endpoints. */
async function diagnosticsFixture(t, { clipboard = true, codex, codexUsage } = {}) {
  const calls = []
  const copied = []
  const answers = {
    status: () => ({ activeId: null, writable: true, hosts: {}, defaults: {}, keys: [] }),
    balance: () => ({ activeId: null, fetchedAt: 1, keys: [] }),
    groups: () => ({ keys: [], descriptions: {} }),
    'diagnostics/sessions': () => ({ sessions: SESSIONS }),
    'diagnostics/session': payload => ({ format: 'packycode-diagnostics/1', session: { id: payload.sessionId }, totals: { steps: 3, maxTokenSteps: 1 }, codex, codexUsage }),
  }
  const rpc = { async call(channel, endpoint, payload) {
    assert.equal(channel, '/packycode-api')
    calls.push({ endpoint, payload: structuredClone(payload) })
    const answer = answers[endpoint]
    return answer === undefined
      ? { ok: false, error: { code: 'packycode/request-failed', message: 'PackyCode fixture: not under test', details: {} } }
      : { ok: true, value: structuredClone(answer(payload)) }
  } }
  let client
  const slots = new Map()
  const window = {
    __ModuleLoader__: { load(spec) { client = spec.factory(name => name === 'react' ? react : jsx) } },
    setInterval: () => 0, clearInterval() {}, setTimeout: () => 0,
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
  }
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window, Event: class { constructor(type) { this.type = type } },
    document: { head: { append() {} }, createElement: () => ({ dataset: {}, remove() {} }) },
    navigator: clipboard ? { clipboard: { writeText: async value => { copied.push(value) } } } : {},
  })
  client.apply({
    locale: { register() {}, bind: () => key => zh[key] }, effect: fn => fn(),
    get: name => name === 'connection' ? { rpc } : undefined, inject() {},
    slots: { inject: (_name, fn) => fn(), register(spec, component) { slots.set(spec.id ?? spec.key, { spec, component }) } },
  })
  const section = slots.get('packycode-api')
  let root
  await act(async () => { root = create(react.createElement(section.component, section.spec.inject())) })
  await settle()
  t.after(() => act(async () => root.unmount()))
  const card = () => root.root.find(node => node.type === 'section'
    && node.findAll(child => child.type === 'h3' && text(child) === zh.diagTitle).length === 1)
  const button = label => card().find(node => node.type === 'button' && text(node) === label)
  return {
    calls, copied, card, button,
    select: () => card().find(node => node.type === 'select'),
    report: () => card().findAll(node => node.type === 'textarea')[0],
    click: async label => { await act(async () => button(label).props.onClick()); await settle() },
  }
}

test('the diagnostics card lists recent sessions, newest selected', async t => {
  const page = await diagnosticsFixture(t)
  const options = page.select().findAll(node => node.type === 'option')
  assert.deepEqual(options.map(option => option.props.value), ['session-new', 'session-old'])
  assert.match(text(options[0]), /project-a · 进行中$/u)
  assert.equal(page.select().props.value, 'session-new')
  assert.equal(page.report(), undefined, 'nothing is generated until asked')
})

test('generating reads the chosen session and copying sends the exact report', async t => {
  const page = await diagnosticsFixture(t)
  await act(async () => page.select().props.onChange({ target: { value: 'session-old' } }))
  await page.click(zh.diagGenerate)
  assert.deepEqual(page.calls.filter(call => call.endpoint === 'diagnostics/session'), [{ endpoint: 'diagnostics/session', payload: { sessionId: 'session-old' } }])
  const report = page.report().props.value
  assert.deepEqual(JSON.parse(report), { format: 'packycode-diagnostics/1', session: { id: 'session-old' }, totals: { steps: 3, maxTokenSteps: 1 } })
  assert.equal(page.report().props.readOnly, true)
  await page.click(zh.diagCopy)
  assert.deepEqual(page.copied, [report])
  assert.ok(page.button(zh.diagCopied), 'the button confirms the copy')
  assert.ok(text(page.card()).includes(zh.diagPrivacy), 'the card says what the text contains')
})

test('without a clipboard API the report is selected for a manual copy', async t => {
  const page = await diagnosticsFixture(t, { clipboard: false })
  await page.click(zh.diagGenerate)
  await page.click(zh.diagCopy)
  assert.ok(text(page.card()).includes(zh.diagSelected))
})

test('the Codex window card distinguishes the configured budget, CLI capacity, last request and thread inputs', async t => {
  const codexUsage = { model: 'gpt-6.2-sol', contextWindow: 1_050_000, cliContextWindow: 997_500,
    lastRequestInputTokens: 96_000, threadInputTokens: 1_152_000 }
  const page = await diagnosticsFixture(t, { codexUsage })
  await page.click(zh.diagGenerate)
  for (const label of ['DSH 设置窗口 1,050,000', 'CLI 回报窗口 997,500', '最近一次输入 96,000', '线程累计输入 1,152,000']) {
    assert.ok(text(page.card()).includes(label))
  }
  await page.click(zh.diagCopy)
  assert.deepEqual(JSON.parse(page.copied[0]).codexUsage, codexUsage)
  await act(async () => page.select().props.onChange({ target: { value: 'session-old' } }))
  assert.ok(!text(page.card()).includes('997,500'))
})

test('Codex diagnostics distinguish retries and final client refusals and clear on session change', async t => {
  const codex = [
    { time: '2026-12-16T12:11:30Z', model: 'gpt-6.2-sol', purpose: 'session-title', stage: 'before-tool', kind: 'transport', retry: true, status: 503 },
    { time: '2026-12-16T12:12:30Z', model: 'gpt-6.2-sol', purpose: 'chat', stage: 'after-tool', kind: 'client-policy', status: 403,
      requestId: '01M4Q6FJ05BX8Z4SWZ01RXSNSS', groups: ['codex'], cliVersion: '0.178.0',
      transport: 'app-server', reasoningEffort: 'high', serviceTier: 'default', threadOrigin: 'cross-model' },
    { time: '2026-12-16T12:13:30Z', model: 'gpt-6.3-astra', purpose: 'chat', stage: 'after-tool', kind: 'transport', retry: false },
  ]
  const page = await diagnosticsFixture(t, { codex })
  await page.click(zh.diagGenerate)
  for (const label of [zh.codexTitle, zh.codexChat, zh.codexRetry, zh.codexPolicy, zh.codexAfterTool, '0.178.0', 'HTTP 403',
    codex[1].requestId, 'app-server', 'high', 'default', zh.codexInterrupted, zh.codexMixedThread]) {
    assert.ok(text(page.card()).includes(label))
  }
  await page.click(zh.diagCopy)
  assert.deepEqual(JSON.parse(page.copied[0]).codex, codex)
  await act(async () => page.select().props.onChange({ target: { value: 'session-old' } }))
  assert.ok(!text(page.card()).includes(codex[1].requestId))
})

test('Codex diagnostics show delivery counts and distinguish successful, failed and cancelled retries', async t => {
  const base = { time: '2026-12-18T12:00:00Z', purpose: 'chat', model: 'gpt-6.2-sol', stage: 'after-tool' }
  const codex = [
    { ...base, kind: 'steering', submitted: 3, confirmed: 2, outcome: 'unconfirmed' },
    { ...base, kind: 'steering', submitted: 1, confirmed: 1, outcome: 'confirmed' },
    { ...base, kind: 'idle-timeout', timeoutMs: 600_000, retry: true, outcome: 'recovered' },
    { ...base, kind: 'idle-timeout', timeoutMs: 30_000, retry: false, outcome: 'failed' },
    ...['recovered', 'cancelled', 'failed'].map(outcome => ({
      ...base, kind: 'transport', retry: true, status: 503, retrySource: 'continuation', attempt: 1, outcome, toolCount: 5,
    })),
  ]
  const page = await diagnosticsFixture(t, { codex })
  await page.click(zh.diagGenerate)
  for (const label of [zh.codexSteering, '2/3', '1/1', zh.codexSteerConfirmed, zh.codexSteerUnconfirmed, zh.codexContinue,
    zh.codexIdleTimeout, '600s', zh.codexReattach, '30s', zh.codexStopped,
    zh.codexRecovered, zh.codexCancelled, zh.codexRetryFailed, zh.codexReceiptCount + ' 5', '#1']) assert.ok(text(page.card()).includes(label))
  await page.click(zh.diagCopy)
  assert.deepEqual(JSON.parse(page.copied[0]).codex, codex)
})

test('Codex diagnostics show the safe cause, code and thread disposition after a tool', async t => {
  const base = { time: '2026-12-21T07:18:46Z', purpose: 'chat', model: 'gpt-6.3-astra', stage: 'after-tool',
    kind: 'transport', retry: false, turnStatus: 'failed', toolCount: 2 }
  const codex = [
    { ...base, cause: 'stream', nativeCode: 'responseStreamDisconnected', threadRetained: true },
    { ...base, cause: 'timeout', status: 504, pendingAction: true, threadRetained: false },
  ]
  const page = await diagnosticsFixture(t, { codex })
  await page.click(zh.diagGenerate)
  for (const label of [zh.codexCause_stream, zh.codexCause_timeout, 'HTTP 504', 'responseStreamDisconnected',
    zh.codexRetained, zh.codexNotRetained, zh.codexPendingAction, zh.codexReceiptCount + ' 2']) {
    assert.ok(text(page.card()).includes(label), label)
  }
  await page.click(zh.diagCopy)
  assert.deepEqual(JSON.parse(page.copied[0]).codex, codex)
})
