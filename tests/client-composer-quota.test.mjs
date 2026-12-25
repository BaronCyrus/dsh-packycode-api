import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import * as react from 'react'
import * as jsx from 'react/jsx-runtime'
import TestRenderer from 'react-test-renderer'

import { zh } from '../src/client-copy.js'
import { STYLE } from '../src/client-style.js'

const { act, create } = TestRenderer
const settle = () => act(async () => { await new Promise(resolve => setImmediate(resolve)) })
const READ_AT = Date.UTC(2026, 9, 15, 12, 34)
// The bundle formats with the runtime's default locale; so do the expectations.
const usd = value => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(value)
const time = ms => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

const chatBalance = () => ({ activeId: 'chat-b', fetchedAt: READ_AT, keys: [
  { id: 'chat-a', label: 'Backup key', usage: { availableUsd: 500, usedUsd: 0 } },
  { id: 'chat-b', label: 'Main key', usage: { name: 'Chat account', availableUsd: 42.5, usedUsd: 7.5, resetPeriod: 'monthly' } },
] })
const imageBalance = () => ({ activeId: 'image-a', fetchedAt: READ_AT, keys: [
  { id: 'image-a', label: 'Poster key', usage: { name: 'Image account', availableUsd: 80, usedUsd: 20, resetPeriod: 'never' } },
] })

/** The composer's PackyCode quota and Create image shortcut from the built bundle, side by side. */
function composerFixture(t) {
  let current = { current: { provider: 'packycode', model: 'deepseek-flash' } }
  let chat = chatBalance()
  let failure = false, running = false, activity = {}
  const calls = [], subscribers = new Set(), timers = new Map(), slots = new Map()
  let nextTimer = 0, client, root
  const directory = { getSnapshot: () => current, subscribe(listener) { subscribers.add(listener); return () => subscribers.delete(listener) } }
  const rpc = { async call(channel, endpoint, payload) {
    assert.equal(channel, '/packycode-api')
    calls.push({ endpoint, payload: structuredClone(payload) })
    if (endpoint === 'images/status') return { ok: true, value: { imageEnabled: true, available: true, activeId: 'image-a', keys: [{ id: 'image-a', active: true }] } }
    if (failure) throw new Error('Fixture RPC unavailable')
    if (endpoint === 'balance') return { ok: true, value: structuredClone(chat) }
    if (endpoint === 'conversation/activity') return { ok: true, value: structuredClone(activity) }
    assert.equal(endpoint, 'images/balance')
    return { ok: true, value: imageBalance() }
  } }
  const window = { __ModuleLoader__: { load(spec) { client = spec.factory(name => name === 'react' ? react : jsx) } },
    addEventListener() {}, removeEventListener() {},
    setInterval(fn, ms) { assert.ok([2000, 60_000].includes(ms)); timers.set(++nextTimer, fn); return nextTimer },
    clearInterval(id) { timers.delete(id) },
  }
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window, document: { head: { append() {} }, createElement: () => ({ dataset: {}, remove() {} }) },
  })
  const ctx = {
    locale: { register() {}, bind: () => key => zh[key] }, effect: fn => fn(),
    get: name => ({ connection: { rpc }, sessions: { scope: () => ({}), binding: () => ({ session: {
      getSnapshot: () => ({ running }), subscribe(listener) { subscribers.add(listener); return () => subscribers.delete(listener) },
    } }) }, conversation: { input: { for: () => ({
      state: { getSnapshot: () => ({ phase: 'plain', draft: '', occurrences: [] }) }, setDraft() {},
    }) } } })[name],
    modelDirectories: { directoryFor: () => ({ store: directory }) },
    inject(names, fn) { if (names.includes('modelDirectories') || (names.includes('sessions') && names.includes('conversation'))) fn(ctx) },
    slots: { inject: (_name, fn) => fn(), register(spec, component) { slots.set(spec.id ?? spec.key, { spec, component }) } },
  }
  client.apply(ctx)
  const quota = slots.get('packycode-api-balance'), shortcut = slots.get('packycode-image-create')
  t.after(() => act(async () => root?.unmount()))
  /** One hover: its wrapper, the help-cursor figure, the tooltip and the tooltip's lines. */
  const parts = hover => {
    const [value] = hover.findAll(node => node.props.className === 'pkc-composer pkc-quota-value')
    const [tooltip] = hover.findAll(node => node.props.role === 'tooltip')
    return { hover, value, tooltip, figure: value.children.join(''), lines: tooltip.children.join('').split('\n') }
  }
  const hovers = () => root.root.findAll(node => node.type === 'span' && node.props.className === 'pkc-quota').map(parts)
  return {
    calls, timers,
    async mount() {
      await act(async () => {
        root = create(react.createElement('div', null,
          react.createElement(shortcut.component, shortcut.spec.inject('session')),
          react.createElement(quota.component, quota.spec.inject('session'))))
      })
      await settle()
    },
    /** The image balance renders first (left side), the PackyCode quota last (beside the model). */
    image: () => hovers().find(side => side.lines[0] === zh.imagesComposerLabel),
    chat: () => hovers().find(side => side.lines[0] === zh.composerLabel),
    hovers,
    status: () => root.root.findAll(node => node.type === 'span' && node.props.role === 'status').map(node => node.children.join('')),
    setActivity(value) { activity = value },
    async running(value) { await act(async () => { running = value; for (const listener of subscribers) listener() }) },
    setChat(value) { chat = value },
    fail(value = true) { failure = value },
    async provider(provider, model) { await act(async () => { current = { current: { provider, model } }; for (const listener of subscribers) listener() }) },
    async tick() { await act(async () => { for (const fn of [...timers.values()]) fn() }); await settle() },
  }
}

