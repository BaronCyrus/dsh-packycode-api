import assert from 'node:assert/strict'
import test from 'node:test'

import {
  apply,
  Config,
  createComposerSettingsController,
  DEFAULT_SHOW_COMPOSER_BALANCE,
  PackyCodeKeyRing,
  readComposerSettings,
} from '../src/index.js'
import { fieldValue } from '../src/preferences.js'
import { createPackyCodeRpc } from '../src/rpc.js'
import { fakeCredentials } from './helpers.mjs'

test('showComposerBalance is volatile in Config, defaults to true, and rejects non-booleans', () => {
  assert.equal(Config.dict.showComposerBalance.meta.volatile, true)
  assert.equal(DEFAULT_SHOW_COMPOSER_BALANCE, true)
  assert.equal(fieldValue(Config({}).showComposerBalance), true)
  assert.equal(fieldValue(Config({ showComposerBalance: false }).showComposerBalance), false)
  assert.equal(fieldValue(Config({ showComposerBalance: true }).showComposerBalance), true)
  assert.equal(fieldValue(Config({ showComposerBalance: null }).showComposerBalance), true)
  for (const bad of ['false', 0, 1, {}, []]) {
    assert.throws(() => Config({ showComposerBalance: bad }), JSON.stringify(bad))
  }
})

test('settings and composer balance reads default on and unwrap volatile getters independently', () => {
  assert.equal(Config.dict.autoReadSettingsBalance.meta.volatile, true)
  assert.equal(fieldValue(Config({}).autoReadSettingsBalance), true)
  assert.equal(fieldValue(Config({ autoReadSettingsBalance: false }).autoReadSettingsBalance), false)
  assert.throws(() => Config({ autoReadSettingsBalance: 'false' }))
  const defaults = { showComposerBalance: true, autoReadSettingsBalance: true }
  assert.deepEqual(readComposerSettings(undefined), defaults)
  assert.deepEqual(readComposerSettings({}), defaults)
  for (const name of Object.keys(defaults)) {
    for (const value of [false, true]) {
      const expected = { ...defaults, [name]: value }
      assert.deepEqual(readComposerSettings({ [name]: value }), expected)
      assert.deepEqual(readComposerSettings({ [name]: { get: () => value } }), expected)
    }
  }
})

test('createComposerSettingsController validates booleans, writability, and storage failures', async () => {
  let stored = {}
  let writable = true
  let failWrite = false
  const writes = []
  const controller = createComposerSettingsController({
    readPreference: () => stored,
    isWritable: () => writable,
    writePreference: async patch => {
      if (failWrite) throw new Error('disk full sk-secret-must-not-leak')
      writes.push(patch)
      stored = { ...stored, ...patch }
    },
  })

  assert.deepEqual(controller.status(), { writable: true, showComposerBalance: true, autoReadSettingsBalance: true })

  for (const bad of [{}, { showComposerBalance: 'false' }, { showComposerBalance: 1 }, { autoReadSettingsBalance: 0 }]) {
    await assert.rejects(() => controller.update(bad), /must be a boolean/u)
  }

  const off = await controller.update({ showComposerBalance: false })
  assert.deepEqual(off, { writable: true, showComposerBalance: false, autoReadSettingsBalance: true })
  assert.deepEqual(writes, [{ showComposerBalance: false }])

  failWrite = true
  const rpc = createPackyCodeRpc({ composerSettings: controller })
  const failedSave = await rpc('composer/update', { showComposerBalance: true })
  assert.equal(failedSave.ok, false)
  assert.equal(failedSave.error.message, 'PackyCode could not save the composer balance setting')
  assert.equal(JSON.stringify(failedSave).includes('sk-secret'), false)

  failWrite = false
  writable = false
  await assert.rejects(() => controller.update({ showComposerBalance: true }), /not writable/u)
})

