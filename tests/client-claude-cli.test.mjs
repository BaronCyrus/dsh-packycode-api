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

const INSTALLED = { installed: true, version: '2.1.295', minVersion: '2.1.259', outdated: false, path: '/Users/u/.local/bin/claude', platform: 'darwin', command: 'npm install -g @anthropic-ai/claude-code --allow-scripts=@anthropic-ai/claude-code', updateCommand: 'claude update', install: { state: 'idle' }, processes: { live: 1, opened: 3, continued: 7 } }
const OUTDATED = { ...INSTALLED, version: '2.1.223', outdated: true, processes: { live: 0, opened: 0, continued: 0 } }
const KEYS = [
  { id: 'cc', label: 'cc key', addedAt: 1, active: true, disabled: false },
  { id: 'sale', label: 'sale key', addedAt: 2, active: false, disabled: false },
  { id: 'gpt', label: 'gpt key', addedAt: 3, active: false, disabled: false },
]
const CLAUDE_COVERAGE = { 'claude-opus-5-5': true, 'claude-sonnet-5-5': true, 'claude-haiku-5-5': true }

/** The built settings page against a channel answering the CLI endpoints from `cli`. */
async function page(t, cli, { agy = {}, codex, packyAvailable = true } = {}) {
  let current = structuredClone(cli)
  const answers = {
    status: () => ({ activeId: 'cc', writable: true, hosts: {}, defaults: {}, keys: KEYS }),
    balance: () => ({ activeId: 'cc', fetchedAt: 1, keys: [] }),
    groups: () => ({
      descriptions: {},
      keys: [
        { id: 'cc', groups: ['cc', 'codex'], coverage: CLAUDE_COVERAGE, claudeTransport: { transport: 'cli', reason: 'group', groups: ['cc'] } },
        { id: 'sale', groups: ['cc-sale'], coverage: CLAUDE_COVERAGE, claudeTransport: { transport: 'http', reason: 'group', groups: ['cc-sale'] } },
        { id: 'gpt', groups: ['codex'], coverage: { 'gpt-6.2-sol': true, 'gpt-6.3-astra': true, 'gemini-4-carbon': true, 'claude-opus-5-5': false }, claudeTransport: { transport: 'http', reason: 'group', groups: [] } },
      ],
    }),
    'codex-cli/status': () => codex ?? { installed: false },
    'codex-cli/latest': () => ({ version: codex?.latest }),
    'codex-cli/install': () => ({ ...codex, install: { action: 'install', state: 'running' } }),
    'codex-cli/update': () => ({ ...codex, install: { action: 'update', state: 'running' } }),
    'codex-cli/path': ({ path }) => ({ ...codex, configuredPath: path, path: path || codex.path }),
    'claude-cli/status': () => current,
    'claude-cli/install': () => (current = { ...current, install: { state: 'running', startedAt: 1 } }),
    'claude-cli/update': () => (current = { ...current, install: { state: 'running', action: 'update', startedAt: 1 } }),
  }
  const calls = []
  const rpc = { async call(channel, method, payload) {
    calls.push([channel, method, payload])
    if (channel === '/antigravity-cli' && !agy[method]) {
      return { ok: false, error: { code: 'gateway/internal', message: `transport failure for ${channel}/${method}: HTTP 405`, details: {} } }
    }
    const answer = channel === '/antigravity-cli' ? agy[method] : channel === '/packycode-api' && packyAvailable ? answers[method] : undefined
    return answer === undefined
      ? { ok: false, error: { code: 'packycode/request-failed', message: 'Unknown PackyCode endpoint', details: {} } }
      : { ok: true, value: structuredClone(answer(payload)) }
  } }
  let client
  const slots = new Map()
  const timers = []
  const window = {
    __ModuleLoader__: { load(spec) { client = spec.factory(name => name === 'react' ? react : jsx) } },
    setInterval: (fn, ms) => { timers.push({ fn, ms }); return timers.length }, clearInterval() {}, setTimeout: () => 0,
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
  }
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window, Event: class { constructor(type) { this.type = type } },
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
  const card = () => root.root.find(node => node.type === 'section' && node.findAll(child => child.type === 'h3' && text(child) === zh.cliTitle).length === 1)
  const finish = next => { current = { ...current, ...next } }
  return {
    root, calls, timers, card, finish,
    codexCard: () => root.root.findAllByType('section')
      .find(node => node.findAllByType('h3').some(heading => text(heading) === 'Codex CLI')),
    agyCard: () => root.root.findAllByType('section')
      .find(node => node.findAllByType('h3').some(heading => text(heading) === 'Antigravity CLI')),
    radios: () => card().findAll(node => node.props.role === 'radio'),
    button: label => card().find(node => node.type === 'button' && text(node) === label),
    chips: () => root.root.findAll(node => node.type === 'span' && typeof node.props.className === 'string' && node.props.className.includes('pkc-chip')).map(node => [text(node), node.props.title]),
  }
}

