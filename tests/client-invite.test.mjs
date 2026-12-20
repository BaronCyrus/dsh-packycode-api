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

const INVITE_URL = 'https://www.packyapi.ai/register?aff=Im3l'
const STORED = { id: 'chat-a', label: 'Chat main', addedAt: 1, active: true, disabled: false }

/**
 * The built settings page against a channel holding `keys` (or failing its
 * status read), with `keys/add` storing one more key and `keys/remove-all`
 * emptying the ring (or failing in the host's words) the way the host does.
 */
async function accountsFixture(t, { keys = [], statusFails = false, removeAllFails = false, pendingStatus, balance, autoReadSettingsBalance = true } = {}) {
  let chat = { activeId: keys[0]?.id ?? null, writable: true, hosts: {}, defaults: {}, keys,
    composerBalance: { writable: true, showComposerBalance: false, autoReadSettingsBalance } }
  const answers = {
    status: async () => {
      if (pendingStatus) await pendingStatus
      if (statusFails) throw new Error('fixture: status unavailable')
      return chat
    },
    balance: balance ?? (() => ({ activeId: chat.activeId, fetchedAt: 1, keys: [] })),
    'composer/update': payload => (chat.composerBalance = { ...chat.composerBalance, ...payload }),
    'images/status': () => ({ keys: [{ id: 'image-key', label: 'Image key' }], models: [], autoReadSettingsBalance }),
    'images/balance': () => ({ keys: [] }),
    groups: () => ({ keys: [], descriptions: {} }),
    'keys/add': payload => (chat = { ...chat, activeId: 'chat-new', keys: [...chat.keys, { id: 'chat-new', label: payload.label || 'Key 1', addedAt: 2, active: true, disabled: false }] }),
    'keys/remove-all': () => {
      if (removeAllFails) throw new Error('PackyCode could not save the key change in DSH\'s credential store')
      return (chat = { ...chat, activeId: undefined, keys: [] })
    },
  }
  const endpoints = []
  const balanceSignals = []
  const rpc = { async call(channel, endpoint, payload, signal) {
    endpoints.push(endpoint)
    if (endpoint === 'balance') balanceSignals.push(signal)
    assert.equal(channel, '/packycode-api')
    const answer = answers[endpoint]
    if (answer === undefined) return { ok: false, error: { code: 'packycode/request-failed', message: 'PackyCode fixture: not under test', details: {} } }
    try {
      return { ok: true, value: structuredClone(await answer(payload)) }
    } catch (error) {
      const message = error.message.startsWith('PackyCode') ? error.message : 'PackyCode request failed'
      return { ok: false, error: { code: 'packycode/request-failed', message, details: {} } }
    }
  } }
  let client
  const slots = new Map()
  const timers = new Set()
  const window = {
    __ModuleLoader__: { load(spec) { client = spec.factory(name => name === 'react' ? react : jsx) } },
    setInterval(fn, ms) { if (ms === 60_000) timers.add(fn); return fn },
    clearInterval(fn) { timers.delete(fn) }, setTimeout: () => 0,
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
  }
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window, AbortController, Event: class { constructor(type) { this.type = type } },
    document: { head: { append() {} }, createElement: () => ({ dataset: {}, remove() {} }) },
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
  const accounts = () => root.root.find(node => node.type === 'section'
    && node.findAll(child => child.type === 'h3' && text(child) === zh.accountsTitle).length === 1)
  return {
    accounts,
    balanceSignals, timers,
    button: label => accounts().find(node => node.type === 'button' && text(node) === label),
    toggles: () => accounts().findAll(node => node.type === 'button' && node.props.role === 'switch'),
    images: () => root.root.find(node => node.type === 'section'
      && node.findAll(child => child.type === 'h3' && text(child) === zh.imagesTitle).length === 1),
    endpoints,
    headings: () => root.root.findAll(node => node.type === 'h3').map(text),
    footer: () => root.root.findAllByType('section').at(-1),
    invites: () => root.root.findAll(node => node.type === 'a' && node.props.href === INVITE_URL),
    alerts: () => accounts().findAll(node => node.props.role === 'alert').map(text),
    async removeAll() {
      const button = accounts().find(node => node.type === 'button' && text(node) === zh.removeAll)
      await act(async () => button.props.onClick())
      await settle()
    },
    async addKey(value) {
      const card = accounts()
      const input = card.find(node => node.type === 'input' && node.props.type === 'password')
      await act(async () => input.props.onChange({ target: { value } }))
      await act(async () => card.find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }))
      await settle()
    },
  }
}

