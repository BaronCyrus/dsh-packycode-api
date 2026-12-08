import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'

import { apply, Config } from '../src/index.js'
import { fakeCredentials } from './helpers.mjs'
import { fieldValue } from '../src/preferences.js'

const USER_PATCH = '- id: permission\n  config:\n    defaultPreset: danger-full-access\n'

/**
 * A context shaped like the DSH host at the seams the search wiring touches:
 * the web service registry, the Loader's web entry, the running profile's
 * patch path, the initiating agent, and one of the two settings generations.
 */
async function makeContext({ settings: generation = '0.2' } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'packycode-wiring-'))
  const patchPath = join(dir, 'cordis.patch.yml')
  await writeFile(patchPath, USER_PATCH)

  const values = { searchProvider: 'default', searchBackend: 'deepseek' }
  const seen = { updates: [], configured: [], listeners: new Map(), handler: undefined, section: undefined }
  const providers = new Map()
  const dshSearch = { id: 'deepseek-official', available: () => true, search: async () => ({ sources: [{ url: 'https://dsh.example/' }], truncated: false }) }
  providers.set(dshSearch.id, dshSearch)
  const web = {
    searchProviders: providers,
    registerSearchProvider(provider) {
      if (providers.has(provider.id)) throw new Error(`duplicate ${provider.id}`)
      providers.set(provider.id, provider)
      return () => providers.delete(provider.id)
    },
  }
  const webEntry = {
    options: { id: 'web', config: { searchProvider: 'deepseek-official', fetchProvider: 'http' } },
    fiber: { config: { searchProvider: 'codex-subscription-auto', fetchProvider: 'http' } },
  }
  let modelProvider = 'packycode'
  const session = { id: 'session-1', requestContext: () => ({ provider: modelProvider }) }
  const services = {
    profileContext: { patchPath },
    loader: { entries: () => [webEntry] },
    agents: { currentInitiator: () => ({ session }) },
  }

  let settings
  if (generation === '0.2') {
    settings = {
      writable: true,
      async update(id, patch) {
        seen.updates.push({ id, patch })
        Object.assign(values, patch)
      },
      configure(presentation, owner) {
        seen.configured.push({ presentation, owner })
        return () => {}
      },
    }
  } else {
    let section
    settings = {
      installSection(_owner, ns, _schema, entry, hooks) {
        section = { ...entry }
        seen.section = { ns, hooks }
        hooks.setSource(() => section)
      },
      async update(ns, patch) {
        seen.updates.push({ id: ns, patch })
        section = { ...section, ...patch }
        seen.section.hooks.onChange()
      },
    }
  }

  const fiber = { entry: { options: { id: 'packycode-api' } } }
  const ctx = {
    credentials: fakeCredentials(),
    attachments: undefined,
    logger: { warn: () => {} },
    fiber,
    llm: { registerAdapter: () => () => {}, registerConfigurableProviders: () => () => {} },
    get: name => services[name],
    on(event, callback) {
      seen.listeners.set(event, callback)
      return () => {}
    },
    inject(names, callback) {
      if (names.includes('llm')) return callback(ctx)
      if (names.includes('settings')) return callback({ settings, effect: ctx.effect })
      if (names.includes('web')) return callback({ web, effect: ctx.effect })
      if (names.includes('tools')) return callback({ tools: { register: () => () => {} } })
      if (names.includes('connection')) {
        return callback({ effect: ctx.effect, connection: { rpc: { handle: (channel, handler) => { if (channel === '/packycode-api') seen.handler = handler; return () => {} } } } })
      }
      return callback(ctx)
    },
    effect(callback) {
      const disposer = callback()
      return typeof disposer === 'function' ? disposer : () => {}
    },
  }
  // DSH 0.2 hands volatile fields over as live references.
  const config = generation === '0.2'
    ? { searchProvider: { get: () => values.searchProvider }, searchBackend: { get: () => values.searchBackend } }
    : {}
  return {
    ctx,
    config,
    seen,
    providers,
    values,
    patchPath,
    setModelProvider: value => { modelProvider = value },
    cleanup: () => rm(dir, { recursive: true, force: true }),
  }
}