test('the Codex card invokes fixed install/update actions, polls the job, shows the route and saves/resets a host path', async t => {
  const codex = { installed: false, writable: true, command: 'npm install -g @openai/codex', latest: '0.178.0' }
  const view = await page(t, INSTALLED, { codex })
  const card = view.codexCard
  const button = label => card().find(node => node.type === 'button' && text(node) === label)
  assert.ok(text(card()).includes(zh.codexMissing))
  assert.ok(text(card()).includes(zh.codexHttpRoute))
  assert.equal(card().findByType('a').props.href, 'https://www.packyapi.ai/pricing')
  assert.ok(view.chips().some(([label, hint]) => label === zh.keyCodexCli && hint === zh.keyCodexHint))
  assert.equal(view.calls.filter(([, name]) => name === 'codex-cli/install').length, 0)
  await act(async () => button(zh.codexInstall).props.onClick())
  assert.ok(text(card()).includes(zh.cliInstalling))
  Object.assign(codex, { installed: true, version: '0.162.0', source: 'npm', path: '/usr/local/bin/codex',
    install: { state: 'succeeded', action: 'install', to: '0.162.0' }, processes: { live: 2, opened: 3, continued: 4 } })
  await act(async () => view.timers.find(timer => timer.ms === 2000).fn())
  assert.ok(text(card()).includes('0.162.0'))
  assert.ok(text(card()).includes('0.178.0'))
  assert.ok(text(card()).includes('运行中的 CLI 会话 2 个'))
  await act(async () => button(zh.codexUpdate).props.onClick())
  assert.ok(text(card()).includes(zh.cliUpdating))
  codex.version = '0.178.0'
  codex.install = { state: 'succeeded', action: 'update', to: '0.178.0' }
  await act(async () => view.timers.filter(timer => timer.ms === 2000).at(-1).fn())
  assert.match(text(card()), /已更新到 0\.178\.0/)
  const input = () => card().findByProps({ 'aria-label': zh.codexCustomPath })
  const custom = '/custom install/codex'
  act(() => input().props.onChange({ target: { value: custom } }))
  await act(async () => card().findByType('form').props.onSubmit({ preventDefault() {} }))
  await settle()
  assert.equal(input().props.value, custom)
  assert.match(text(card()), /路径已保存/)
  await act(async () => button(zh.codexAuto).props.onClick())
  assert.equal(input().props.value, '')
  assert.deepEqual(JSON.parse(JSON.stringify(view.calls.filter(([, method]) => /^codex-cli\/(install|update|path)$/.test(method))
    .map(([, method, payload]) => [method, payload]))), [
    ['codex-cli/install', {}], ['codex-cli/update', {}], ['codex-cli/path', { path: custom }], ['codex-cli/path', { path: '' }],
  ])
})

test('unverified Codex path and failed update offer an explanation without showing raw process output', async t => {
  const codex = { installed: false, configuredPath: '/missing/codex', issue: 'missing-path', writable: false,
    install: { state: 'failed', action: 'update', code: 'different-prefix', detail: 'private process text' } }
  const view = await page(t, INSTALLED, { codex })
  const card = view.codexCard()
  assert.ok(text(card).includes(zh.codexPrefix))
  assert.ok(text(card).includes(zh.codexInvalidPath))
  assert.ok(!text(card).includes('private process text'))
  assert.ok(card.findByProps({ 'aria-label': zh.codexCustomPath }).props.disabled)
})

test('the Windows npm card explains a missing native executable and offers repair through npm', async t => {
  const codex = { installed: true, source: 'npm', issue: 'missing-executable', writable: true,
    updateCommand: 'npm install -g @openai/codex@latest --include=optional', install: { state: 'idle' } }
  const view = await page(t, INSTALLED, { codex })
  const card = view.codexCard()
  assert.ok(text(card).includes(zh.codexMissingExe))
  assert.ok(text(card).includes(codex.updateCommand))
  assert.equal(card.findAll(node => node.type === 'button' && text(node) === zh.codexUpdate).length, 1)
})

