import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { SlotCore } from '@deepseek-ai/dsh-client-ui-slots'
import * as react from 'react'
import * as jsx from 'react/jsx-runtime'
import TestRenderer from 'react-test-renderer'

import { zh } from '../src/client-copy.js'

const { act, create } = TestRenderer
const settle = () => act(async () => { await new Promise(resolve => setImmediate(resolve)) })
const text = node => (typeof node === 'string' ? node : node.children.map(text).join(''))

async function gptFastFixture(t, {
  initialFast = false,
  initialWindow = '1m',
  hasWindowSetting = true,
  hasPane = false,
  writable = true,
  initialModel = 'gpt-6.2-sol',
  initialProvider = 'packycode',
  showComposerBalance = true,
  locked = false,
  withReportFailure = true,
  failStatus = false,
  failUpdate = false,
} = {}) {
  let gptFastMode = initialFast
  let gptContextWindow = initialWindow
  const gptStatus = () => ({ ok: true, value: {
    writable, gptFastMode, serviceTier: 'priority', ...(hasWindowSetting ? { gptContextWindow } : {}),
  } })
  const panes = []
  let dismissals = 0
  let current = { current: { provider: initialProvider, model: initialModel } }
  const calls = []
  const failures = []
  const subscribers = new Set()
  const listeners = new Map()
  const slots = new Map()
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
            activeId: 'chat-a',
            writable: false,
            hosts: {},
            defaults: {},
            composerBalance: { writable: true, showComposerBalance },
            keys: [{ id: 'chat-a', label: 'Codex key', active: true, disabled: false }],
          },
        }
      }
      if (endpoint === 'balance') {
        if (payload?.composer === true && !showComposerBalance) return { ok: true, value: { showComposerBalance: false } }
        return { ok: true, value: { activeId: 'chat-a', fetchedAt: 1, showComposerBalance, keys: [{ id: 'chat-a', label: 'Codex key', usage: { availableUsd: 20, usedUsd: 5 } }] } }
      }
      if (endpoint === 'groups') return { ok: true, value: { keys: [], descriptions: {} } }
      if (endpoint === 'models/status') {
        return {
          ok: true,
          value: {
            writable,
            models: [
              { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', selected: true },
              { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', selected: true },
              { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', selected: true },
              { id: 'deepseek-flash', name: 'DeepSeek Flash', selected: true },
            ],
          },
        }
      }
      if (endpoint === 'gpt/status') {
        if (failStatus) return { ok: false, error: { code: 'packycode/request-failed', message: 'Unknown endpoint', details: {} } }
        return gptStatus()
      }
      if (endpoint === 'gpt/update') {
        if (failUpdate) return { ok: false, error: { code: 'packycode/request-failed', message: 'PackyCode could not save the GPT fast mode setting', details: {} } }
        if ('gptFastMode' in payload) gptFastMode = payload.gptFastMode
        if ('gptContextWindow' in payload) gptContextWindow = payload.gptContextWindow
        return gptStatus()
      }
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
    setInterval: () => 0,
    clearInterval() {},
    setTimeout: () => 0,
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
    get: name => (name === 'connection' ? { rpc } : undefined),
    modelDirectories: { directoryFor: () => ({ store: directory }) },
    inject(names, mount) { if (names.includes('modelDirectories')) mount(this) },
    slots: { inject: (_name, fn) => fn(), register(spec, component) { slots.set(spec.id ?? spec.key, { spec, component }) } },
  }
  client.apply(ctx)
  const settingsSlot = slots.get('packycode-api')
  const fastSlot = slots.get('packycode-gpt-fast')
  const balanceSlot = slots.get('packycode-api-balance')
  assert.ok(fastSlot, 'packycode-gpt-fast slot must be registered')
  assert.equal(fastSlot.spec.name, 'conversation.input.model.options')
  assert.ok(fastSlot.spec.order > 0, 'Fast mode sits below agent-team (default order 0)')
  assert.equal(balanceSlot.spec.name, 'conversation.input.right')

  const menuProps = () => ({
    ...fastSlot.spec.inject('session'),
    locked,
    ...(withReportFailure ? { reportFailure: message => failures.push(message) } : {}),
  })
  function Menu() {
    const [pane, setPane] = react.useState()
    if (!hasPane) return react.createElement(fastSlot.component, menuProps())
    const slot = pane ? slots.get(pane.key) : fastSlot
    return react.createElement(slot.component, {
      key: pane?.key ?? 'root',
      ...menuProps(), ...slot.spec.inject('session'),
      ...(!pane && { openPane(next) { panes.push(structuredClone(next)); setPane(next) } }),
      dismiss() { dismissals++; setPane(undefined) },
    })
  }

  await act(async () => {
    root = create(react.createElement('div', null,
      react.createElement(settingsSlot.component, settingsSlot.spec.inject()),
      react.createElement('div', { id: 'model-menu-options' },
        react.createElement(Menu)),
      react.createElement('div', { id: 'composer' },
        react.createElement(balanceSlot.component, balanceSlot.spec.inject('session')))))
  })
  await settle()
  t.after(() => act(async () => root?.unmount()))

  const modelsCard = () => root.root.find(node => node.type === 'section'
    && node.findAll(child => child.type === 'h3' && text(child) === zh.modelsTitle).length === 1)
  const modelMenu = () => root.root.find(node => node.props.id === 'model-menu-options')
  const composer = () => root.root.find(node => node.props.id === 'composer')
  return {
    calls,
    failures,
    panes,
    dismissals: () => dismissals,
    contextButton: () => modelMenu().findAll(node => node.type === 'button' && node.props['data-model-menu-pane'] === 'packycode-gpt-context')[0],
    choices: () => modelMenu().findAll(node => node.type === 'button' && node.props.role === 'menuitemradio'),
    modelsCard,
    modelMenu,
    composer,
    menuRows: () => modelMenu().findAll(node => node.type === 'div' && node.props.className === 'pkc-menu-option'),
    menuSwitches: () => modelMenu().findAll(node => node.type === 'button' && node.props.role === 'switch'),
    menuInfoButtons: () => modelMenu().findAll(node => node.type === 'button' && node.props.className === 'pkc-menu-info'),
    composerQuotas: () => composer().findAll(node => node.type === 'span' && node.props.className === 'pkc-quota'),
    alerts: () => root.root.findAll(node => node.props.role === 'alert').map(text),
    async selectModel(provider, model) {
      await act(async () => {
        current = { current: { provider, model } }
        for (const listener of subscribers) listener()
      })
      await settle()
    },
    async remountMenu() {
      let reopened
      await act(async () => {
        reopened = create(react.createElement(fastSlot.component, menuProps()))
      })
      t.after(() => act(async () => reopened?.unmount()))
      return reopened
    },
  }
}

test('Settings only lists visible models and leaves the saved GPT Fast mode to the model menu', async t => {
  const fx = await gptFastFixture(t, { initialModel: 'deepseek-flash', initialFast: true })
  const card = fx.modelsCard()
  assert.ok(card.findAll(node => node.type === 'input' && node.props.type === 'checkbox').length > 0)
  assert.equal(card.findAll(node => node.props.role === 'switch').length, 0)
  assert.doesNotMatch(text(card), /快速模式|Fast mode|service_tier/iu)
  assert.equal(fx.calls.some(call => call.endpoint.startsWith('gpt/')), false)

  await fx.selectModel('packycode', 'gpt-6.2-sol')
  assert.equal(fx.menuSwitches()[0].props['aria-checked'], true)
})

test('the model menu toggles GPT Fast mode on and off for PackyCode GPT models', async t => {
  const fx = await gptFastFixture(t)

  assert.equal(fx.menuRows().length, 1)
  assert.ok(text(fx.menuRows()[0]).includes(zh.gptFastMenuLabel))
  assert.equal(fx.menuSwitches().length, 1)
  assert.equal(fx.menuSwitches()[0].props['aria-checked'], false)
  assert.equal(fx.menuSwitches()[0].props['aria-label'], zh.gptFastMenuLabel)
  assert.equal(fx.menuInfoButtons().length, 1)
  assert.equal(fx.menuInfoButtons()[0].props['aria-label'], zh.gptFastMenuInfoLabel)

  // Clicking the info icon pins/unpins its tooltip without toggling Fast mode.
  let stopped = false
  await act(async () => fx.menuInfoButtons()[0].props.onClick({ stopPropagation() { stopped = true } }))
  assert.equal(stopped, true)
  assert.ok(fx.menuInfoButtons()[0].props['aria-describedby'])
  assert.equal(fx.calls.filter(call => call.endpoint === 'gpt/update').length, 0)

  await act(async () => fx.menuSwitches()[0].props.onClick())
  await settle()
  assert.deepEqual(fx.calls.filter(call => call.endpoint === 'gpt/update').map(call => call.payload), [
    { gptFastMode: true },
  ])
  assert.equal(fx.menuSwitches()[0].props['aria-checked'], true)
  assert.equal(fx.menuSwitches()[0].props.disabled, false, 'busy must clear after sync event')

  // Reopening the model menu renders the cached state immediately before gpt/status resolves.
  const reopened = await fx.remountMenu()
  const reopenedSwitch = reopened.root.find(node => node.type === 'button' && node.props.role === 'switch')
  assert.equal(reopenedSwitch.props['aria-checked'], true)
  await settle()

  // Turning it off in the reopened menu also updates the other mounted menu.
  await act(async () => reopenedSwitch.props.onClick())
  await settle()
  assert.deepEqual(fx.calls.filter(call => call.endpoint === 'gpt/update').map(call => call.payload), [
    { gptFastMode: true },
    { gptFastMode: false },
  ])
  assert.equal(reopenedSwitch.props['aria-checked'], false)
  assert.equal(reopenedSwitch.props.disabled, false, 'busy must clear after sync event')
  assert.equal(fx.menuSwitches()[0].props['aria-checked'], false)

  // Shown for every GPT catalog model; hidden for non-GPT models and other providers.
  for (const model of ['gpt-6.1-terra', 'gpt-6.3-astra', 'gpt-6.2-sol']) {
    await fx.selectModel('packycode', model)
    assert.equal(fx.menuSwitches().length, 1, model)
    assert.ok(fx.contextButton(), model)
  }
  for (const [provider, model] of [
    ['packycode', 'deepseek-flash'],
    ['packycode', 'claude-opus-5-5'],
    ['packycode', 'grok-4.7'],
    ['packycode', 'hy4'],
    ['packycode', 'gemini-4-carbon'],
    ['packycode', 'gpt-image-2.6-flare'],
    ['openai', 'gpt-6.2-sol'],
  ]) {
    await fx.selectModel(provider, model)
    assert.equal(fx.menuSwitches().length, 0, `${provider}:${model}`)
    assert.equal(fx.contextButton(), undefined, `${provider}:${model}`)
  }
})

test('GPT context length opens the host model pane, checks the saved value and leaves Fast mode independent', async t => {
  const fx = await gptFastFixture(t, { hasPane: true, initialFast: true, showComposerBalance: false })
  assert.equal(fx.contextButton().props.role, 'menuitem')
  assert.equal(text(fx.contextButton()), zh.gptContextLabel + '1M')
  assert.equal(fx.choices().length, 0)
  await act(async () => fx.contextButton().props.onClick())
  assert.deepEqual(fx.panes, [{ key: 'packycode-gpt-context', title: zh.gptContextLabel }])
  assert.equal(fx.menuSwitches().length, 0)
  assert.deepEqual(fx.choices().map(text), ['272K', '400K', '1M'])
  assert.deepEqual(fx.choices().map(item => item.props['aria-checked']), [false, false, true])
  await act(async () => fx.choices()[1].props.onClick())
  assert.equal(fx.dismissals(), 1)
  assert.equal(text(fx.contextButton()), zh.gptContextLabel + '400K')
  assert.equal(fx.menuSwitches()[0].props['aria-checked'], true)
  await act(async () => fx.menuSwitches()[0].props.onClick())
  assert.equal(text(fx.contextButton()), zh.gptContextLabel + '400K')
  await act(async () => fx.contextButton().props.onClick())
  assert.deepEqual(fx.choices().map(item => item.props['aria-checked']), [false, true, false])
  await act(async () => fx.choices()[1].props.onClick())
  assert.equal(fx.dismissals(), 2)
  assert.deepEqual(fx.calls.filter(call => call.endpoint === 'gpt/update').map(call => call.payload), [
    { gptContextWindow: '400k' }, { gptFastMode: false },
  ])
})

test('hosts without model panes offer the three GPT context lengths inline and sync open menus', async t => {
  const fx = await gptFastFixture(t, { initialWindow: '400k' })
  const other = await fx.remountMenu()
  await act(async () => fx.contextButton().props.onClick())
  assert.equal(fx.contextButton().props['aria-expanded'], true)
  await act(async () => fx.choices()[0].props.onClick())
  assert.equal(fx.choices().length, 0)
  assert.equal(text(fx.contextButton()), zh.gptContextLabel + '272K')
  assert.equal(text(other.root.findByProps({ 'data-model-menu-pane': 'packycode-gpt-context' })), zh.gptContextLabel + '272K')
  await act(async () => fx.contextButton().props.onClick())
  await act(async () => fx.choices()[2].props.onClick())
  assert.equal(text(fx.contextButton()), zh.gptContextLabel + '1M')
})

test('context save errors preserve the checked value and a Fast-only host hides the new row', async t => {
  for (const withReportFailure of [true, false]) {
    const fx = await gptFastFixture(t, { hasPane: true, failUpdate: true, withReportFailure })
    await act(async () => fx.contextButton().props.onClick())
    await act(async () => fx.choices()[0].props.onClick())
    assert.equal(fx.dismissals(), 0)
    assert.equal(fx.choices()[2].props['aria-checked'], true)
    assert.ok((withReportFailure ? fx.failures : fx.alerts()).some(message => message.includes(zh.gptContextFailed)))
  }
  const legacy = await gptFastFixture(t, { hasWindowSetting: false })
  assert.equal(legacy.contextButton(), undefined)
  assert.equal(legacy.menuSwitches().length, 1)
})

test('Model-menu GPT Fast mode toggle stays visible when composer balance display is hidden', async t => {
  const fx = await gptFastFixture(t, { showComposerBalance: false })
  assert.equal(fx.composerQuotas().length, 0)
  assert.equal(fx.menuSwitches().length, 1)
})

test('Model-menu GPT Fast mode switch respects locked and read-only states, reports failures, and hides when endpoint is absent', async t => {
  const lockedFx = await gptFastFixture(t, { locked: true })
  assert.equal(lockedFx.menuSwitches()[0].props.disabled, true)
  assert.equal(lockedFx.contextButton().props.disabled, true)

  const readOnly = await gptFastFixture(t, { writable: false })
  assert.equal(readOnly.menuSwitches()[0].props.disabled, true)
  assert.equal(readOnly.contextButton().props.disabled, true)

  const failingToast = await gptFastFixture(t, { failUpdate: true, withReportFailure: true })
  await act(async () => failingToast.menuSwitches()[0].props.onClick())
  await settle()
  assert.equal(failingToast.menuSwitches()[0].props['aria-checked'], false)
  assert.ok(failingToast.failures.some(message => message.includes(zh.gptFastFailed)))

  const failingInline = await gptFastFixture(t, { failUpdate: true, withReportFailure: false })
  await act(async () => failingInline.menuSwitches()[0].props.onClick())
  await settle()
  assert.ok(failingInline.alerts().some(message => message.includes(zh.gptFastFailed)))

  const unavailable = await gptFastFixture(t, { failStatus: true })
  assert.equal(unavailable.menuSwitches().length, 0)
  assert.equal(unavailable.contextButton(), undefined)
})

test('SlotCore places packycode-gpt-fast after agent-team in conversation.input.model.options and stays dormant on hosts without that slot', () => {
  const core = new SlotCore()
  core.register({
    name: 'root',
    children: {
      'conversation.input.model': { kind: 'single', scope: 'session' },
      'conversation.input.right': { kind: 'list', scope: 'session' },
      'settings.section': { kind: 'list', scope: 'root' },
      'tool.call.toolview': { kind: 'keyed', scope: 'session' },
    },
  }, () => null)

  let client
  const window = {
    __ModuleLoader__: { load(spec) { client = spec.factory(name => (name === 'react' ? react : jsx)) } },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    setInterval: () => 0,
    clearInterval() {},
    setTimeout: () => 0,
  }
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window,
    Event: class { constructor(type) { this.type = type } },
    document: { head: { append() {} }, createElement: () => ({ dataset: {}, remove() {} }) },
    navigator: {},
  })

  const injected = []
  const slots = {
    inject(name, fn) {
      const tryRun = () => {
        if (core.spec(name) !== undefined) fn()
      }
      core.subscribeDeclaration(name, tryRun)
      tryRun()
      injected.push(name)
    },
    register(spec, component) {
      return core.register(spec, component)
    },
  }
  client.apply({
    locale: { register() {}, bind: () => key => zh[key] },
    effect: fn => fn(),
    get: name => (name === 'connection' ? { rpc: { call: async () => ({ ok: true, value: {} }) } } : undefined),
    modelDirectories: { directoryFor: () => ({ store: { getSnapshot: () => ({ current: null }), subscribe: () => () => {} } }) },
    inject(names, mount) { if (names.includes('modelDirectories')) mount(this) },
    slots,
  })

  // On DSH 0.2.0 / 0.2.1 without conversation.input.model.options, registration stays dormant without throwing,
  // and conversation.input.right only receives the balance chip (not a fast-mode pill).
  assert.ok(injected.includes('conversation.input.model.options'))
  assert.deepEqual(core.entriesOfSlot('conversation.input.model.options'), [])
  assert.deepEqual(core.entriesOfSlot('conversation.input.right').map(entry => entry.options.id), ['packycode-api-balance'])

  // Once ModelSelect declares conversation.input.model.options (DSH 0.2.2+), our option registers automatically
  // and sorts strictly after DSH's agent-team option even when PackyCode registers before agent-team.
  core.register({
    name: 'conversation.input.model',
    children: { 'conversation.input.model.options': { kind: 'list', scope: 'session' } },
  }, () => null)
  core.register({ name: 'conversation.input.model.options', id: 'agent-team' }, () => null)
  assert.deepEqual(
    core.entriesOfSlot('conversation.input.model.options').map(entry => entry.options.id),
    ['agent-team', 'packycode-gpt-fast'],
  )
})