/** Let the reconcile chain started by a registration settle. */
const settle = () => new Promise(resolve => { setTimeout(resolve, 20) })

/** Observe the externally written patch, rather than racing a fixed 20 ms delay on CI. */
async function waitForPatch(path, expected) {
  const deadline = Date.now() + 2_000
  let value
  do {
    value = await readFile(path, 'utf8')
    if (expected.test(value)) return value
    await delay(5)
  } while (Date.now() < deadline)
  assert.match(value, expected)
}

test('the search preference fields are part of the plugin Config', () => {
  const resolved = new Config({})
  assert.equal(fieldValue(resolved.searchProvider), 'default')
  assert.equal(fieldValue(resolved.searchBackend), 'deepseek')
  assert.throws(() => new Config({ searchProvider: 'everything' }))
})

test('DSH 0.2: both providers register, and the panel switches routing through the profile patch', async t => {
  const env = await makeContext({ settings: '0.2' })
  t.after(env.cleanup)
  apply(env.ctx, env.config)
  await settle()

  assert.ok(env.providers.has('packycode-api'))
  assert.ok(env.providers.has('packycode-api-auto'))
  // The PackyCode panel is the editor; the generated page is hidden for this fiber.
  assert.deepEqual(env.seen.configured, [{ presentation: { auto: false }, owner: env.ctx.fiber }])
  assert.equal(typeof env.seen.listeners.get('loader/volatile-update'), 'function')

  const initial = await env.seen.handler('search/status', {})
  assert.equal(initial.ok, true)
  assert.equal(initial.value.searchProvider, 'default')
  assert.equal(initial.value.searchBackend, 'deepseek')
  assert.equal(initial.value.writable, true)
  assert.equal(initial.value.available, true)
  assert.deepEqual(initial.value.effective, { base: 'deepseek-official', runtime: 'codex-subscription-auto' })
  assert.deepEqual(initial.value.models, { deepseek: 'deepseek-flash', gpt: 'gpt-6.2-sol' })
  assert.equal(await readFile(env.patchPath, 'utf8'), USER_PATCH, 'the default selection writes nothing')

  const auto = await env.seen.handler('search/update', { searchProvider: 'auto' })
  assert.equal(auto.ok, true)
  // DSH 0.2 writes a volatile field of the plugin's own row.
  assert.deepEqual(env.seen.updates, [{ id: 'packycode-api', patch: { searchProvider: 'auto' } }])
  assert.equal(auto.value.searchProvider, 'auto')
  assert.deepEqual(auto.value.applied, { state: 'applied', fallback: 'deepseek-official' })
  const patched = await readFile(env.patchPath, 'utf8')
  assert.ok(patched.startsWith(USER_PATCH))
  assert.match(patched, /- id: web\n {2}config:\n {4}fetchProvider: http\n {4}searchProvider: packycode-api-auto\n/u)

  const backend = await env.seen.handler('search/update', { searchBackend: 'gpt' })
  assert.equal(backend.value.searchBackend, 'gpt')
  const refused = await env.seen.handler('search/update', { searchBackend: 'bing' })
  assert.equal(refused.ok, false)
  assert.match(refused.error.message, /not supported/u)

  const back = await env.seen.handler('search/update', { searchProvider: 'default' })
  assert.deepEqual(back.value.applied, { state: 'removed' })
  assert.equal(await readFile(env.patchPath, 'utf8'), USER_PATCH)
})

test('DSH 0.2: a volatile change made elsewhere is followed without a restart', async t => {
  const env = await makeContext({ settings: '0.2' })
  t.after(env.cleanup)
  apply(env.ctx, env.config)
  await settle()
  env.values.searchProvider = 'packycode'
  env.seen.listeners.get('loader/volatile-update')([['searchProvider']])
  await waitForPatch(env.patchPath, /searchProvider: packycode-api\n/u)
})