test('the CLI card shows the installed CLI and its sessions, with no route to choose', async t => {
  const view = await page(t, INSTALLED)
  const content = text(view.card())
  assert.ok(content.includes(zh.cliIntro))
  assert.ok(content.includes('2.1.295'))
  assert.ok(content.includes('/Users/u/.local/bin/claude'))
  assert.ok(content.includes('运行中的 CLI 会话 1 个 · 已启动 3 次 · 续接 7 次'))
  // A key's groups decide its route; the card offers no switch.
  assert.deepEqual(view.radios(), [])
  assert.ok(!content.includes('Claude 通道'))
  assert.ok(!content.includes(zh.cliOutdated))
  assert.equal(view.card().findAll(node => node.type === 'button' && text(node) === zh.cliUpdate).length, 0)
  assert.equal(view.calls.some(([, endpoint]) => endpoint === 'claude-cli/install' || endpoint === 'claude-cli/update'), false)
})

test('an outdated CLI offers the update, which polls its progress and reports the new version', async t => {
  const view = await page(t, OUTDATED)
  const content = text(view.card())
  assert.ok(content.includes(zh.cliOutdated))
  assert.ok(content.includes('2.1.223'))
  assert.ok(content.includes('插件需要 2.1.259 或更新版本'))
  assert.ok(content.includes('将在本机执行：claude update'))
  await act(async () => view.button(zh.cliUpdate).props.onClick())
  await settle()
  // The browser sends no payload: what runs is decided on the host.
  assert.equal(JSON.stringify(view.calls.find(([, endpoint]) => endpoint === 'claude-cli/update')), JSON.stringify(['/packycode-api', 'claude-cli/update', {}]))
  assert.ok(text(view.card()).includes(zh.cliUpdating))
  const poll = view.timers.find(timer => timer.ms === 2_000)
  assert.ok(poll !== undefined, 'the panel polls the update')

  view.finish({ version: '2.1.303', outdated: false, install: { state: 'succeeded', action: 'update', from: '2.1.223', to: '2.1.303' } })
  await act(async () => poll.fn())
  await settle()
  const updated = text(view.card())
  assert.ok(updated.includes('已更新到 2.1.303。'))
  assert.ok(!updated.includes(zh.cliOutdated))
})

test('a failed update says why and keeps the button', async t => {
  const view = await page(t, { ...OUTDATED, install: { state: 'failed', action: 'update', code: 'still-outdated', detail: 'To update, run: brew upgrade claude-code' } })
  const content = text(view.card())
  assert.ok(content.includes(zh.cliUpdateFailed))
  assert.ok(content.includes('版本仍低于 2.1.259'))
  assert.ok(content.includes('brew upgrade claude-code'))
  assert.ok(view.button(zh.cliUpdate) !== undefined)
  assert.ok(!content.includes(zh.cliInstallFailed))
})

test('a usable CLI behind npm\'s latest offers the update without marking it too old', async t => {
  const view = await page(t, { ...INSTALLED, latest: '2.1.303', updateAvailable: true })
  const content = text(view.card())
  assert.ok(content.includes('有新版本 2.1.303，可以更新。当前版本仍可正常使用。'))
  assert.ok(content.includes('2.1.295'))
  assert.ok(!content.includes(zh.cliOutdated))
  assert.ok(content.includes('将在本机执行：claude update'))
  assert.ok(content.includes('运行中的 CLI 会话 1 个'))
  await act(async () => view.button(zh.cliUpdate).props.onClick())
  await settle()
  assert.equal(JSON.stringify(view.calls.find(([, endpoint]) => endpoint === 'claude-cli/update')), JSON.stringify(['/packycode-api', 'claude-cli/update', {}]))
  assert.ok(text(view.card()).includes(zh.cliUpdating))
  const poll = view.timers.find(timer => timer.ms === 2_000)
  assert.ok(poll !== undefined, 'the panel polls the update')

  view.finish({ version: '2.1.303', updateAvailable: false, install: { state: 'succeeded', action: 'update', from: '2.1.295', to: '2.1.303' } })
  await act(async () => poll.fn())
  await settle()
  const updated = text(view.card())
  assert.ok(updated.includes('已更新到 2.1.303。'))
  assert.ok(!updated.includes('有新版本'))
  assert.equal(view.card().findAll(node => node.type === 'button' && text(node) === zh.cliUpdate).length, 0)
})