test('the built settings page keeps the native controls, detects the CLI and embeds the community QR code last', async t => {
  const page = await accountsFixture(t)
  for (const endpoint of ['status', 'images/status', 'models/status', 'search/status', 'plugin/version', 'claude-cli/status']) {
    assert.ok(page.endpoints.includes(endpoint), endpoint)
  }
  // Detection only: an install runs npm and needs the user's click.
  assert.equal(page.endpoints.includes('claude-cli/install'), false)
  assert.ok(page.headings().includes(zh.cliTitle))
  assert.equal(page.headings().some(heading => /委派/u.test(heading)), false)
  const footer = page.footer()
  assert.equal(text(footer.findByType('h3')), zh.communityTitle)
  const qr = footer.findByType('img')
  assert.equal(qr.props.alt, zh.communityQrAlt)
  const original = readFileSync(new URL('../docs/assets/qq-group.jpeg', import.meta.url))
  assert.equal(qr.props.src, `data:image/jpeg;base64,${original.toString('base64')}`, 'the original QR code is bundled without a network dependency')
})

test('a profile with no stored key is offered the registration invite, opening outside DSH', async t => {
  const page = await accountsFixture(t)
  const [link] = page.invites()
  assert.ok(link, 'the invite link is shown while no key is stored')
  assert.equal(page.invites().length, 1, 'one invite on the whole page')
  assert.equal(link.props.target, '_blank', 'a new-window link: DSH desktop hands it to the system browser')
  assert.deepEqual(link.props.rel.split(' ').sort(), ['noopener', 'noreferrer'])
  assert.equal(text(link), zh.inviteLink)
  const paragraph = page.accounts().find(node => node.type === 'p' && node.findAll(child => child === link).length === 1)
  assert.ok(text(paragraph).startsWith(zh.inviteLead), 'the link is introduced as a way to register')
})

test('a stored key hides the invite', async t => {
  const page = await accountsFixture(t, { keys: [STORED] })
  assert.equal(page.invites().length, 0)
})

test('an unreadable status shows no invite, since stored keys are unknown', async t => {
  const page = await accountsFixture(t, { statusFails: true })
  assert.equal(page.invites().length, 0)
  assert.ok(!text(page.accounts()).includes(zh.empty))
})

test('Key controls and the password draft do not wait for balance reads, even after a mutation', async t => {
  const status = Promise.withResolvers()
  const first = Promise.withResolvers(), second = Promise.withResolvers()
  const calls = []
  const page = await accountsFixture(t, { keys: [STORED], pendingStatus: status.promise,
    balance: ({ force }) => { calls.push(force); return force ? second.promise : first.promise } })
  assert.ok(!text(page.accounts()).includes(zh.empty))
  assert.equal(page.invites().length, 0)
  status.resolve()
  await settle()
  assert.ok(text(page.accounts()).includes(STORED.label))
  assert.ok(text(page.accounts()).includes(zh.balanceLoading))
  for (const label of [zh.refresh, zh.keyRename, zh.keyRemove, zh.removeAll]) assert.equal(page.button(label).props.disabled, false)
  assert.equal(page.toggles()[0].props.disabled, false)
  await page.addKey('fixture')
  assert.deepEqual(calls, [false, true])
  assert.equal(page.balanceSignals[0].aborted, true)
  assert.ok(text(page.accounts()).includes('Key 1'))
  assert.equal(page.accounts().find(node => node.props.type === 'password').props.value, '')
  assert.equal(page.button(zh.refresh).props.disabled, false)
  second.resolve({ keys: [{ id: STORED.id, usage: { name: 'Latest balance' } }] })
  await settle()
  first.resolve({ keys: [{ id: STORED.id, usage: { name: 'Obsolete balance' } }] })
  await settle()
  assert.match(text(page.accounts()), /Latest balance/)
  assert.doesNotMatch(text(page.accounts()), /Obsolete balance/)
})

