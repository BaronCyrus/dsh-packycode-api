import assert from 'node:assert/strict'
import test from 'node:test'

import { createUserMessage } from '@deepseek-ai/dsh-llm'

import { PackyCodeKeyRing } from '../src/key-ring.js'
import { createRouteAdapter } from '../src/route.js'
import { responsesStream } from './fixtures/responses.mjs'
import { fakeCredentials } from './helpers.mjs'

const KEY = 'sk-fixture-only-not-a-real-key'

/** DSH 0.2.1's bash parameters, compiled: only `description` and `command` are required. */
const BASH = Object.freeze({
  name: 'bash',
  description: 'Execute a bash command (`bash -c`) and return its stdout/stderr.',
  parameters: {
    type: 'object',
    properties: {
      description: { type: 'string', description: 'Clear, concise description of what this command does.' },
      command: { type: 'string', description: 'The bash command to execute.' },
      timeoutMs: { type: 'number', description: 'Timeout in milliseconds.' },
      sandbox_permissions: { type: 'string', enum: ['workspace-write', 'danger-full-access'], description: 'The narrowest wider sandbox mode for a one-shot retry of the exact command the sandbox just denied; the retry asks the user for approval.' },
      justification: { type: 'string', description: 'Required with sandbox_permissions: one sentence for the user explaining why this exact command needs the wider access.' },
    },
    required: ['description', 'command'],
  },
})

/** The route over one fixture key, with every request body it sends. */
async function route(t, { getGptFastMode, getGptContextWindow } = {}) {
  const bodies = []
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    bodies.push(JSON.parse(await new Request(input, init).text()))
    return responsesStream()
  })
  const ring = new PackyCodeKeyRing(fakeCredentials())
  await ring.add(KEY, 'fixture')
  const adapter = createRouteAdapter({
    ring,
    keys: { active: () => ring.activeKey(), forRequest: (_model, key) => key, onKeyFailure: () => assert.fail('no key failure here') },
    getGptFastMode,
    getGptContextWindow,
  })
  const send = async (model, options) => {
    const prepared = await adapter.prepareCall('packycode', model)
    let finish
    for await (const chunk of prepared.stream({
      provider: 'packycode', model, sessionId: `${model}-session`,
      messages: [createUserMessage({ content: [{ type: 'text', text: 'Reply with ok' }], source: { kind: 'user' } })],
      ...options,
    })) if (chunk.type === 'finish') finish = chunk.reason
    assert.equal(finish.kind, 'stop', model)
    return bodies.at(-1)
  }
  return { adapter, bodies, send }
}

test('GPT-6.1 Terra takes each documented effort through the route, and off as effort none', async t => {
  const { bodies, send } = await route(t)
  for (const reasoningEffort of ['off', 'low', 'medium', 'high', 'xhigh', 'max']) {
    const body = await send('gpt-6.1-terra', { reasoningEffort })
    assert.equal(body.model, 'gpt-6.1-terra')
    // The Codex group refuses a Responses request without it.
    assert.equal(body.prompt_cache_key, 'gpt-6.1-terra-session')
    // PackyCode passes `none` through to Terra, which then answers without reasoning.
    assert.equal(body.reasoning.effort, reasoningEffort === 'off' ? 'none' : reasoningEffort)
  }
  assert.equal(bodies.length, 6)
})

test('GPT-6.2 Sol and GPT-6.3 Astra send every offered reasoning effort on Responses', async t => {
  const { send } = await route(t)
  for (const model of ['gpt-6.2-sol', 'gpt-6.3-astra']) {
    for (const reasoningEffort of ['low', 'medium', 'high', 'xhigh', 'max']) {
      const body = await send(model, { reasoningEffort })
      assert.equal(body.model, model)
      assert.equal(body.reasoning.effort, reasoningEffort, model)
    }
  }
})