test('an update that left the CLI behind says so and keeps the button; a no-op run is not called an update', async t => {
  const held = await page(t, { ...INSTALLED, latest: '2.1.303', updateAvailable: true, install: { state: 'failed', action: 'update', code: 'not-updated', latest: '2.1.303', detail: 'To update, run: brew upgrade claude-code' } })
  const content = text(held.card())
  assert.ok(content.includes(zh.cliUpdateFailed))
  assert.ok(content.includes('版本仍是 2.1.295，最新版是 2.1.303'))
  assert.ok(content.includes('brew upgrade claude-code'))
  assert.ok(held.button(zh.cliUpdate) !== undefined)
  assert.ok(!content.includes(zh.cliOutdated))

  const same = await page(t, { ...INSTALLED, install: { state: 'succeeded', action: 'update', from: '2.1.295', to: '2.1.295' } })
  const quiet = text(same.card())
  assert.ok(quiet.includes('更新命令已执行，版本仍是 2.1.295。'))
  assert.ok(!quiet.includes('已更新到'))
})

test('a missing CLI offers the install, which then polls its progress', async t => {
  const view = await page(t, { ...INSTALLED, installed: false, version: undefined, path: undefined, processes: { live: 0, opened: 0, continued: 0 } })
  assert.ok(text(view.card()).includes(zh.cliMissing))
  assert.ok(text(view.card()).includes(zh.cliMissingHint))
  await act(async () => view.button(zh.cliInstall).props.onClick())
  await settle()
  assert.ok(view.calls.some(([, endpoint]) => endpoint === 'claude-cli/install'))
  assert.ok(text(view.card()).includes(zh.cliInstalling))
  assert.ok(view.timers.some(timer => timer.ms === 2_000), 'the panel polls the install')
})

test('each key that reaches Claude says which route its Claude requests take', async t => {
  const view = await page(t, INSTALLED)
  const chips = view.chips()
  const cli = chips.find(([label]) => label === zh.keyClaudeCli)
  const http = chips.filter(([label]) => label === zh.keyClaudeHttp)
  assert.ok(cli !== undefined)
  assert.match(cli[1], /分组 cc 只接受官方 Claude Code 客户端/u)
  assert.equal(http.length, 1, 'a key without Claude coverage gets no route chip')
})

test('a key whose only known Gemini coverage is Carbon shows the Gemini family', async t => {
  const view = await page(t, INSTALLED)
  const gemini = view.root.root.find(node => node.type === 'span' && node.props.title === '✓ gemini-4-carbon')
  assert.equal(text(gemini), '✓ Gemini')
  assert.equal(gemini.props['data-state'], 'ok')
})

test('the GPT coverage chip names GPT-6.2 Sol and GPT-6.3 Astra', async t => {
  const view = await page(t, INSTALLED)
  const gpt = view.root.root.find(node => node.type === 'span' && node.props.title === '✓ gpt-6.2-sol\n✓ gpt-6.3-astra')
  assert.equal(text(gpt), '✓ GPT')
  assert.equal(gpt.props['data-state'], 'ok')
})


test('Antigravity Settings uses its own channel to install and poll while the PackyCode channel is unavailable', async t => {
  let state = { installed: false, install: { state: 'idle' } }
  const view = await page(t, INSTALLED, { packyAvailable: false, agy: {
    status: () => state,
    latest: () => ({ version: '1.5.25' }),
    install: () => (state = { installed: false, install: { state: 'running' } }),
  } })
  const card = view.agyCard
  assert.ok(card() && text(card()).includes('官方版本 1.5.25'))
  const install = card().findAllByType('button').find(button => text(button) === '安装 Antigravity CLI')
  assert.ok(install)
  await act(async () => install.props.onClick())
  await settle()
  const poll = view.timers.find(item => item.ms === 2_000)
  assert.ok(poll)
  state = { installed: true, version: '1.5.25', path: '/home/user/.local/bin/agy', install: { state: 'succeeded' } }
  await act(async () => poll.fn())
  await settle()
  assert.ok(text(card()).includes(state.path))
  assert.ok(!card().findAllByType('button').some(button => text(button) === '安装 Antigravity CLI'))
  assert.deepEqual(view.calls.filter(([ch]) => ch === '/antigravity-cli').map(([,method]) => method), ['status', 'latest', 'install', 'status'])
  assert.ok(!view.calls.some(([ch, method]) => ch === '/packycode-api' && method.startsWith('antigravity-cli/')))
})

