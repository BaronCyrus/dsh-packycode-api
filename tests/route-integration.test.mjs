import assert from 'node:assert/strict'
import test from 'node:test'

import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

import { PACKYCODE_MODEL_IDS } from '../src/catalog.js'
import { DEFAULT_REASONING_LEVEL, DISPLAY_NAME, PROVIDER } from '../src/constants.js'
import { createPackyCodeProfile, createRouteAdapter, withoutReviewTemperature } from '../src/index.js'
import { PackyCodeKeyRing } from '../src/key-ring.js'
import { createPackyCodeProvider } from '../src/provider.js'
import { responsesStream } from './fixtures/responses.mjs'
import { fakeCredentials } from './helpers.mjs'

/**
 * The route composed exactly as `apply()` composes it, driven through the real
 * host adapter. Resolution and call preparation must work without reading a
 * credential or opening a model stream.
 */
function route({ reads = [] } = {}) {
  const provider = createPackyCodeProvider()
  const profile = createPackyCodeProfile(provider)
  const profiles = new Map([[PROVIDER, profile]])
  const adapter = new PiAiAdapter({
    profiles: () => profiles,
    resolveApiKey: async () => {
      reads.push('credential')
      return 'sk-test-not-a-real-key'
    },
    auth: Object.freeze({
      credentials: {
        async read() { return undefined },
        async list() { return [] },
        async modify() { throw new Error('unused') },
        async delete() { throw new Error('unused') },
      },
      authContext: Object.freeze({ env: async () => undefined, fileExists: async () => false }),
    }),
  })
  return { adapter, profile, reads }
}

test('the real adapter advertises the route under its display name', async () => {
  const { adapter, reads } = route()
  assert.deepEqual(adapter.providerInfo(PROVIDER), { id: PROVIDER, name: DISPLAY_NAME })
  const models = await adapter.listModels(PROVIDER)
  assert.deepEqual(models.map(model => model.id), [...PACKYCODE_MODEL_IDS])
  // DSH 0.2.1 lists a route only after its key resolves; that one check is
  // the only credential read a catalog read makes.
  assert.ok(reads.length <= 1, `listing read the credential ${reads.length} times`)
})

test('the resolved profile supplies the image budget and both versions of the per-image cap', () => {
  const { profile } = route()
  // The adapter skips defaults on an already resolved profile. Without the
  // divisor, DSH 0.3 passes NaN to the attachment service.
  assert.equal(profile.maxRequestImageBytes, 20 * 1024 * 1024)
  assert.equal(profile.requestImageBudgetCount, 20)
  assert.equal(profile.requestImageMaxBytes, 1024 * 1024)
  assert.equal(profile.maxImageBytes, 1024 * 1024)
})

test('DSH 0.2 returns a 1 MiB image limit for every catalog model', () => {
  const { adapter } = route()
  for (const model of PACKYCODE_MODEL_IDS) {
    const target = adapter.imageRequestTarget(PROVIDER, model, {
      attachmentId: 'fixture-not-a-real-attachment',
      mediaType: 'image/png',
      width: 1600,
      height: 900,
    })
    assert.equal(target.maxBytes, 1024 * 1024, model)
  }
})

test('without a usable key the route lists no models instead of failing, where DSH lists only with a key', async () => {
  // DSH 0.2.1 resolves the key before it lists and shows nothing without one;
  // DSH 0.2.0 lists the catalog regardless.
  const probe = route()
  await probe.adapter.listModels(PROVIDER)
  const listsOnlyWithKey = probe.reads.length > 0
  const ring = new PackyCodeKeyRing(fakeCredentials())
  const adapter = createRouteAdapter({ ring, keys: { active: () => ring.activeKey(), forRequest: (_model, key) => key, onKeyFailure() {} } })
  const expected = listsOnlyWithKey ? [] : [...PACKYCODE_MODEL_IDS]
  assert.deepEqual((await adapter.listModels(PROVIDER)).map(model => model.id), expected, 'no key stored')
  const { keys: [stored] } = await ring.add('sk-listing-fixture-not-a-real-key', 'fixture')
  assert.deepEqual((await adapter.listModels(PROVIDER)).map(model => model.id), [...PACKYCODE_MODEL_IDS])
  await ring.disable(stored.id, 'quota')
  assert.deepEqual((await adapter.listModels(PROVIDER)).map(model => model.id), expected, 'every key moved aside')
})

test('an official review request never carries temperature to a model that rejects it', async t => {
  const plain = { provider: 'packycode', model: 'gpt-6.2-sol', temperature: 0, messages: [] }
  assert.equal(withoutReviewTemperature(plain), plain, 'an ordinary request keeps its temperature')
  const purpose = withoutReviewTemperature({ ...plain, purpose: 'auto-review' })
  assert.equal('temperature' in purpose, false, '0.2.2 marks the request')
  assert.deepEqual(purpose, { provider: 'packycode', model: 'gpt-6.2-sol', messages: [], purpose: 'auto-review' })
  const review = withoutReviewTemperature({ ...plain, system: 'REVIEW_POLICY\nYou are the reviewer.' })
  assert.equal('temperature' in review, false, 'a 0.2.1 review is recognized by its policy')
  assert.deepEqual(review, { provider: 'packycode', model: 'gpt-6.2-sol', messages: [], system: 'REVIEW_POLICY\nYou are the reviewer.' })

  const ring = new PackyCodeKeyRing(fakeCredentials())
  await ring.add('sk-route-review-fixture-not-a-real-key', 'fixture')
  const keys = { active: () => ring.activeKey(), forRequest: (_model, key) => key, onKeyFailure() {} }
  const adapter = createRouteAdapter({ ring, keys, fallbackSessionId: 'route-fixture' })
  const bodies = []
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    bodies.push(JSON.parse(init.body))
    return responsesStream()
  })
  const send = async (options) => {
    const prepared = await adapter.prepareCall(PROVIDER, 'gpt-6.2-sol')
    for await (const _chunk of prepared.stream({
      provider: PROVIDER,
      model: 'gpt-6.2-sol',
      sessionId: 'route-fixture',
      maxTokens: 256,
      messages: [createUserMessage({ content: [{ type: 'text', text: 'Reply with ok' }], source: { kind: 'user' } })],
      ...options,
    })) { /* drain */ }
  }
  await send({ purpose: 'auto-review', temperature: 0 })
  await send({ temperature: 0 })
  assert.equal(bodies.length, 2)
  assert.equal(bodies[0].temperature, undefined, 'the review drops temperature')
  assert.equal(bodies[1].temperature, 0, 'a normal turn keeps it')
})

