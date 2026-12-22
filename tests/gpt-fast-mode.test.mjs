import assert from 'node:assert/strict'
import test from 'node:test'

import { createUserMessage } from '@deepseek-ai/dsh-llm'

import {
  apply,
  Config,
  createGptSettingsController,
  createPackyCodeProvider,
  DEFAULT_GPT_CONTEXT_WINDOW,
  DEFAULT_GPT_FAST_MODE,
  GPT_CONTEXT_WINDOWS,
  GPT_FAST_SERVICE_TIER,
  isGptResponsesModel,
  PACKYCODE_MODELS,
  PackyCodeKeyRing,
  readGptFastMode,
  readGptSettings,
  withGptFastMode,
  withGptFastModeOptions,
} from '../src/index.js'
import { fieldValue } from '../src/preferences.js'
import { createPackyCodeRpc } from '../src/rpc.js'
import { responsesStream } from './fixtures/responses.mjs'
import { fakeCredentials } from './helpers.mjs'

test('gptFastMode is volatile in Config, defaults to false, and rejects non-booleans', () => {
  assert.equal(Config.dict.gptFastMode.meta.volatile, true)
  assert.equal(DEFAULT_GPT_FAST_MODE, false)
  assert.equal(GPT_FAST_SERVICE_TIER, 'priority')
  assert.equal(fieldValue(Config({}).gptFastMode), false)
  assert.equal(fieldValue(Config({ gptFastMode: true }).gptFastMode), true)
  assert.equal(fieldValue(Config({ gptFastMode: false }).gptFastMode), false)
  assert.equal(fieldValue(Config({ gptFastMode: null }).gptFastMode), false)
  for (const bad of ['true', 'priority', 0, 1, {}, []]) {
    assert.throws(() => Config({ gptFastMode: bad }), JSON.stringify(bad))
  }
})

test('readGptFastMode and readGptSettings default to false and unwrap volatile getters', () => {
  assert.equal(readGptFastMode(undefined), false)
  assert.equal(readGptFastMode({}), false)
  assert.equal(readGptFastMode({ gptFastMode: 'true' }), false)
  assert.equal(readGptFastMode({ gptFastMode: true }), true)
  assert.equal(readGptFastMode({ gptFastMode: { get: () => true } }), true)
  assert.equal(readGptFastMode({ gptFastMode: { get: () => false } }), false)
  assert.deepEqual(readGptSettings({ gptFastMode: { get: () => true } }), { gptFastMode: true, gptContextWindow: '1m' })
})

test('GPT context length is a volatile three-way choice and keeps the full catalog window by default', () => {
  assert.equal(Config.dict.gptContextWindow.meta.volatile, true)
  assert.equal(DEFAULT_GPT_CONTEXT_WINDOW, '1m')
  assert.deepEqual(GPT_CONTEXT_WINDOWS, ['272k', '400k', '1m'])
  assert.equal(fieldValue(Config({}).gptContextWindow), '1m')
  for (const id of GPT_CONTEXT_WINDOWS) {
    assert.equal(fieldValue(Config({ gptContextWindow: id }).gptContextWindow), id)
    assert.equal(readGptSettings({ gptContextWindow: { get: () => id } }).gptContextWindow, id)
  }
  for (const bad of ['400', '500k', 272000, true, {}, ['1m']]) {
    assert.throws(() => Config({ gptContextWindow: bad }))
    assert.equal(readGptSettings({ gptContextWindow: bad }).gptContextWindow, '1m')
  }
})

test('isGptResponsesModel matches only GPT chat models on openai-responses', () => {
  const gptIds = PACKYCODE_MODELS.filter(isGptResponsesModel).map(model => model.id)
  assert.deepEqual(gptIds, ['gpt-6.2-sol', 'gpt-6.3-astra'])
  assert.equal(isGptResponsesModel('gpt-6.2-sol'), true)
  assert.equal(isGptResponsesModel('gpt-6.1-terra'), false)
  assert.equal(isGptResponsesModel('gpt-image-2.6-flare'), false)
  assert.equal(isGptResponsesModel('deepseek-flash'), false)
  assert.equal(isGptResponsesModel('claude-opus-5-6'), false)
  assert.equal(isGptResponsesModel({ id: 'gpt-6.2-sol', api: 'openai-completions' }), false)
})