test('the PackyCode quota beside the model shows the image balance’s help-cursor details, line for line', async t => {
  const fx = composerFixture(t)
  await fx.mount()
  const chat = fx.chat(), image = fx.image()
  assert.equal(chat.figure, usd(42.5))
  assert.deepEqual(chat.lines, [
    zh.composerLabel, `${zh.composerKey}: Main key`, `${zh.keyName}: Chat account`,
    `${zh.keyRemaining}: ${usd(42.5)}`, `${zh.keyUsed}: ${usd(7.5)}`, `${zh.accountLimit}: ${usd(50)}`, `更新于 ${time(READ_AT)}`,
  ])
  assert.deepEqual(image.lines, [
    zh.imagesComposerLabel, `${zh.imagesBalanceKey}: Poster key`, `${zh.keyName}: Image account`,
    `${zh.keyRemaining}: ${usd(80)}`, `${zh.keyUsed}: ${usd(20)}`, `${zh.accountLimit}: ${usd(100)}`, `更新于 ${time(READ_AT)}`,
  ])
  // Same trigger: a focusable help-cursor figure described by a styled tooltip, never the native title.
  for (const side of [chat, image]) {
    assert.equal(side.value.props.role, 'status')
    assert.equal(side.value.props.tabIndex, 0)
    assert.equal(side.value.props['aria-describedby'], side.tooltip.props.id)
    assert.equal(side.value.props.title, undefined)
    assert.equal(side.tooltip.props.className, 'pkc-quota-tooltip')
  }
  assert.equal(chat.value.props['aria-label'], `${zh.composerLabel}: ${usd(42.5)}`)
  // The PackyCode quota sits at the composer's right edge, so its details open leftward.
  assert.equal(chat.hover.props['data-align'], 'end')
  assert.equal(image.hover.props['data-align'], undefined)
  assert.match(STYLE, /\.pkc-quota-value\{cursor:help;/u)
  assert.match(STYLE, /\.pkc-quota:hover>\.pkc-quota-tooltip,\.pkc-quota:focus-within>\.pkc-quota-tooltip\{visibility:visible;opacity:1\}/u)
  assert.match(STYLE, /\.pkc-quota\[data-align=end\]>\.pkc-quota-tooltip\{left:auto;right:0\}/u)
  assert.doesNotMatch(STYLE, /pkc-image-balance/u)

  // Hover and focus ask for the host's cached balance, not a forced gateway read.
  for (const trigger of ['onMouseEnter', 'onFocus']) {
    const before = fx.calls.length
    await act(async () => fx.chat().value.props[trigger]())
    await settle()
    const reads = fx.calls.slice(before)
    assert.deepEqual(reads.map(call => call.endpoint), ['balance'], trigger)
    assert.notEqual(reads[0].payload.force, true)
  }
})

test('stale, unreadable, unlimited and missing conversation balances read the same way as image ones', async t => {
  const fx = composerFixture(t)
  await fx.mount()
  const main = { id: 'chat-b', label: 'Main key' }
  const staleAt = READ_AT - 5 * 60_000
  fx.setChat({ ...chatBalance(), keys: [{ ...chatBalance().keys[1], stale: { fetchedAt: staleAt, error: 'gateway busy' } }] })
  await fx.tick()
  assert.equal(fx.chat().figure, `≈${usd(42.5)}`)
  assert.equal(fx.chat().value.props['aria-label'], `${zh.composerLabel}: ≈${usd(42.5)}`)
  assert.equal(fx.chat().lines.at(-1), `上次读取于 ${time(staleAt)}，本次读取失败`)

  fx.setChat({ activeId: 'chat-b', fetchedAt: READ_AT, keys: [{ ...main, error: 'this API key was rejected (401)' }] })
  await fx.tick()
  assert.equal(fx.chat().figure, zh.composerUnread)
  assert.deepEqual(fx.chat().lines, [
    zh.composerLabel, `${zh.composerKey}: Main key`, `${zh.keyRemaining}: —`, `${zh.keyUsed}: —`, `${zh.accountLimit}: —`, zh.composerUnread,
  ])

  fx.setChat({ activeId: 'chat-b', fetchedAt: READ_AT, keys: [{ ...main, usage: { unlimitedQuota: true, usedUsd: 3 } }] })
  await fx.tick()
  assert.equal(fx.chat().figure, zh.keyUnlimited)
  assert.ok(fx.chat().lines.includes(`${zh.accountLimit}: ${zh.keyUnlimited}`))
  assert.ok(fx.chat().lines.includes(`${zh.keyUsed}: ${usd(3)}`))

  fx.setChat({ activeId: undefined, fetchedAt: READ_AT, keys: [] })
  await fx.tick()
  assert.equal(fx.chat().figure, zh.composerNoKey)
  assert.equal(fx.chat().lines.some(line => line.startsWith(`${zh.composerKey}:`)), false)
})

test('switching PackyCode models selects the quoted key and its Claude route immediately', async t => {
  const fx = composerFixture(t)
  await fx.mount()
  fx.setChat({ ...chatBalance(), selection: { keyId: 'chat-a', transport: 'cli', groupsKnown: false } })
  await fx.provider('packycode', 'claude-opus-5-6')
  assert.equal(fx.calls.filter(item => item.endpoint === 'balance').at(-1).payload.model, 'claude-opus-5-6')
  assert.equal(fx.chat().figure, usd(500))
  assert.ok(fx.chat().lines.includes(`${zh.composerKey}: Backup key`))
  assert.ok(fx.chat().lines.includes(zh.composerClaudeUnknown))
  fx.setChat({ ...chatBalance(), selection: {} })
  await fx.tick()
  assert.equal(fx.chat().figure, zh.composerNoKey, 'all keys disabled')
})

test('the Codex route warns about gateway policy before a turn and follows the dispatched route', async t => {
  const fx = composerFixture(t)
  await fx.mount()
  fx.setChat({ ...chatBalance(), selection: { keyId: 'chat-b', transport: 'codex' } })
  await fx.provider('packycode', 'gpt-6.3-astra')
  assert.ok(fx.chat().lines.includes(zh.keyCodexCli))
  assert.ok(fx.chat().lines.includes(zh.keyCodexHint))
  assert.ok(!fx.image().lines.includes(zh.keyCodexHint))
  assert.ok(!fx.status().includes(zh.gptUncovered))
  fx.setChat({ ...chatBalance(), selection: { keyId: 'chat-b', transport: 'codex', uncovered: true } })
  await fx.tick()
  assert.ok(fx.status().includes(zh.gptUncovered))
  fx.setActivity({ selection: { keyId: 'chat-a', transport: 'gpt-http' } })
  await fx.running(true)
  assert.ok(!fx.status().includes(zh.gptUncovered))
  assert.ok(fx.chat().lines.includes(zh.keyGptHttp))
  assert.ok(!fx.chat().lines.includes(zh.keyCodexHint))
})

test('a running turn shows its dispatched key and compaction state until the turn ends', async t => {
  const fx = composerFixture(t)
  await fx.mount()
  await fx.provider('packycode', 'claude-opus-5-6')
  fx.setActivity({ selection: { keyId: 'chat-a', transport: 'cli', groupsKnown: true }, compaction: 'running' })
  await fx.running(true)
  assert.equal(fx.chat().figure, usd(500))
  assert.ok(fx.chat().lines.includes(`${zh.composerRunningKey}: Backup key`))
  assert.ok(fx.status().includes(zh.cliCompacting))
  fx.setActivity({ selection: { keyId: 'chat-a', transport: 'cli', groupsKnown: true }, compaction: 'failed' })
  await fx.tick()
  assert.ok(fx.status().includes(zh.cliCompactFailed))
  await fx.running(false)
  assert.equal(fx.chat().figure, usd(42.5))
  assert.ok(!fx.status().includes(zh.cliCompactFailed))
  const count = fx.calls.filter(item => item.endpoint === 'conversation/activity').length
  await fx.tick()
  assert.equal(fx.calls.filter(item => item.endpoint === 'conversation/activity').length, count)
})

test('the PackyCode quota still hides for other providers and after a failed read, and stops polling', async t => {
  const fx = composerFixture(t)
  await fx.mount()
  assert.equal(fx.hovers().length, 2)
  await fx.provider('other-provider')
  assert.equal(fx.hovers().length, 0)
  assert.equal(fx.timers.size, 0)
  await fx.provider('packycode')
  await settle()
  assert.ok(fx.chat())
  fx.fail()
  await fx.tick()
  assert.equal(fx.chat(), undefined)
  // The image balance keeps its last figure, marked stale, as before.
  assert.equal(fx.image().figure, `≈${usd(80)}`)
})

test('the Settings toggle defaults to showing composer balances and can hide and restore them without affecting Settings balances', async t => {
  const text = node => (typeof node === 'string' ? node : node.children.map(text).join(''))
  let showComposerBalance = true
  const current = { current: { provider: 'packycode', model: 'claude-opus-5-6' } }
  let sessionState = { running: false }
  let activity = {}
  const calls = []
  const subscribers = new Set()
  const listeners = new Map()
  const timers = new Map()
  const slots = new Map()
  let nextTimer = 0
  let client
  let root

  const directory = {
    getSnapshot: () => current,
    subscribe(listener) { subscribers.add(listener); return () => subscribers.delete(listener) },
  }
  const rpc = {
    async call(channel, endpoint, payload) {
      assert.equal(channel, '/packycode-api')
      calls.push({ endpoint, payload: structuredClone(payload) })
      if (endpoint === 'status') {
        return {
          ok: true,
          value: {
            activeId: 'chat-b',
            writable: false,
            hosts: {},
            defaults: {},
            composerBalance: { writable: true, showComposerBalance },
            keys: [{ id: 'chat-b', label: 'Main key', active: true, disabled: false }],
          },
        }
      }
      if (endpoint === 'groups') return { ok: true, value: { keys: [], descriptions: {} } }
      if (endpoint === 'composer/update') {
        showComposerBalance = payload.showComposerBalance
        return { ok: true, value: { writable: true, showComposerBalance } }
      }
      if (endpoint === 'balance') {
        if (payload?.composer === true && !showComposerBalance) {
          return { ok: true, value: { showComposerBalance: false } }
        }
        return { ok: true, value: { ...chatBalance(), showComposerBalance } }
      }
      if (endpoint === 'images/status') {
        return {
          ok: true,
          value: {
            imageEnabled: true,
            showComposerBalance,
            writable: true,
            available: true,
            activeId: 'image-a',
            keys: [{ id: 'image-a', label: 'Poster key', active: true }],
            models: [{ id: 'gpt-image-2', qualities: ['auto'] }],
          },
        }
      }
      if (endpoint === 'images/balance') return { ok: true, value: imageBalance() }
      if (endpoint === 'images/groups') return { ok: true, value: { keys: [], descriptions: {} } }
      if (endpoint === 'conversation/activity') return { ok: true, value: structuredClone(activity) }
      return { ok: false, error: { code: 'packycode/request-failed', message: 'PackyCode fixture: not under test', details: {} } }
    },
  }
  const window = {
    __ModuleLoader__: { load(spec) { client = spec.factory(name => (name === 'react' ? react : jsx)) } },
    addEventListener(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name).add(fn)
    },
    removeEventListener(name, fn) { listeners.get(name)?.delete(fn) },
    dispatchEvent(event) { for (const fn of [...(listeners.get(event.type) ?? [])]) fn() },
    setTimeout: () => 0,
    setInterval(fn, ms) { timers.set(++nextTimer, { fn, ms }); return nextTimer },
    clearInterval(id) { timers.delete(id) },
  }
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window,
    Event: class { constructor(type) { this.type = type } },
    document: { head: { append() {} }, createElement: () => ({ dataset: {}, remove() {} }) },
    navigator: {},
  })
  const ctx = {
    locale: { register() {}, bind: () => key => zh[key] },
    effect: fn => fn(),
    get: name => ({
      connection: { rpc },
      sessions: {
        scope: () => ({}),
        binding: () => ({
          session: {
            getSnapshot: () => sessionState,
            subscribe(listener) { subscribers.add(listener); return () => subscribers.delete(listener) },
          },
        }),
      },
      conversation: {
        input: {
          for: () => ({
            state: { getSnapshot: () => ({ phase: 'plain', draft: '', occurrences: [] }) },
            setDraft() {},
          }),
        },
      },
    })[name],
    modelDirectories: { directoryFor: () => ({ store: directory }) },
    inject(names, fn) { if (names.includes('modelDirectories') || (names.includes('sessions') && names.includes('conversation'))) fn(ctx) },
    slots: { inject: (_name, fn) => fn(), register(spec, component) { slots.set(spec.id ?? spec.key, { spec, component }) } },
  }
  client.apply(ctx)
  const settingsSlot = slots.get('packycode-api')
  const quotaSlot = slots.get('packycode-api-balance')
  const shortcutSlot = slots.get('packycode-image-create')
  t.after(() => act(async () => root?.unmount()))

  await act(async () => {
    root = create(react.createElement('div', null,
      react.createElement(settingsSlot.component, settingsSlot.spec.inject()),
      react.createElement('div', { id: 'composer' },
        react.createElement(shortcutSlot.component, shortcutSlot.spec.inject('session')),
        react.createElement(quotaSlot.component, quotaSlot.spec.inject('session')))))
  })
  await settle()

  const composer = () => root.root.find(node => node.props.id === 'composer')
  const accountsCard = () => root.root.find(node => node.type === 'section'
    && node.findAll(child => child.type === 'h3' && text(child) === zh.accountsTitle).length === 1)
  const toggleButton = () => accountsCard().find(node => node.type === 'button' && node.props.role === 'switch')
  const composerQuotas = () => composer().findAll(node => node.type === 'span' && node.props.className === 'pkc-quota')

  // Default ON: toggle is checked, enabled even on DSH 0.2 (writable: false for host overrides, true for volatile),
  // and both composer balances are shown.
  assert.equal(toggleButton().props['aria-checked'], true)
  assert.equal(toggleButton().props.disabled, false)
  assert.ok(text(accountsCard()).includes(zh.composerBalanceToggle))
  assert.equal(composerQuotas().length, 2)

  // Turn OFF: updates host, hides both composer balances, keeps Create image button and Settings balances.
  await act(async () => toggleButton().props.onClick())
  await settle()
  assert.deepEqual(calls.filter(call => call.endpoint === 'composer/update').map(call => call.payload), [
    { showComposerBalance: false },
  ])
  assert.equal(toggleButton().props['aria-checked'], false)
  assert.equal(composerQuotas().length, 0)
  assert.equal(composer().findAll(node => node.type === 'button' && text(node) === zh.imagesCreate).length, 1)
  assert.ok(text(accountsCard()).includes(usd(42.5)), 'Settings page still displays key balances')

  // Compaction status during a running CLI turn still renders while balance stays hidden.
  activity = { selection: { keyId: 'chat-b', transport: 'cli', groupsKnown: true }, compaction: 'running' }
  await act(async () => { sessionState = { running: true }; for (const listener of subscribers) listener() })
  await settle()
  assert.equal(composerQuotas().length, 0)
  assert.ok(text(composer()).includes(zh.cliCompacting))
  await act(async () => { sessionState = { running: false }; for (const listener of subscribers) listener() })
  await settle()

  // Turn back ON: restores both composer balances immediately.
  await act(async () => toggleButton().props.onClick())
  await settle()
  assert.deepEqual(calls.filter(call => call.endpoint === 'composer/update').map(call => call.payload), [
    { showComposerBalance: false },
    { showComposerBalance: true },
  ])
  assert.equal(toggleButton().props['aria-checked'], true)
  assert.equal(composerQuotas().length, 2)
})