test('Antigravity CLI Settings reads the local version on first open and refresh', async t => {
  let version = '1.5.25'
  const view = await page(t, INSTALLED, { agy: {
    status: () => ({ installed: true, version, path: '/home/user/.local/bin/agy', install: { state: 'idle' } }),
    latest: () => ({}),
  } })
  const card = view.agyCard
  assert.ok(card() && text(card()).includes(version))
  version = '1.5.26'
  const refresh = card().findAllByType('button').find(button => text(button) === zh.cliRecheck)
  await act(async () => refresh.props.onClick())
  await settle()
  assert.ok(text(card()).includes(version))
  assert.ok(view.calls.some(([ch, method, payload]) => ch === '/antigravity-cli' && method === 'status' && payload.force === true))
})

test('a host missing CLI management shows a host-specific explanation and the official guide', async t => {
  const view = await page(t, INSTALLED)
  const card = view.agyCard()
  assert.equal(text(card.find(node => node.props.role === 'alert')), zh.agyHostUnavailable)
  assert.ok(card.findByType('a').props.href.startsWith('https://antigravity.google/'))
  assert.ok(!view.calls.some(([ch, method]) => ch === '/packycode-api' && method.startsWith('antigravity-cli/')))
})

test('the Antigravity card updates without a PackyCode key, reports a failed attempt and polls a retry', async t => {
  const from = '1.5.9', to = '1.5.27'
  let state = { installed: true, version: from, supported: true, path: '/bin/agy', install: { state: 'idle' } }
  const view = await page(t, INSTALLED, { packyAvailable: false, agy: {
    status: () => state,
    latest: () => ({ version: to }),
    update: () => (state = { ...state, install: { action: 'update', state: 'running' } }),
  } })
  const button = label => view.agyCard().findAllByType('button').find(b => text(b) === label)
  const poll = () => act(async () => view.timers.findLast(timer => timer.ms === 2_000).fn())
  assert.ok(text(view.agyCard()).includes('官方版本 ' + to))
  assert.ok(!view.calls.some(([, method]) => method === 'update'))
  await act(async () => button(zh.agyUpdate).props.onClick())
  assert.equal(button(zh.cliUpdating).props.disabled, true)
  assert.equal(button(zh.cliRecheck).props.disabled, true)
  state = { ...state, install: { action: 'update', state: 'failed', code: 'not-updated' } }
  await poll()
  assert.equal(text(view.agyCard().findByProps({ role: 'alert' })), zh.agyNotUpdated)
  assert.equal(button(zh.agyUpdate).props.disabled, false)
  await act(async () => button(zh.agyUpdate).props.onClick())
  state = { ...state, version: to, install: { action: 'update', state: 'succeeded', from, to } }
  await poll()
  assert.ok(text(view.agyCard()).includes('已更新到 ' + to + '。'))
  assert.equal(button(zh.agyUpdate), undefined)
  const mutations = view.calls.filter(([, method]) => ['install', 'update'].includes(method))
  assert.deepEqual(JSON.parse(JSON.stringify(mutations)), [['/antigravity-cli', 'update', {}], ['/antigravity-cli', 'update', {}]])
})

test('Antigravity only offers an update for an installed, supported CLI strictly behind a known release', async t => {
  let local = { installed: true, supported: true, version: '1.5.27' }, latest = '1.5.27'
  const view = await page(t, INSTALLED, { agy: {
    status: () => ({ ...local, install: { state: 'idle' } }),
    latest: () => ({ version: latest }),
  } })
  const visible = () => view.agyCard().findAllByType('button').some(b => text(b) === zh.agyUpdate)
  assert.equal(visible(), false)
  for (const [installed, supported, version, official] of [
    [true, true, '1.10.0', '1.5.27'], [true, true, '1.5.27+local', '1.5.27'],
    [true, true, '1.5.9', undefined], [true, true, undefined, '1.5.27'],
    [false, true, undefined, '1.5.27'], [true, false, '1.5.9', '1.5.27'],
  ]) {
    local = { installed, supported, version }
    latest = official
    const refresh = view.agyCard().findAllByType('button').find(b => text(b) === zh.cliRecheck)
    await act(async () => refresh.props.onClick())
    assert.equal(visible(), false)
  }
})