test('withGptFastMode does not mutate payloads, preserves explicit service_tier, and gives caller onPayload the last word', async () => {
  const original = { model: 'gpt-6.2-sol', input: [] }
  const next = withGptFastMode(original)
  assert.equal(next.service_tier, 'priority')
  assert.equal(Object.hasOwn(original, 'service_tier'), false)

  const preset = { model: 'gpt-6.2-sol', service_tier: 'flex' }
  assert.equal(withGptFastMode(preset), preset)

  const seen = []
  const wrapped = withGptFastModeOptions({
    onPayload: async payload => {
      seen.push(payload.service_tier)
      return { ...payload, custom: true }
    },
  })
  assert.equal(wrapped.serviceTier, 'priority')
  const result = await wrapped.onPayload({ model: 'gpt-6.2-sol' }, { id: 'gpt-6.2-sol' })
  assert.deepEqual(seen, ['priority'])
  assert.deepEqual(result, { model: 'gpt-6.2-sol', service_tier: 'priority', custom: true })
})

test('createPackyCodeProvider applies gptFastMode on both stream and streamSimple for GPT models only', async t => {
  const bodies = []
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    bodies.push(JSON.parse(await new Request(input, init).text()))
    return responsesStream()
  })
  const provider = createPackyCodeProvider({ gptFastMode: true })
  const gpt = PACKYCODE_MODELS.find(model => model.id === 'gpt-6.2-sol')
  const deepseek = PACKYCODE_MODELS.find(model => model.id === 'deepseek-flash')
  const context = { messages: [{ role: 'user', content: [{ type: 'text', text: 'ok' }], timestamp: Date.now() }] }

  for (const method of ['stream', 'streamSimple']) {
    for await (const _ of provider[method](gpt, context, { apiKey: 'sk-fixture-key', sessionId: 's1' })) { /* drain */ }
    assert.equal(bodies.at(-1).service_tier, 'priority', `${method} gpt`)

    for await (const _ of provider[method](deepseek, context, { apiKey: 'sk-fixture-key', sessionId: 's1' })) { /* drain */ }
    assert.equal(Object.hasOwn(bodies.at(-1), 'service_tier'), false, `${method} deepseek`)
  }
})

test('createGptSettingsController validates booleans, writability, and storage failures without leaking secrets', async () => {
  let stored = {}
  let writable = true
  let failWrite = false
  const writes = []
  const controller = createGptSettingsController({
    readPreference: () => stored,
    isWritable: () => writable,
    writePreference: async patch => {
      if (failWrite) throw new Error('disk error sk-secret-must-not-leak')
      writes.push(patch)
      stored = { ...stored, ...patch }
    },
  })

  assert.deepEqual(controller.status(), { writable: true, gptFastMode: false, gptContextWindow: '1m', serviceTier: 'priority' })

  await assert.rejects(() => controller.update({}), /not supported/u)
  for (const bad of [{ gptFastMode: 'true' }, { gptFastMode: 1 }, { gptFastMode: null }]) {
    await assert.rejects(() => controller.update(bad), /must be a boolean/u)
  }

  const on = await controller.update({ gptFastMode: true })
  assert.deepEqual(on, { writable: true, gptFastMode: true, gptContextWindow: '1m', serviceTier: 'priority' })
  assert.deepEqual(writes, [{ gptFastMode: true }])

  failWrite = true
  const rpc = createPackyCodeRpc({ gptSettings: controller })
  const failedSave = await rpc('gpt/update', { gptFastMode: false })
  assert.equal(failedSave.ok, false)
  assert.equal(failedSave.error.message, 'PackyCode could not save the GPT fast mode setting')
  assert.equal(JSON.stringify(failedSave).includes('sk-secret'), false)
  const failedLength = await rpc('gpt/update', { gptContextWindow: '272k' })
  assert.equal(failedLength.ok, false)
  assert.equal(failedLength.error.message, 'PackyCode could not save the GPT context window')
  assert.equal(controller.status().gptContextWindow, '1m')

  failWrite = false
  writable = false
  await assert.rejects(() => controller.update({ gptFastMode: false }), /not writable/u)
  await assert.rejects(() => controller.update({ gptContextWindow: '400k' }), /not writable/u)
})

test('GPT changes validate the full patch and only refresh models when the context length changes', async () => {
  let stored = { gptFastMode: true }
  const changes = []
  const writes = []
  const controller = createGptSettingsController({
    readPreference: () => stored,
    isWritable: () => true,
    writePreference: async patch => {
      writes.push(patch)
      stored = { ...stored, ...patch }
      controller.reconcile() // loader/volatile-update may arrive before settings.update returns.
    },
    onChange: () => changes.push(stored.gptContextWindow),
  })
  const rpc = createPackyCodeRpc({ gptSettings: controller })
  for (const bad of [null, '500k', 400000, 'constructor', ['272k']]) {
    const result = await rpc('gpt/update', { gptFastMode: false, gptContextWindow: bad })
    assert.equal(result.ok, false)
  }
  assert.deepEqual(writes, [])
  const saved = await rpc('gpt/update', { gptContextWindow: '400k', unrelated: true })
  assert.equal(saved.value.gptFastMode, true)
  assert.equal(saved.value.gptContextWindow, '400k')
  assert.deepEqual(writes, [{ gptContextWindow: '400k' }])
  await controller.update({ gptFastMode: false })
  assert.equal(controller.status().gptContextWindow, '400k')
  assert.deepEqual(changes, ['400k'])
  stored.gptContextWindow = '272k'
  controller.reconcile()
  assert.deepEqual(changes, ['400k', '272k'])
})