test('composer shows the current fallback balance and explains missing reset information', async t => {
  const fx = composerFixture(t)
  fx.setChat({
    activeId: 'chat-b', fetchedAt: READ_AT,
    keys: [{ id: 'chat-b', label: 'Main key', usage: { source: 'billing', availableUsd: 10, usedUsd: 500 } }],
  })
  await fx.mount()
  assert.equal(fx.chat().figure, usd(10))
  assert.deepEqual(fx.chat().lines, [
    zh.composerLabel, `${zh.composerKey}: Main key`, `${zh.keyRemaining}: ${usd(10)}`,
    `${zh.keyCumulativeUsed}: ${usd(500)}`, zh.billingBalance, `更新于 ${time(READ_AT)}`,
  ])
})

test('composer quota hover shows period cap and cumulative spend for periodic resetting keys', async t => {
  const fx = composerFixture(t)
  fx.setChat({
    activeId: 'chat-b',
    fetchedAt: READ_AT,
    keys: [{
      id: 'chat-b',
      label: 'Main key',
      usage: { name: '战魂銘人-谢宇楠', availableUsd: 412.72, usedUsd: 1092.55, limitUsd: 500, resetPeriod: 'monthly' },
    }],
  })
  await fx.mount()
  assert.equal(fx.chat().figure, usd(412.72))
  assert.deepEqual(fx.chat().lines, [
    zh.composerLabel,
    `${zh.composerKey}: Main key`,
    `${zh.keyName}: 战魂銘人-谢宇楠`,
    `${zh.keyRemaining}: ${usd(412.72)}`,
    `${zh.periodLimitMonthly}: ${usd(500)}`,
    `${zh.keyCumulativeUsed}: ${usd(1092.55)}`,
    `更新于 ${time(READ_AT)}`,
  ])

  for (const [resetPeriod, limitLabel] of [
    ['weekly', zh.periodLimitWeekly],
    ['daily', zh.periodLimitDaily],
    ['toString', zh.periodLimit],
  ]) {
    fx.setChat({
      activeId: 'chat-b',
      fetchedAt: READ_AT,
      keys: [{
        id: 'chat-b',
        label: 'Main key',
        usage: { name: 'Periodic key', availableUsd: 120, usedUsd: 800, limitUsd: 200, resetPeriod },
      }],
    })
    await fx.tick()
    assert.ok(fx.chat().lines.includes(`${limitLabel}: ${usd(200)}`), resetPeriod)
    assert.ok(fx.chat().lines.includes(`${zh.keyCumulativeUsed}: ${usd(800)}`), resetPeriod)
  }
})