test('DSH 0.1.5: the preference lives in the installed section and its change hook reconciles', async t => {
  const env = await makeContext({ settings: '0.1' })
  t.after(env.cleanup)
  apply(env.ctx, {})
  await settle()
  assert.equal(env.seen.section.ns, 'packycode-api')
  const updated = await env.seen.handler('search/update', { searchProvider: 'packycode', searchBackend: 'gpt' })
  assert.equal(updated.ok, true)
  assert.deepEqual(env.seen.updates, [{ id: 'packycode-api', patch: { searchProvider: 'packycode', searchBackend: 'gpt' } }])
  assert.equal(updated.value.searchProvider, 'packycode')
  assert.equal(updated.value.searchBackend, 'gpt')
  assert.match(await readFile(env.patchPath, 'utf8'), /searchProvider: packycode-api\n/u)
})

test('the registered providers search with ring keys and route by the initiating model', async t => {
  const env = await makeContext({ settings: '0.2' })
  t.after(env.cleanup)
  apply(env.ctx, env.config)
  await settle()
  const added = await env.seen.handler('keys/add', { key: 'sk-search-key-0001', label: 'search' })
  assert.equal(added.ok, true)

  const original = globalThis.fetch
  const requests = []
  globalThis.fetch = async (url, init) => {
    requests.push({ url, key: new Headers(init.headers).get('x-api-key') })
    return {
      ok: true,
      status: 200,
      json: async () => ({
        content: [
          { type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://packy.example/', title: 'Packy result' }] },
          { type: 'text', text: 'summary' },
        ],
      }),
    }
  }
  t.after(() => { globalThis.fetch = original })

  const direct = await env.providers.get('packycode-api').search({ query: 'q' })
  assert.equal(direct.sources[0].url, 'https://packy.example/')
  assert.deepEqual(requests, [{ url: 'https://cf.api.fan/v1/messages', key: 'sk-search-key-0001' }])

  const auto = env.providers.get('packycode-api-auto')
  assert.equal((await auto.search({ query: 'q' })).sources[0].url, 'https://packy.example/')
  env.setModelProvider('anthropic')
  assert.equal((await auto.search({ query: 'q' })).sources[0].url, 'https://dsh.example/')
  assert.equal(requests.length, 2, 'the non-PackyCode request never reached the gateway')
})

test('patch writes run inside DSH\'s reload lock, and unlocked when that lock refuses to nest', async t => {
  const env = await makeContext({ settings: '0.2' })
  t.after(env.cleanup)
  let nested = false
  let locked = 0
  env.ctx.get = (original => name => (name === 'hmr'
    ? {
        async runExclusive(operation) {
          if (nested) throw new Error('HMR transactions cannot be nested')
          locked += 1
          return operation()
        },
      }
    : original(name)))(env.ctx.get)
  apply(env.ctx, env.config)
  await settle()
  const before = locked
  await env.seen.handler('search/update', { searchProvider: 'auto' })
  assert.equal(locked, before + 1)
  assert.match(await readFile(env.patchPath, 'utf8'), /searchProvider: packycode-api-auto\n/u)

  nested = true
  const updated = await env.seen.handler('search/update', { searchProvider: 'packycode' })
  assert.equal(updated.value.applied.state, 'applied')
  assert.match(await readFile(env.patchPath, 'utf8'), /searchProvider: packycode-api\n/u)
})

test('a profile without the web service keeps its route and reports search unavailable', async t => {
  const env = await makeContext({ settings: '0.2' })
  t.after(env.cleanup)
  const inject = env.ctx.inject
  env.ctx.inject = (names, callback) => (names.includes('web') ? undefined : inject(names, callback))
  apply(env.ctx, env.config)
  const status = await env.seen.handler('search/status', {})
  assert.equal(status.value.available, false)
  assert.equal(env.providers.has('packycode-api'), false)
})