test('a balance RPC failure leaves Key actions usable and an obsolete failure cannot replace a refresh', async t => {
  const pending = Promise.withResolvers()
  const page = await accountsFixture(t, { keys: [STORED], balance: ({ force }) => {
    if (force) throw new Error('PackyCode balance unavailable')
    return pending.promise
  } })
  await act(async () => page.button(zh.refresh).props.onClick())
  await settle()
  pending.reject(new Error('PackyCode obsolete error'))
  await settle()
  assert.match(text(page.accounts()), /PackyCode balance unavailable/)
  assert.doesNotMatch(text(page.accounts()), /obsolete error/)
  assert.equal(page.button(zh.keyRemove).props.disabled, false)
  await page.removeAll()
  assert.deepEqual(page.alerts(), [])
  assert.ok(text(page.accounts()).includes(zh.empty))
})

test('manual balance mode skips automatic settings reads for both rings but preserves explicit refresh', async t => {
  const page = await accountsFixture(t, { keys: [STORED], autoReadSettingsBalance: false })
  await page.addKey('fixture')
  const reads = () => page.endpoints.filter(name => ['balance', 'images/balance'].includes(name))
  assert.deepEqual(reads(), [])
  assert.equal(page.timers.size, 0)
  await act(async () => page.button(zh.refresh).props.onClick())
  await act(async () => page.images().find(node => node.type === 'button' && text(node) === zh.refresh).props.onClick())
  await settle()
  assert.deepEqual(reads(), ['balance', 'images/balance'])
  const [composer, settings] = page.toggles()
  assert.equal(composer.props['aria-checked'], false)
  assert.equal(settings.props['aria-checked'], false)
  await act(async () => settings.props.onClick())
  await settle()
  assert.equal(page.toggles()[0].props['aria-checked'], false)
  assert.equal(page.toggles()[1].props['aria-checked'], true)
  assert.deepEqual(reads().slice(2).sort(), ['balance', 'images/balance'])
  assert.equal(page.timers.size, 1)
  await act(async () => page.toggles()[1].props.onClick())
  await settle()
  assert.equal(page.timers.size, 0)
  assert.equal(reads().length, 4)
})

test('adding the first key removes the invite at once', async t => {
  const page = await accountsFixture(t)
  assert.equal(page.invites().length, 1)
  await page.addKey('sk-fixture-not-a-real-key')
  assert.equal(page.invites().length, 0)
})

test('clearing every key empties the list and brings the invite back', async t => {
  const page = await accountsFixture(t, { keys: [STORED] })
  await page.removeAll()
  assert.deepEqual(page.alerts(), [])
  assert.ok(text(page.accounts()).includes(zh.empty), 'the empty-state note replaces the key list')
  assert.equal(page.invites().length, 1)
})

test('a refused key change is reported as a failed update, not as a failed status read', async t => {
  const page = await accountsFixture(t, { keys: [STORED], removeAllFails: true })
  await page.removeAll()
  assert.deepEqual(page.alerts(), [`${zh.saveError}: PackyCode could not save the key change in DSH's credential store`])
  assert.ok(text(page.accounts()).includes(STORED.label), 'the keys stay listed')
  assert.equal(page.invites().length, 0)
})