test('DSH 0.2 volatile composer balance skips composer gateway reads when off while keeping Settings balance reads intact', async t => {
  let state = Config({})
  let handler
  let gatewayReads = 0
  t.mock.method(globalThis, 'fetch', async url => {
    const pathname = new URL(url).pathname
    if (pathname === '/api/usage/token/') {
      gatewayReads += 1
      return Response.json({ data: { name: 'Main', total_available: 10_000_000, total_used: 2_500_000, unlimited_quota: false } })
    }
    throw new Error(`unexpected fetch: ${url}`)
  })

  const credentials = fakeCredentials()
  await new PackyCodeKeyRing(credentials).add('sk-composer-toggle-fixture-0001', 'Main key')

  const ctx = {
    credentials,
    logger: { warn: () => {} },
    fiber: { entry: { options: { id: 'packycode-api' } } },
    llm: {
      registerAdapter: () => () => {},
      registerConfigurableProviders: () => () => {},
    },
    on: () => () => {},
    get: () => undefined,
    inject(services, callback) {
      if (services.includes('llm')) return callback(ctx)
      if (services.includes('settings')) {
        return callback({
          effect: ctx.effect,
          settings: {
            writable: true,
            configure: () => () => {},
            update: async (_id, patch) => {
              state = Config({
                showComposerBalance: patch.showComposerBalance ?? fieldValue(state.showComposerBalance),
                autoReadSettingsBalance: patch.autoReadSettingsBalance ?? fieldValue(state.autoReadSettingsBalance),
              })
            },
          },
        })
      }
      if (services.includes('connection')) {
        return callback({
          effect: ctx.effect,
          connection: { rpc: { handle(channel, fn) { if (channel === '/packycode-api') handler = fn; return () => {} } } },
        })
      }
    },
    effect(fn) {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
  }

  apply(ctx, {
    get showComposerBalance() { return state.showComposerBalance },
    get autoReadSettingsBalance() { return state.autoReadSettingsBalance },
  })

  // On DSH 0.2 host overrides are non-volatile (writable: false), while composerBalance is volatile (writable: true).
  const initialStatus = await handler('status', {})
  assert.equal(initialStatus.ok, true)
  assert.equal(initialStatus.value.writable, false)
  assert.deepEqual(initialStatus.value.composerBalance, { writable: true, showComposerBalance: true, autoReadSettingsBalance: true })
  assert.equal((await handler('images/status', {})).value.showComposerBalance, true)

  const initialComposer = await handler('balance', { model: 'deepseek-flash', composer: true })
  assert.equal(initialComposer.ok, true)
  assert.equal(initialComposer.value.showComposerBalance, true)
  assert.equal(initialComposer.value.keys[0].usage.availableUsd, 20)
  assert.equal(gatewayReads, 1)

  // Turn composer balance off: composer balance RPC returns immediately without reading the gateway,
  // while Settings (`force: true`, no `composer: true`) still reads the balance.
  const toggledOff = await handler('composer/update', { showComposerBalance: false })
  assert.deepEqual(toggledOff, { ok: true, value: { writable: true, showComposerBalance: false, autoReadSettingsBalance: true } })
  assert.equal((await handler('images/status', {})).value.showComposerBalance, false)

  const hiddenComposer = await handler('balance', { model: 'deepseek-flash', composer: true, force: true })
  assert.deepEqual(hiddenComposer, { ok: true, value: { showComposerBalance: false } })
  assert.equal(gatewayReads, 1, 'no gateway request made for hidden composer balance')

  const manual = await handler('composer/update', { autoReadSettingsBalance: false })
  assert.deepEqual(manual.value, { writable: true, showComposerBalance: false, autoReadSettingsBalance: false })
  assert.deepEqual((await handler('status', {})).value.composerBalance, manual.value)
  assert.equal((await handler('images/status', {})).value.autoReadSettingsBalance, false)
  assert.equal(gatewayReads, 1)
  const settingsRead = await handler('balance', { force: true })
  assert.equal(settingsRead.ok, true)
  assert.equal(settingsRead.value.keys[0].usage.availableUsd, 20)
  assert.equal(settingsRead.value.showComposerBalance, false)
  assert.equal(gatewayReads, 2, 'Settings page still refreshes balances normally')
})