test('resolved metadata carries context, modalities, and the vendor efforts', async () => {
  const { adapter } = route()
  const claude = await adapter.resolveModel(PROVIDER, 'claude-opus-5-6')
  assert.equal(claude.context.contextWindow, 1_000_000)
  assert.deepEqual([...claude.inputModalities], ['text', 'image'])
  assert.deepEqual(claude.reasoning.efforts.map(effort => effort.id), ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(claude.reasoning.defaultEffort, DEFAULT_REASONING_LEVEL)
  assert.equal(claude.defaultMaxTokens, undefined)

  const deepseek = await adapter.resolveModel(PROVIDER, 'deepseek-flash')
  assert.deepEqual(deepseek.reasoning.efforts.map(effort => effort.id), ['off', 'low', 'high', 'max'])
  assert.deepEqual([...deepseek.inputModalities], ['text', 'image'])

  const pro = await adapter.resolveModel(PROVIDER, 'deepseek-v4-pro')
  assert.equal(pro.name, 'DeepSeek V4 Pro')
  assert.equal(pro.context.contextWindow, 1_000_000)
  assert.deepEqual([...pro.inputModalities], ['text'])
  assert.deepEqual(pro.reasoning.efforts.map(effort => effort.id), ['off', 'low', 'high', 'max'])
  assert.equal(pro.reasoning.defaultEffort, DEFAULT_REASONING_LEVEL)

  const sol = await adapter.resolveModel(PROVIDER, 'gpt-6.2-sol')
  assert.equal(sol.name, 'GPT-6.2 Sol')
  assert.equal(sol.context.contextWindow, 1_050_000)
  assert.deepEqual([...sol.inputModalities], ['text', 'image'])
  assert.deepEqual(sol.reasoning.efforts.map(effort => effort.id), ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(sol.reasoning.defaultEffort, DEFAULT_REASONING_LEVEL)

  const hy4 = await adapter.resolveModel(PROVIDER, 'hy4')
  assert.equal(hy4.name, 'Hy4')
  assert.equal(hy4.context.contextWindow, 1_024_000)
  assert.deepEqual([...hy4.inputModalities], ['text', 'image'])
  assert.deepEqual(hy4.reasoning.efforts.map(effort => effort.id), ['off', 'high'])
  assert.equal(hy4.reasoning.defaultEffort, DEFAULT_REASONING_LEVEL)

  for (const [id, name, effort] of [
    ['gemini-4-carbon', 'Gemini 4 Carbon', 'medium'],
    ['gemini-4-hydrogen', 'Gemini 4 Hydrogen', 'medium'],
    ['gemini-4-neon', 'Gemini 4 Neon', 'high'],
  ]) {
    const gemini = await adapter.resolveModel(PROVIDER, id)
    assert.equal(gemini.name, name)
    assert.equal(gemini.context.contextWindow, 1_048_576)
    assert.deepEqual([...gemini.inputModalities], ['text', 'image'])
    assert.deepEqual(gemini.reasoning.efforts.map(level => level.id), id === 'gemini-4-neon' ? ['low', 'medium', 'high', 'xhigh'] : id === 'gemini-4-hydrogen' ? ['low', 'medium'] : [effort])
  }
})

test('a session set to a model that left the catalog is refused as an unknown model', async () => {
  const { adapter, reads } = route()
  for (const model of ['gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6.2-astra', 'gpt-5.6-sol', 'gemini-4-argon', 'gemini-3.8-flash', 'claude-opus-5-5', 'claude-sonnet-5-5']) {
    await assert.rejects(async () => adapter.prepareCall(PROVIDER, model), { code: 'UNKNOWN_MODEL', message: `pi-ai provider "${PROVIDER}" has no configured model "${model}"` })
  }
  assert.deepEqual(reads, [])
})

test('preparing a call returns the model and a stream, without opening one', async () => {
  const { adapter, reads } = route()
  const prepared = await adapter.prepareCall(PROVIDER, 'gpt-6.2-sol')
  assert.equal(prepared.model.id, 'gpt-6.2-sol')
  assert.equal(typeof prepared.stream, 'function')
  assert.deepEqual(reads, [])
})

test('the profile carries the retry policy that makes rotation reachable', () => {
  const { profile } = route()
  assert.equal(profile.reasoning, DEFAULT_REASONING_LEVEL)
  assert.equal(profile.retryPolicy.mode, 'normal')
  // One route serves every model, so this budget applies to all of them.
  assert.equal(profile.retryPolicy.maxRetries, 20)
  for (const code of ['QUOTA', 'AUTH', 'INVALID_REQUEST', 'SERVER', 'TRANSPORT']) {
    assert.ok(profile.retryPolicy.retryableCodes.includes(code), `${code} must be retryable`)
  }
  assert.ok(profile.modelErrors instanceof Map)
  assert.ok(profile.configuredMaxTokens instanceof Map)
})