test('GPT sends DSH\'s tools with strict false, so the model may leave the sandbox escalation pair out', async t => {
  const { send } = await route(t)
  // Without `strict`, PackyCode's GPT route made the model fill every optional
  // parameter, and edit/write refused the empty justification it gave.
  for (const model of ['gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6.3-astra']) {
    const [tool] = (await send(model, { reasoningEffort: 'high', tools: [BASH] })).tools
    assert.equal(tool.name, 'bash', model)
    assert.equal(tool.strict, false, model)
    assert.deepEqual(tool.parameters, BASH.parameters, model)
  }
  // DeepSeek, Grok and Hy4 leave optional parameters out without the field.
  for (const model of ['deepseek-flash', 'deepseek-v4-pro', 'grok-4.7', 'hy4']) {
    const [tool] = (await send(model, { reasoningEffort: 'high', tools: [BASH] })).tools
    assert.equal(Object.hasOwn(tool, 'strict'), false, model)
    assert.deepEqual(tool.parameters, BASH.parameters, model)
  }
})

test('a GPT chat budgets the reply against its prepared window, while a summary can read the full history', async t => {
  const model = 'gpt-6.2-sol'
  let current = '272k'
  const { adapter, bodies, send } = await route(t, { getGptContextWindow: () => current })
  const messages = [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'x'.repeat(700_000) }] })]
  const prepared = await adapter.prepareCall('packycode', model)
  current = '400k'
  const options = { provider: 'packycode', model, sessionId: 'context-test', messages }
  for await (const chunk of prepared.stream(options)) {
    if (chunk.type === 'finish') assert.equal(chunk.reason.kind, 'stop')
  }
  assert.ok(bodies[0].max_output_tokens > 0 && bodies[0].max_output_tokens < 128_000)
  assert.equal((await send(model, { messages })).max_output_tokens, 128_000)
  current = '272k'
  for await (const _ of adapter.stream(options)) { /* drain */ }
  assert.equal(bodies.at(-1).max_output_tokens, bodies[0].max_output_tokens)
  for (const purpose of ['compaction', 'session-title']) {
    assert.equal((await send(model, { purpose, messages })).max_output_tokens, 128_000)
  }
  assert.equal(bodies.some(body => 'context_window' in body || 'gptContextWindow' in body), false)
})

test('GPT Fast mode sends service_tier priority only for GPT chat turns, and switches immediately on the next request', async t => {
  let fast = false
  const { adapter, bodies, send } = await route(t, { getGptFastMode: () => fast })
  const gptModels = ['gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6.3-astra']
  const otherResponsesModels = ['deepseek-flash', 'deepseek-v4-pro', 'grok-4.7', 'hy4']

  // Off by default: no service_tier on any model.
  for (const model of gptModels) {
    const body = await send(model, { reasoningEffort: 'high' })
    assert.equal(Object.hasOwn(body, 'service_tier'), false, `${model} off`)
  }

  // Turn on: all three GPT models send service_tier: "priority" while keeping prompt_cache_key and strict: false.
  fast = true
  for (const model of gptModels) {
    const body = await send(model, { reasoningEffort: 'high', tools: [BASH] })
    assert.equal(body.service_tier, 'priority', `${model} on`)
    assert.equal(body.prompt_cache_key, `${model}-session`, `${model} cache key`)
    assert.equal(body.tools[0].strict, false, `${model} strict`)
  }

  // Non-GPT Responses models never receive service_tier, even when GPT Fast mode is on.
  for (const model of otherResponsesModels) {
    const body = await send(model, { reasoningEffort: 'high' })
    assert.equal(Object.hasOwn(body, 'service_tier'), false, `${model} must stay standard`)
  }

  // Background session titles skip Fast mode even on GPT models (including Astra → Sol title redirection).
  for (const model of gptModels) {
    const body = await send(model, { reasoningEffort: 'low', purpose: 'session-title' })
    assert.equal(Object.hasOwn(body, 'service_tier'), false, `${model} session-title`)
  }

  // Toggling off takes effect immediately even on an already-prepared call.
  const prepared = await adapter.prepareCall('packycode', 'gpt-6.2-sol')
  const runPrepared = async () => {
    for await (const _chunk of prepared.stream({
      provider: 'packycode', model: 'gpt-6.2-sol', sessionId: 'prepared-session', reasoningEffort: 'low',
      messages: [createUserMessage({ content: [{ type: 'text', text: 'ok' }], source: { kind: 'user' } })],
    })) { /* drain */ }
    return bodies.at(-1)
  }
  assert.equal((await runPrepared()).service_tier, 'priority')
  fast = false
  assert.equal(Object.hasOwn(await runPrepared(), 'service_tier'), false)
})