for (const generation of ['0.1', '0.2']) {
  test(`DSH ${generation}: toggling gpt/update changes outgoing GPT Responses service_tier without restarting`, async t => {
    let values = {}
    let handler
    let registeredAdapter
    const bodies = []
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      const request = new Request(input, init)
      const pathname = new URL(request.url).pathname
      if (pathname === '/v1/responses') {
        bodies.push(await request.json())
        return responsesStream()
      }
      if (pathname === '/v1/chat/completions') {
        return Response.json({ error: { message: '当前令牌未覆盖供应商（已选分组=[azure-officially]）' } }, { status: 400 })
      }
      return Response.json({ data: [] })
    })

    const credentials = fakeCredentials()
    await new PackyCodeKeyRing(credentials).add('sk-gpt-fast-fixture-0001', 'HTTP key')

    const settings = {
      writable: true,
      configure: () => () => {},
      async update(_id, patch) {
        values = { ...values, ...patch }
      },
    }
    if (generation === '0.1') {
      settings.installSection = (_ctx, _ns, _schema, initial, hooks) => {
        values = { ...initial, ...values }
        hooks.setSource(() => values)
      }
    }

    const ctx = {
      credentials,
      logger: { warn: () => {} },
      fiber: { entry: { options: { id: 'packycode-api' } } },
      llm: {
        registerAdapter(_providers, adapter) {
          registeredAdapter = adapter
          return () => {}
        },
        registerConfigurableProviders: () => () => {},
      },
      on: () => () => {},
      get: () => undefined,
      inject(services, callback) {
        if (services.includes('llm')) return callback(ctx)
        if (services.includes('settings')) return callback({ effect: ctx.effect, settings })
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

    const config = generation === '0.2'
      ? { gptFastMode: { get: () => values.gptFastMode }, gptContextWindow: { get: () => values.gptContextWindow } }
      : {}
    apply(ctx, config)

    const sendGpt = async () => {
      const prepared = await registeredAdapter.prepareCall('packycode', 'gpt-6.2-sol')
      for await (const _ of prepared.stream({
        provider: 'packycode',
        model: 'gpt-6.2-sol',
        sessionId: 'fast-wiring-session',
        reasoningEffort: 'low',
        messages: [createUserMessage({ content: [{ type: 'text', text: 'ok' }], source: { kind: 'user' } })],
      })) { /* drain */ }
      return bodies.at(-1)
    }

    assert.deepEqual(await handler('gpt/status', {}), {
      ok: true,
      value: { writable: true, gptFastMode: false, gptContextWindow: '1m', serviceTier: 'priority' },
    })
    assert.equal(Object.hasOwn(await sendGpt(), 'service_tier'), false)

    assert.deepEqual(await handler('gpt/update', { gptFastMode: true }), {
      ok: true,
      value: { writable: true, gptFastMode: true, gptContextWindow: '1m', serviceTier: 'priority' },
    })
    assert.equal((await sendGpt()).service_tier, 'priority')

    const original = await registeredAdapter.prepareCall('packycode', 'gpt-6.2-sol')
    for (const [id, expected] of [['400k', 400_000], ['272k', 272_000], ['1m', 1_050_000], ['400k', 400_000]]) {
      const updated = await handler('gpt/update', { gptContextWindow: id })
      assert.equal(updated.value.gptContextWindow, id)
      assert.equal(updated.value.gptFastMode, true)
      for (const model of PACKYCODE_MODELS) {
        const info = await registeredAdapter.resolveModel('packycode', model.id)
        const prepared = await registeredAdapter.prepareCall('packycode', model.id)
        assert.equal(info.context.contextWindow, isGptResponsesModel(model) ? expected : model.contextWindow, model.id)
        assert.deepEqual(prepared.model.context, info.context, model.id)
      }
    }
    assert.equal(original.model.context.contextWindow, 1_050_000)
    assert.equal(bodies.length, 2, 'saving a setting does not send a request')

    assert.deepEqual(await handler('gpt/update', { gptFastMode: false }), {
      ok: true,
      value: { writable: true, gptFastMode: false, gptContextWindow: '400k', serviceTier: 'priority' },
    })
    assert.equal(Object.hasOwn(await sendGpt(), 'service_tier'), false)
  })
}
