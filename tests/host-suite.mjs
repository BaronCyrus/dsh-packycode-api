import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import vm from 'node:vm'

import manifest from '../package.json' with { type: 'json' }
import compatibility from '../compatibility.json' with { type: 'json' }
import { createVisionFixture } from '../scripts/vision-fixture.mjs'
import { anthropicStream, POLICY_REFUSAL } from './fixtures/anthropic.mjs'
import { messageItem, responsesStream } from './fixtures/responses.mjs'
import { fakeCredentials } from './helpers.mjs'

// Each entry point runs in its own node:test process, so imports of src/
// resolve against exactly one host for the lifetime of the suite.
const fixture = new URL(import.meta.url).searchParams.get('fixture')
const {
  BasicCompactionEngine, composeEntries, Context, createUserMessage, evaluatePluginCompatibility, getDshRuntimeVersion,
  hostRequire, LlmRuntime, loadProfileDirectory, NativeToolRegistry, ToolRuntime,
} = await import(fixture)
const runtimeVersion = getDshRuntimeVersion()
const rc040 = fixture === 'packycode-host-v040-fixture'

// Resolve the plugin's imports just as a profile does, against the host's own
// graph. Keep the hook local to this import and leave the 0.2 suite untouched.
const host = import.meta.resolve(fixture)
const source = new URL('../src/', import.meta.url).href
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(source) && /^@(deepseek-ai|earendil-works)\//u.test(specifier)) {
      return next(specifier, { ...context, parentURL: host })
    }
    return next(specifier, context)
  },
})
const plugin = await import('../src/index.js').finally(() => hook.deregister())

test(`DSH ${runtimeVersion} accepts the declared hosts without a version exemption`, () => {
  const { dependencies } = hostRequire('./package.json')
  assert.equal(runtimeVersion, dependencies['@deepseek-ai/dsh-app-boot'])
  for (const peer of ['@deepseek-ai/cordis', '@earendil-works/pi-ai']) {
    assert.ok(manifest.peerDependencies[peer].split(' || ').includes(dependencies[peer]), peer)
  }
  if (rc040) {
    assert.equal(runtimeVersion, compatibility.latestTested)
    assert.equal(dependencies['@earendil-works/pi-ai'], compatibility.piAi)
  }
  assert.ok(compatibility.supported.includes(runtimeVersion))
  assert.equal(evaluatePluginCompatibility(manifest), undefined)
  for (const version of compatibility.supported) {
    assert.equal(evaluatePluginCompatibility(manifest, {}, version), undefined, version)
  }
  for (const [name, range] of Object.entries(manifest.peerDependencies)) {
    if (name.startsWith('@deepseek-ai/dsh-')) assert.equal(range, compatibility.acceptedRuntimeRange, name)
  }
})

test('DSH admits supported older hosts and the 0.4.0 release candidates', () => {
  // DSH checks these peers before loading any plugin code. Use its own parser
  // for simulated releases, including prereleases of later patches.
  for (const version of [
    '0.1.5-rc.1', '0.2.0', '0.2.99', '0.3.0-rc.1', '0.3.0-rc.99',
    '0.3.0', '0.3.1-rc.1', '0.3.1', '0.3.99', '0.4.0-rc.1', '0.4.0-rc.2', '0.4.0-rc.99',
  ]) {
    assert.equal(evaluatePluginCompatibility(manifest, {}, version), undefined, version)
  }
})

test('DSH rejects unsupported previews, stable 0.4.0 and later releases', () => {
  for (const version of [
    '0.1.5-rc.0', '0.3.0-alpha.1', '0.3.0-rc.0',
    '0.4.0-0', '0.4.0-alpha.3', '0.4.0-rc.0', '0.4.0', '0.4.1-rc.1', '0.4.1', '0.5.0-rc.1',
  ]) {
    assert.equal(evaluatePluginCompatibility(manifest, {}, version)?.exempted, false, version)
  }
})

test(`DSH ${runtimeVersion} loads the PackyCode profile bundle without an exemption`, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'packycode-profile-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const installed = join(dir, 'node_modules', manifest.name)
  await mkdir(installed, { recursive: true })
  await writeFile(join(dir, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: [manifest.name] } } }))
  for (const file of ['package.json', manifest.dsh.bundle.patch]) {
    await copyFile(new URL('../' + file, import.meta.url), join(installed, file))
  }
  const profile = loadProfileDirectory('dsh', dir, hostRequire.resolve('@deepseek-ai/dsh-app-boot/package.json'))
  assert.deepEqual(profile.skippedBundles, [])
  assert.deepEqual(composeEntries(profile.layers.map(layer => layer.patches)), [{ id: 'packycode-api', name: manifest.name }])
})

async function route(t, { attachments, claudeCli, codex, resolveWorkingDirectory, getGptContextWindow, getRouteSettings } = {}) {
  const ring = new plugin.PackyCodeKeyRing(fakeCredentials())
  const failed = []
  const adapter = plugin.createRouteAdapter({
    ring, resolveAttachments: () => attachments, claudeCli, codex, resolveWorkingDirectory, getGptContextWindow, getRouteSettings,
    keys: {
      active: () => ring.activeKey(), forRequest: (_model, key) => key,
      idOf: () => 'key', groupsOf: () => ['codex'],
      onKeyFailure: kind => failed.push(kind),
    },
  })
  assert.deepEqual(await adapter.listModels('packycode'), [])
  await ring.add('fixture-credential', runtimeVersion)
  const ctx = new Context()
  const llm = new LlmRuntime(ctx)
  llm.registerAdapter(['packycode'], adapter)
  t.after(() => ctx.fiber.dispose())
  return { adapter, llm, failed, ctx }
}

for (const model of ['gpt-6.3-astra', 'gpt-6.2-sol']) for (const vision of [false, true]) {
  test(`DSH ${runtimeVersion} ${model} entering plan mode mid-session keeps user input and ${vision ? 'images' : 'text'} aligned`, async t => {
    const { createSystemMessage, createDeveloperMessage, createAssistantMessage } = hostRequire('@deepseek-ai/dsh-llm')
    const input = []
    const codex = plugin.createCodexTransport({
      access: () => ({ plan: true }),
      binary: () => 'fake',
      open: async () => ({
        close() {},
        async prompt(blocks, turn) {
          input.push(...blocks)
          assert.equal(turn.plan, true)
          turn.notify('item/completed', { item: { type: 'plan', text: '# Check inventory' } })
        },
      }),
    })
    t.after(() => codex.close())
    const image = createVisionFixture('red')
    const { llm } = await route(t, { codex, attachments: image.attachments })
    const user = (text, kind = 'user', extra = []) => createUserMessage({ source: { kind }, content: [{ type: 'text', text }, ...extra] })
    const messages = [
      createSystemMessage('Initial system'),
      user('Remember the inventory case'),
      createAssistantMessage({ source: { kind: 'model', provider: 'packycode', model }, content: [{ type: 'text', text: 'Noted' }] }),
      createSystemMessage('Internal plan instructions'),
      user('Plan mode on', 'plan-mode'),
      user('Plan the fix', 'user', vision ? [image.block] : []),
      createDeveloperMessage({ source: { kind: 'tool-registry' }, content: [{ type: 'tool-addition', toolName: 'exit_plan_mode' }] }),
    ]
    const prepared = await llm.prepareCall({ provider: 'packycode', model, reasoningEffort: 'high' })
    const tools = [{ name: 'exit_plan_mode', description: 'Submit a plan', parameters: { type: 'object', properties: {} } }]
    let finish
    for await (const event of prepared.stream({ ...prepared.config, sessionId: 'desktop-plan', messages, tools })) {
      if (event.type === 'finish') finish = event.reason
    }
    assert.equal(finish?.kind, 'tool-calls', finish?.failure?.message)
    assert.match(JSON.stringify(input), /Plan the fix/)
    assert.doesNotMatch(JSON.stringify(input), /Internal plan instructions|Plan mode on|system-reminder|Initial system/)
    assert.equal(input.filter(b => b.type === 'image').length, Number(vision))
  })
}

test(`DSH ${runtimeVersion} Sol handles a native receipt, permission decisions and plan approval across system updates`, async t => {
  const { BlockAssembler, createSystemMessage, createToolResultMessage } = hostRequire('@deepseek-ai/dsh-llm')
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-sol-host-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const model = 'gpt-6.2-sol'
  const messages = [createSystemMessage('Initial host context')]
  let mirror, planning = false, decision = 'rejected'
  const sessionId = 'sol-plan'
  const agent = { session: { id: sessionId }, ctx: { tools: { register(tool) { mirror = tool; return () => {} } } } }
  const approvals = []
  const services = {
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) },
    planMode: { get: () => ({ active: planning }) },
    approval: { request: async req => { approvals.push(req.agent); return decision } },
  }
  const bridge = plugin.createCodexBridge({ serviceFor: (_, name) => services[name] })
  const codex = plugin.createCodexTransport({
    access: request => bridge.access(agent, request),
    binary: () => fileURLToPath(new URL('./fixtures/fake-codex.mjs', import.meta.url)),
  })
  t.after(async () => { bridge.close(); await codex.close() })
  const { llm } = await route(t, { codex, resolveWorkingDirectory: () => cwd })
  const step = async text => {
    bridge.attach(agent)
    if (text) messages.push(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    const tools = [mirror, ...(planning ? [{ name: 'exit_plan_mode', description: 'Review', parameters: { type: 'object', properties: {} } }] : [])]
    const prepared = await llm.prepareCall({ provider: 'packycode', model, reasoningEffort: 'high' })
    const builder = new BlockAssembler()
    for await (const chunk of prepared.stream({ ...prepared.config, sessionId, messages, tools, signal: AbortSignal.timeout(5000) })) builder.push(chunk)
    assert.notEqual(builder.finish.kind, 'error', builder.finish.failure?.message)
    messages.push(builder.message({ kind: 'model', provider: 'packycode', model }))
    const blocks = builder.blocks()
    return { call: blocks.find(b => b.type === 'tool-call'), text: blocks.filter(b => b.type === 'text').map(b => b.text).join('') }
  }
  const { call } = await step('action')
  assert.equal(call.name, 'codex_cli')
  const args = JSON.parse(call.arguments)
  const result = await mirror.execute(args, { agent, callId: call.id })
  assert.equal(result.meta.exitCode, 0)
  messages.push(createToolResultMessage({ callId: call.id, content: mirror.output.render(args, result), isError: false }))
  assert.equal((await step()).text, 'command complete')
  assert.equal(JSON.parse((await step('permission')).text).decision, 'decline')
  decision = 'allowed-once'
  assert.equal(JSON.parse((await step('permission')).text).decision, 'accept')
  assert.deepEqual(approvals, [agent, agent])
  planning = true
  messages.push(createSystemMessage('Read-only planning now'))
  const { call: review } = await step('plan')
  assert.equal(review.name, 'exit_plan_mode')
  planning = false
  await codex.closeSession(sessionId)
  messages.push(createToolResultMessage({ callId: review.id, content: [{ type: 'text', text: 'Plan approved — plan mode exited.' }], isError: false }))
  messages.push(createSystemMessage('Restore workspace-write'))
  const resumed = JSON.parse((await step()).text)
  assert.equal(resumed.model, model)
  assert.equal(resumed.sandbox, 'workspace-write')
  assert.match(resumed.input.at(-1).text, /approved by the user/)
  assert.doesNotMatch(JSON.stringify(resumed.input), /Initial host context|Read-only planning now|Restore workspace-write/)
})

test(`DSH ${runtimeVersion} steers Astra High with the admitted attachment, excluding host context`, async t => {
  const { BlockAssembler, createToolResultMessage } = hostRequire('@deepseek-ai/dsh-llm')
  const model = 'gpt-6.3-astra'
  const sessionId = 'astra-steering'
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-steering-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  let mirror
  const agent = {
    session: { id: sessionId }, inbox: { nextStep: [] },
    ctx: { tools: { register(definition) { mirror = definition; return () => {} } } },
  }
  const bridge = plugin.createCodexBridge({ serviceFor: (_, service) => service === 'approval' ? { request: () => 'rejected' } : undefined })
  bridge.attach(agent)
  const codex = plugin.createCodexTransport({
    access: request => bridge.access(agent, request),
    binary: () => fileURLToPath(new URL('./fixtures/fake-codex.mjs', import.meta.url)),
  })
  t.after(async () => { bridge.close(); await codex.close() })
  const image = createVisionFixture('blue')
  const { llm } = await route(t, { codex, attachments: image.attachments, resolveWorkingDirectory: () => cwd })
  const user = (text, extra = [], kind = 'user') => createUserMessage({ source: { kind }, content: [{ type: 'text', text }, ...extra] })
  const messages = [user('wait')]
  const step = async onProgress => {
    const prepared = await llm.prepareCall({ provider: 'packycode', model, reasoningEffort: 'high' })
    const builder = new BlockAssembler()
    for await (const chunk of prepared.stream({ ...prepared.config, sessionId, messages, tools: [mirror], signal: AbortSignal.timeout(5000) })) {
      builder.push(chunk)
      if (chunk.type === 'reasoning-delta') onProgress?.()
    }
    assert.notEqual(builder.finish.kind, 'error', builder.finish.failure?.message)
    messages.push(builder.message({ kind: 'model', provider: 'packycode', model }))
    return builder.blocks()
  }
  await step(() => {
    if (!agent.inbox.nextStep.length) agent.inbox.nextStep.push(user('blue sample', [image.block]))
    codex.wakeForSteering(sessionId)
  })
  messages.push(...agent.inbox.nextStep.splice(0), user('host metadata', [], 'runtime-context'))
  const call = (await step()).find(b => b.type === 'tool-call')
  const args = JSON.parse(call.arguments)
  const shown = await mirror.execute(args, { agent, callId: call.id })
  messages.push(createToolResultMessage({ callId: call.id, content: mirror.output.render(args, shown), isError: false }))
  const final = JSON.parse((await step()).find(b => b.type === 'text').text)
  assert.equal(final.turns, 1)
  assert.equal(final.notes.length, 1)
  assert.equal(final.notes[0].length, 2)
  assert.equal(final.notes[0][0].text, 'blue sample')
  assert.match(final.notes[0][1].url, /^data:image\//u)
  assert.equal(codex.stats().opened, 1)
})

async function send(prepared, content = []) {
  const messages = [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Describe.' }, ...content] })]
  for await (const chunk of prepared.stream({ ...prepared.config, sessionId: 'host-test', messages })) {
    if (chunk.type === 'finish') return chunk.reason
  }
  assert.fail('no terminal event')
}

test(`DSH ${runtimeVersion} prepares calls for every catalog model`, async t => {
  const { llm } = await route(t)
  for (const model of plugin.PACKYCODE_MODEL_IDS) {
    const prepared = await llm.prepareCall({ provider: 'packycode', model })
    assert.equal(prepared.config.model, model)
    assert.equal(prepared.config.provider, 'packycode')
  }
})

test(`DSH ${runtimeVersion} keeps a PackyCode title request separate from the prepared chat route`, async t => {
  const { llm } = await route(t)
  const bodies = []
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    bodies.push(await new Request(input, init).json())
    return responsesStream([messageItem('Inventory')])
  })
  const config = { provider: 'packycode', model: 'gpt-6.3-astra', reasoningEffort: 'high' }
  const chat = await llm.prepareCall(config)
  const prepared = await llm.prepareCall({ ...config, maxTokens: 4096 })
  const messages = [createUserMessage({
    source: { kind: 'dsh-session-title-llm' }, content: [{ type: 'text', text: 'Check the inventory' }],
  })]
  const title = Object.freeze({ ...prepared.config, sessionId: 'title', purpose: 'session-title', messages })
  for await (const chunk of prepared.stream(title)) {
    if (chunk.type === 'finish') assert.equal(chunk.reason.kind, 'stop')
  }
  assert.equal((await send(chat)).kind, 'stop')
  assert.deepEqual(bodies.map(body => [body.model, body.reasoning.effort]), [
    ['gpt-6.2-sol', 'low'], [config.model, config.reasoningEffort],
  ])
})

test(`DSH ${runtimeVersion} compacts a long GPT chat before the next message after switching from 1M to 400K`, async t => {
  let preference = {}
  const settings = plugin.createGptSettingsController({
    readPreference: () => preference, isWritable: () => true,
    writePreference: async patch => { preference = { ...preference, ...patch } },
  })
  const rpc = plugin.createPackyCodeRpc({ gptSettings: settings })
  const { ctx, llm } = await route(t, { getGptContextWindow: () => settings.read().gptContextWindow })
  const config = { provider: 'packycode', model: 'gpt-6.2-sol' }
  const user = text => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
  // Use the real pre-step listener, summarizer and pi-ai route. Only the
  // session log, token prices and gateway responses are local fixtures.
  const { createAssistantMessage } = hostRequire('@deepseek-ai/dsh-llm')
  const answer = createAssistantMessage({ source: config, content: [{ type: 'text', text: 'old reply' }] })
  // RC1 budgets the answered prefix against the smaller window before
  // dispatch. Keep 500K overall and leave the unanswered prompt outside it.
  const prices = rc040 ? [300_000, 20_000, 180_000] : [400_000, 20_000, 80_000]
  const events = [
    { seq: 0, type: 'user/message', data: user('old-history ' + 'a'.repeat(prices[0] * 3.5)) },
    { seq: 1, type: 'assistant/message', data: { message: answer } },
    { seq: 2, type: 'user/message', data: user('recent-history') },
    { seq: 3, type: 'turn/start', data: { turn: 2 } },
  ]
  const session = {
    id: 'long-chat', surface: { nodes: [0, 1, 2], replaceGeneration: 0 },
    get seq() { return events.length },
    requestHeader: () => ({ config }),
    eventAt: seq => events[seq], deriveEventMessage: event => event.data.message ?? event.data, toolHistory: () => [],
    append(type, data, { surfaceOp } = {}) {
      const event = { seq: events.length, type, data }
      events.push(event)
      if (surfaceOp?.op === 'replace') {
        const nodes = this.surface.nodes
        const start = nodes.indexOf(surfaceOp.startSeq)
        nodes.splice(start, nodes.indexOf(surfaceOp.endSeq) - start + 1, event.seq)
        this.surface.replaceGeneration++
      }
      return event
    },
  }
  ctx.provide('tokenMeter', {
    estimateMessage: message => message.id === events[0].data.id ? prices[0] : 100,
    measure() {
      const nodes = session.surface.nodes.map(seq => {
        const tokens = prices[seq] ?? 100
        return { seq, tokens, heuristicTokens: tokens }
      })
      const totalTokens = nodes.reduce((sum, node) => sum + node.tokens, 0)
      return { nodes, totalTokens, surfaceTokens: totalTokens }
    },
  })
  ctx.provide('sessionProjections', { register: () => ({ stateOf: () => config }) })
  ctx.provide('sessions', {})
  new BasicCompactionEngine(ctx)
  const bodies = []
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    bodies.push(await new Request(input, init).json())
    return responsesStream([messageItem(bodies.length === 1 ? 'short-checkpoint' : 'answer')])
  })
  const preStep = () => ctx.waterfall('agent/pre-step', {
    agent: { session }, signal: new AbortController().signal, modelSelection: config,
  }, () => Promise.resolve())
  await preStep()
  assert.equal(bodies.length, 0, '500K fits at the default window')
  assert.equal((await rpc('gpt/update', { gptContextWindow: '400k' })).ok, true)
  assert.equal(bodies.length, 0, 'changing the preference alone must not compact')
  await preStep()
  assert.equal(bodies.length, 1)
  assert.ok(JSON.stringify(bodies[0].input).includes('old-history'))
  assert.ok(bodies[0].max_output_tokens > 1000, 'the summary still has room above the new 400K budget')
  assert.equal(events.at(-1).type, 'compaction/end')
  const prepared = await llm.prepareCall(config)
  assert.equal(prepared.context.contextWindow, 400_000)
  const history = session.surface.nodes.map(seq => events[seq].data)
  assert.equal(history[0].source.kind, 'compact-checkpoint')
  for await (const chunk of prepared.stream({ ...prepared.config, sessionId: session.id, messages: [...history, user('next-message')] })) {
    if (chunk.type === 'finish') assert.equal(chunk.reason.kind, 'stop')
  }
  assert.equal(bodies.length, 2)
  const sent = JSON.stringify(bodies[1].input)
  assert.match(sent, /short-checkpoint.*recent-history.*next-message/u)
  assert.doesNotMatch(sent, /old-history/u)
  await preStep()
  assert.equal(bodies.length, 2, 'the shortened history does not trigger another compaction')
})

test(`DSH ${runtimeVersion} budgets 768 KiB per image for every catalog model`, async t => {
  const { adapter } = await route(t)
  const { attachment } = createVisionFixture('red').block
  for (const model of plugin.PACKYCODE_MODEL_IDS) {
    const target = adapter.imageRequestTarget('packycode', model, attachment)
    assert.equal(target.maxImageBytes, 768 * 1024, model)
    assert.equal(target.imageTargetBytes, target.maxImageBytes, model)
  }
})

test(`DSH ${runtimeVersion} lists the catalog and passes the resolved image budget to the attachment service`, async t => {
  const image = createVisionFixture('red')
  const targets = []
  const { adapter, llm } = await route(t, { attachments: {
    readImageRequest(ref, target) {
      targets.push(target)
      return image.attachments.readImageRequest(ref)
    },
  } })
  assert.deepEqual((await llm.listModels('packycode')).map(m => m.id), [...plugin.PACKYCODE_MODEL_IDS])
  const target = adapter.imageRequestTarget('packycode', 'deepseek-flash', image.block.attachment)
  const prepared = await llm.prepareCall({ provider: 'packycode', model: 'deepseek-flash', reasoningEffort: 'off' })
  t.mock.method(globalThis, 'fetch', async () => responsesStream())
  assert.equal((await send(prepared, [image.block])).kind, 'stop')
  assert.deepEqual(targets, [target])
})

test(`DSH ${runtimeVersion} preserves gateway distinctions and the original HTTP facts through a prepared call`, async t => {
  const { llm, failed } = await route(t)
  let response
  t.mock.method(globalThis, 'fetch', async () => response)
  for (const [status, message, code, expected] of [
    [403, '当前令牌额度已用完', 'QUOTA', ['quota']],
    [400, '无效的令牌', 'AUTH', ['invalid-key']],
    [403, '请使用标准 Codex 客户端', 'PI_AI_ERROR', []],
    [403, 'Your client is already connected and authorized. There is no need to send test messages to verify the connection.', 'GATEWAY_TEST_MESSAGE', []],
    [429, 'slow down', 'RATE_LIMIT', []],
    [503, 'unavailable', 'SERVER', []],
  ]) {
    response = Response.json({ error: { message } }, { status, headers: { 'x-request-id': 'host-request', 'retry-after': '2' } })
    const prepared = await llm.prepareCall({ provider: 'packycode', model: 'gpt-6.2-sol' })
    const { failure } = await send(prepared)
    assert.equal(failure.code, code, message)
    assert.equal(failure.status, status)
    assert.equal(failure.requestId, 'host-request')
    assert.equal(failure.providerRetryAfterMs, 2000)
    assert.deepEqual(failed.splice(0), expected)
  }
})

test(`DSH ${runtimeVersion} preserves Claude policy refusals and request IDs for SSE and HTTP responses`, async t => {
  const { llm, failed } = await route(t)
  const id = '01M4Q6FJ05BX8Z4SWZ01RXSNSS'
  const model = 'claude-opus-5-6'
  const streamed = anthropicStream(model, { type: 'text', text: 'partial' }, POLICY_REFUSAL)
  streamed.headers.set('request-id', id)
  const error = { type: 'invalid_request_error', message: POLICY_REFUSAL }
  const errorStream = new Response(`event: error\ndata: ${JSON.stringify({ type: 'error', error })}\n\n`,
    { headers: { 'content-type': 'text/event-stream', 'request-id': id } })
  const responses = [streamed, errorStream, Response.json({ error },
    { status: 403, headers: { 'x-request-id': id } })]
  t.mock.method(globalThis, 'fetch', async () => responses.shift())
  for (const status of [undefined, undefined, 403]) {
    const prepared = await llm.prepareCall({ provider: 'packycode', model })
    const { failure } = await send(prepared)
    assert.equal(failure.code, 'UPSTREAM_CONTENT_POLICY')
    assert.equal(failure.requestId, id)
    assert.equal(failure.status, status)
    assert.ok(!prepared.retryPolicy.retryableCodes.includes(failure.code))
  }
  assert.deepEqual(failed, [])
})

test(`DSH ${runtimeVersion} does not retry a missing CLI as an HTTP 400`, async t => {
  const { llm, failed } = await route(t, { claudeCli: {
    choose: () => true,
    fetch: async () => Response.json({ error: { message: 'dsh_cli_unavailable' } }, { status: 400 }),
  } })
  const prepared = await llm.prepareCall({ provider: 'packycode', model: 'claude-haiku-5-5' })
  const { failure } = await send(prepared)
  assert.equal(failure.code, 'PI_AI_ERROR')
  assert.ok(!prepared.retryPolicy.retryableCodes.includes(failure.code))
  assert.deepEqual(failed, [])
})

test(`DSH ${runtimeVersion} excludes local Claude startup failures from its retry policy`, async t => {
  const { llm, failed } = await route(t, { claudeCli: {
    choose: () => true,
    fetch: async () => Response.json({ error: {
      type: 'invalid_request_error', message: 'dsh_cli_startup_failed resume-tools silent 90 none EACCES running',
    } }, { status: 400 }),
  } })
  const prepared = await llm.prepareCall({ provider: 'packycode', model: 'claude-sonnet-5-6' })
  const { failure } = await send(prepared)
  assert.equal(failure.code, 'PI_AI_ERROR')
  assert.ok(!prepared.retryPolicy.retryableCodes.includes(failure.code))
  assert.match(failure.message, /恢复工具结果.*90 秒.*stderr=EACCES/u)
  assert.deepEqual(failed, [])
})

test(`DSH ${runtimeVersion} cannot expose a reflected credential in the gateway request ID`, async t => {
  const { llm } = await route(t)
  const prepared = await llm.prepareCall({ provider: 'packycode', model: 'gpt-6.2-sol' })
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { message: 'busy' } }, {
    status: 503, headers: { 'x-request-id': 'trace-fixture-credential' },
  }))
  const { failure } = await send(prepared)
  assert.equal(failure.code, 'SERVER')
  assert.equal(failure.requestId, 'trace-[redacted]')
})

test(`DSH ${runtimeVersion} mounts and removes the model route and image tool on the native registry`, async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const credentials = fakeCredentials()
  await new plugin.PackyCodeKeyRing(credentials).add('fixture-credential', runtimeVersion)
  ctx.provide('credentials', credentials)
  ctx.provide('agents', { currentInitiator: () => undefined })
  ctx.provide('systemPrompt', { tools() {}, section() {}, getSectionOrder: () => 1 })
  ctx.provide('attachments', { readImage() {}, saveImage() {} })
  const llm = new LlmRuntime(ctx)
  const tools = new ToolRuntime(ctx, {})
  tools.setRoot(new NativeToolRegistry())
  const fiber = await ctx.plugin(plugin)
  await Promise.all([...ctx.registry.values()].flatMap(runtime => [...runtime.fibers].map(child => child.await())))
  assert.equal((await llm.listModels('packycode')).length, plugin.PACKYCODE_MODEL_IDS.length)
  assert.equal(tools.get(plugin.IMAGE_TOOL_NAME)?.name, plugin.IMAGE_TOOL_NAME)
  await fiber.dispose()
  assert.equal(tools.get(plugin.IMAGE_TOOL_NAME), undefined)
  assert.deepEqual(llm.listProviders(), [])
})

test(`DSH ${runtimeVersion} registers settings and composer controls with the React 19 client modules`, async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const document = { head: { append() {} }, createElement: () => ({ dataset: {}, remove() {} }) }
  const modules = new Map()
  const load = ({ id, factory }) => modules.set(id + '/client', factory(name => modules.get(name) ?? hostRequire(name)))
  const window = { __ModuleLoader__: { load } }
  // The slot core lives in the client module. Its package root is a host stub.
  for (const file of [
    hostRequire.resolve('@deepseek-ai/dsh-client-ui-slots/client'),
    hostRequire.resolve('@deepseek-ai/dsh-client-ui-renderer/client'),
    new URL('../lib/client.js', import.meta.url),
  ]) vm.runInNewContext(readFileSync(file, 'utf8'), { window, document, queueMicrotask })
  const { SlotRegistry } = modules.get('@deepseek-ai/dsh-client-ui-renderer/client')
  const slots = new SlotRegistry(ctx)
  ctx.provide('locale', { bind: () => key => key, register() {} })
  ctx.provide('connection', { rpc: { call: () => assert.fail('unexpected RPC') } })
  ctx.provide('modelDirectories', {})
  slots.register({ name: 'root', children: {
    'settings.section': { kind: 'list', scope: 'root' },
    'conversation.input.right': { kind: 'list', scope: 'session' },
    'conversation.input.model.options': { kind: 'list', scope: 'session' },
    'conversation.input.model.pane': { kind: 'keyed', scope: 'session' },
  } }, () => null)
  const fiber = await ctx.plugin({ ...modules.get('dsh-packycode-api/client'), name: 'packycode-client' })
  await Promise.all([...ctx.registry.values()].flatMap(runtime => [...runtime.fibers].map(child => child.await())))
  assert.equal(slots.entries('settings.section')[0]?.options.id, 'packycode-api')
  assert.equal(slots.entries('conversation.input.right')[0]?.options.id, 'packycode-api-balance')
  assert.equal(slots.entries('conversation.input.model.options')[0]?.options.id, 'packycode-gpt-fast')
  assert.equal(slots.entries('conversation.input.model.pane')[0]?.options.key, 'packycode-gpt-context')
  await fiber.dispose()
  assert.equal(slots.entries('settings.section').length, 0)
})

// Keep the real pi-ai idle watchdog and advance only its clock. The native
// producer stays independent of the DSH step that is consuming its output.
async function idleCodex(t, { maxRetries = 20, success = true } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const { BlockAssembler, createToolResultMessage } = hostRequire('@deepseek-ai/dsh-llm')
  const config = { provider: 'packycode', model: 'gpt-6.3-astra', reasoningEffort: 'high' }
  const sessionId = 'codex-idle'
  const state = { starts: 0, writes: 0, closes: 0, steers: 0, sandbox: 'workspace-write' }
  let tool, native
  const finished = Promise.withResolvers()
  const controller = new AbortController()
  const agent = { session: { id: sessionId }, ctx: { tools: { register(def) { tool = def; return () => {} } } } }
  const services = {
    approval: { request: () => 'rejected' },
    sandboxPolicy: { resolve: () => ({ mode: state.sandbox }) },
  }
  const bridge = plugin.createCodexBridge({ serviceFor: (_, name) => services[name] })
  bridge.attach(agent)
  const action = { type: 'commandExecution', id: 'write', command: 'append once', status: 'completed', exitCode: success ? 0 : 1 }
  const codex = plugin.createCodexTransport({
    binary: () => 'fixture', revision: () => state.revision, access: request => bridge.access(agent, request),
    open: async () => ({
      close() { state.closes++; finished.resolve() },
      async steer() { state.steers++; return true },
      async prompt(blocks, turn) {
        state.starts++
        native = turn
        state.writes++
        turn.notify('item/completed', { item: action })
        await finished.promise
      },
    }),
  })
  t.after(async () => { bridge.close(); await codex.close() })
  const { llm } = await route(t, { codex, resolveWorkingDirectory: () => process.cwd(), getRouteSettings: () => ({ maxRetries }) })
  const messages = [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'test request' }] })]
  const step = async () => {
    const prepared = await llm.prepareCall(config)
    const builder = new BlockAssembler()
    for await (const chunk of prepared.stream({ ...prepared.config, sessionId, messages, tools: [tool], signal: controller.signal })) {
      builder.push(chunk)
    }
    return builder
  }
  const first = await step()
  assert.equal(first.finish.kind, 'tool-calls')
  const call = first.blocks().find(b => b.type === 'tool-call')
  const args = JSON.parse(call.arguments)
  const shown = await tool.execute(args, { agent, callId: call.id })
  messages.push(first.message({ kind: 'model', ...config }), createToolResultMessage({
    callId: call.id, content: tool.output.render(args, shown), isError: false,
  }))
  const reply = text => native.notify('item/agentMessage/delta', { itemId: 'answer', delta: text })
  const advance = async ms => { await tick(); t.mock.timers.tick(ms); await tick() }
  return {
    state, codex, sessionId, step, controller, messages, advance, notify: native.notify, reply, onRetry: native.onRetry,
    mayContinue: native.mayContinue,
    events: () => codex.events(sessionId),
    finish(text) { native.notify('item/completed', { item: action }); reply(text); finished.resolve() },
  }
}

for (const timing of ['during backoff', 'after retry']) test(`DSH ${runtimeVersion} reattaches after 600s of Codex silence: ${timing}`, async t => {
  const fx = await idleCodex(t)
  const waiting = fx.step()
  await tick()
  if (timing === 'after retry') {
    fx.notify('item/completed', { item: { type: 'agentMessage', phase: 'commentary', id: 'note', text: 'Checking' } })
    fx.reply('Saved ')
  }
  await fx.advance(600_000)
  assert.equal((await waiting).finish.failure.code, 'TIMEOUT')
  assert.equal(fx.codex.hasPendingTurn(fx.sessionId), true)
  assert.equal(fx.mayContinue('continuation'), false)
  assert.equal(fx.events()[0].activity, timing === 'after retry' ? 'reply' : 'receipt')
  assert.equal(fx.events()[0].nativeIdleMs, 600_000)
  if (timing === 'during backoff') fx.finish('Saved once')
  await fx.advance(500)
  const retry = fx.step()
  await tick()
  assert.equal(fx.mayContinue('continuation'), false)
  if (timing === 'after retry') fx.finish('once')
  const result = await retry
  assert.equal(result.finish.kind, 'stop', result.finish.failure?.message)
  assert.equal(result.blocks().filter(b => b.type === 'text').map(b => b.text).join(''), 'Saved once')
  assert.equal(result.blocks().some(b => b.type === 'tool-call'), false)
  assert.equal((await fx.step()).finish.kind, 'error')
  assert.deepEqual(fx.events().map(e => [e.kind, e.timeoutMs, e.outcome]), [['idle-timeout', 600_000, 'recovered']])
  assert.equal(fx.state.starts, 1)
  assert.equal(fx.state.writes, 1)
  assert.equal(fx.state.steers, 0)
})

test(`DSH ${runtimeVersion} only real native progress extends the idle interval, without disclosing private data`, async t => {
  const fx = await idleCodex(t)
  const waiting = fx.step()
  await fx.advance(100_000)
  fx.notify('item/started', { item: { id: 'private', type: 'reasoning' } })
  await fx.advance(450_000)
  fx.notify('item/reasoning/textDelta', { itemId: 'private', delta: 'private reasoning fragment' })
  await fx.advance(400_000)
  fx.notify('item/completed', { item: { id: 'private', type: 'reasoning' } })
  await fx.advance(350_000)
  fx.finish('finished')
  const result = await waiting
  assert.equal(result.finish.kind, 'stop', result.finish.failure?.message)
  assert.doesNotMatch(JSON.stringify([result.blocks(), fx.events()]), /private reasoning fragment/)
  assert.equal(fx.state.starts, 1)
})

test('unchanged token counters and unrelated notifications cannot disguise a stalled Codex turn', async t => {
  const fx = await idleCodex(t)
  const waiting = fx.step()
  const tokenUsage = { total: { inputTokens: 40, outputTokens: 2, totalTokens: 42 } }
  await fx.advance(500_000)
  fx.notify('thread/tokenUsage/updated', { tokenUsage })
  await fx.advance(500_000)
  fx.notify('thread/tokenUsage/updated', { tokenUsage })
  fx.notify('thread/status/changed', { status: { type: 'active' } })
  await fx.advance(100_001)
  assert.equal((await waiting).finish.failure.code, 'TIMEOUT')
  assert.equal(fx.events()[0].activity, 'usage')
  assert.equal(fx.events()[0].nativeIdleMs, 600_001)
  fx.controller.abort()
})

test('a user cancellation during the second wait closes the original Codex process', async t => {
  const fx = await idleCodex(t)
  const first = fx.step()
  await fx.advance(600_000)
  assert.equal((await first).finish.failure.code, 'TIMEOUT')
  const retry = fx.step()
  await tick()
  fx.controller.abort()
  assert.equal((await retry).finish.kind, 'aborted')
  assert.equal(fx.events()[0].outcome, 'cancelled')
  assert.equal(fx.codex.stats().live, 0)
  assert.equal(fx.state.starts, 1)
})

test('Codex redacts a split credential even when the reader changes mid-answer', async t => {
  const fx = await idleCodex(t)
  const first = fx.step()
  await tick()
  fx.reply('Result: fixture-')
  await fx.advance(600_000)
  assert.equal((await first).finish.failure.code, 'TIMEOUT')
  const retry = fx.step()
  await tick()
  fx.finish('credential done')
  const answer = await retry
  assert.equal(answer.blocks().find(b => b.type === 'text').text, 'Result: [redacted] done')
  assert.doesNotMatch(JSON.stringify(fx.events()), /fixture-|credential|test request|append once|codex-idle/)
})

test('real tool output and native retries count as activity without streaming command data', async t => {
  const fx = await idleCodex(t)
  const step = fx.step()
  await fx.advance(550_000)
  fx.onRetry()
  await fx.advance(500_000)
  const item = { type: 'commandExecution', id: 'next', command: 'read' }
  fx.notify('item/started', { item })
  await fx.advance(500_000)
  for (let n = 0; n < 100; n++) fx.notify('item/commandExecution/outputDelta', { itemId: item.id, delta: 'private command data' })
  await fx.advance(500_000)
  fx.notify('item/completed', { item: { ...item, status: 'completed', exitCode: 0 } })
  const next = await step
  assert.equal(next.finish.kind, 'tool-calls')
  const blocks = JSON.stringify(next.blocks())
  assert.doesNotMatch(blocks, /private command data/)
  assert.equal(blocks.match(/正在处理/g)?.length, 1)
  assert.equal(fx.state.starts, 1)
})

for (const unsafe of ['disabled', 'unsuccessful tool', 'pending tool', 'second timeout']) {
  test('a Codex idle timeout stops without replay on ' + unsafe, async t => {
    const fx = await idleCodex(t, { maxRetries: unsafe === 'disabled' ? 0 : 20, success: unsafe !== 'unsuccessful tool' })
    let waiting = fx.step()
    await tick()
    if (unsafe === 'pending tool') fx.notify('item/started', { item: { type: 'commandExecution', command: 'unsettled', id: 'pending' } })
    await fx.advance(600_000)
    if (unsafe === 'second timeout') {
      assert.equal((await waiting).finish.failure.code, 'TIMEOUT')
      waiting = fx.step()
      await fx.advance(600_000)
    }
    const failure = (await waiting).finish.failure
    assert.equal(failure.code, 'CODEX_IDLE_TIMEOUT')
    assert.match(failure.message, /600000ms.*超时/)
    assert.equal(fx.codex.stats().live, 0)
    assert.equal((await fx.step()).finish.kind, 'error')
    assert.equal(fx.state.starts, 1)
    assert.equal(fx.state.writes, 1)
    assert.equal(fx.state.steers, 0)
    assert.equal(fx.events().at(-1).outcome, 'failed')
  })
}

for (const change of ['receipt', 'ticket', 'user', 'checkpoint', 'permissions', 'binary', 'turn end', 'cancel', 'abandoned']) {
  test('a timed-out Codex reader cannot resume after a change to ' + change, async t => {
    const fx = await idleCodex(t)
    const first = fx.step()
    await fx.advance(600_000)
    assert.equal((await first).finish.failure.code, 'TIMEOUT')
    const messages = fx.messages
    if (change === 'receipt') messages[2] = { ...messages[2], id: 'different' }
    if (change === 'ticket') messages[2] = { ...messages[2], toolCallId: 'codex_item_other' }
    if (change === 'user') messages[0] = { ...messages[0], id: 'different' }
    if (change === 'checkpoint') messages.unshift(createUserMessage({ source: { kind: 'compact-checkpoint', compactionId: 'new' }, content: [{ type: 'text', text: 'Earlier' }] }))
    if (change === 'permissions') fx.state.sandbox = 'read-only'
    if (change === 'binary') fx.state.revision = 2
    if (change === 'turn end') await fx.codex.endTurn(fx.sessionId)
    if (change === 'cancel') fx.controller.abort()
    if (change === 'abandoned') await fx.advance(30_001)
    if (['cancel', 'abandoned', 'turn end'].includes(change)) assert.equal(fx.codex.stats().live, 0)
    else assert.equal((await fx.step()).finish.kind, 'error')
    assert.equal(fx.codex.stats().live, 0)
    assert.equal(fx.state.starts, 1)
    assert.equal(fx.state.steers, 0)
    assert.equal(fx.state.writes, 1)
  })
}

async function codexCompaction(t, prompt, open, reasoningEffort = 'high') {
  const { BlockAssembler, createAssistantMessage, createToolResultMessage } = hostRequire('@deepseek-ai/dsh-llm')
  const config = { provider: 'packycode', model: 'gpt-6.3-astra', reasoningEffort }
  const cwd = await mkdtemp(join(tmpdir(), 'codex-compact-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const events = []
  const session = {
    id: 'tool-compaction', surface: { nodes: [], replaceGeneration: 0 },
    get seq() { return events.length },
    requestContext: () => ({ ...config, contextWindow: 272_000 }), requestHeader: () => ({ config }), eventAt: seq => events[seq],
    deriveEventMessage: event => event.data.message ?? event.data, toolHistory: () => [],
    append(type, data, { surfaceOp, sourceEventSeqs } = {}) {
      const event = { seq: events.length, type, data, surfaceOp, sourceEventSeqs }
      events.push(event)
      const nodes = this.surface.nodes
      if (surfaceOp === 'append') nodes.push(event.seq)
      if (surfaceOp?.op === 'replace') {
        const start = nodes.indexOf(surfaceOp.startSeq)
        nodes.splice(start, nodes.indexOf(surfaceOp.endSeq) - start + 1, event.seq)
        this.surface.replaceGeneration++
      }
      return event
    },
  }
  let tool
  const agent = { session, ctx: { tools: { register(def) { tool = def; return () => {} } } } }
  const bridge = plugin.createCodexBridge({ serviceFor: (_, name) => name === 'approval' ? { request: () => 'rejected' } : undefined })
  bridge.attach(agent)
  const codex = plugin.createCodexTransport({
    open,
    access: request => bridge.access(agent, request),
    binary: () => fileURLToPath(new URL('./fixtures/fake-codex.mjs', import.meta.url)),
  })
  t.after(async () => { bridge.close(); await codex.close() })
  const { ctx, llm } = await route(t, { codex, resolveWorkingDirectory: () => cwd, getGptContextWindow: () => '272k' })
  const append = msg => session.append(msg.role === 'user' ? 'user/message' : msg.role === 'tool' ? 'tool/result' : 'assistant/message',
    msg.role === 'user' ? msg : { message: msg }, { surfaceOp: 'append' })
  const input = (text, kind = 'user') => append(createUserMessage({ source: { kind }, content: [{ type: 'text', text }] }))
  session.append('turn/start', { turn: 1 })
  for (let n = 0; n < 81; n++) {
    input('older prompt ' + n)
    append(createAssistantMessage({ source: config, content: [{ type: 'text', text: 'answer ' + n }] }))
  }
  input('initial runtime', 'runtime-context')
  input(prompt)
  const current = () => session.surface.nodes.map(seq => session.deriveEventMessage(events[seq]))
  const step = async () => {
    const prepared = await llm.prepareCall(config)
    const builder = new BlockAssembler()
    for await (const chunk of prepared.stream({ ...prepared.config, sessionId: session.id, messages: current(),
      tools: [tool], signal: AbortSignal.timeout(8000) })) builder.push(chunk)
    if (builder.finish.kind === 'error') return builder.finish.failure
    append(builder.message({ kind: 'model', provider: config.provider, model: config.model }))
    const call = builder.blocks().find(b => b.type === 'tool-call')
    if (!call) return builder.blocks().find(b => b.type === 'text')?.text
    const args = JSON.parse(call.arguments)
    const result = await tool.execute(args, { agent, callId: call.id })
    append(createToolResultMessage({ callId: call.id, content: tool.output.render(args, result), isError: false }))
    return args.detail
  }
  // Price the first 166 rows at 114,432 tokens without allocating a large fixture.
  ctx.provide('tokenMeter', {
    estimateMessage: () => 100,
    measure() {
      const nodes = session.surface.nodes.map(seq => {
        const tokens = seq === 1 ? 582 : seq <= 166 ? 690 : 100
        return { seq, tokens, heuristicTokens: tokens }
      })
      const totalTokens = nodes.reduce((sum, node) => sum + node.tokens, 0)
      return { nodes, totalTokens, surfaceTokens: totalTokens }
    },
  })
  ctx.provide('sessionProjections', { register: () => ({ stateOf: () => config }) })
  ctx.provide('sessions', {})
  new BasicCompactionEngine(ctx, { retainTokens: 1, thresholdRatio: 0.4 })
  return { ctx, agent, codex, config, events, step, current, input }
}

for (const prompt of ['post-tool-stream', 'post-tool-auth', 'post-tool-timeout', 'post-tool-retries', 'post-tool-context']) {
  test(`DSH ${runtimeVersion} never schedules another request for ${prompt}`, async t => {
    const { ctx, codex, config, events, step } = await codexCompaction(t, prompt)
    const prepared = await ctx.llm.prepareCall(config)
    assert.equal(await step(), 'echo 1')
    const failure = await step()
    assert.equal(failure.code, 'PI_AI_ERROR')
    assert.ok(!prepared.retryPolicy.retryableCodes.includes(failure.code))
    assert.match(failure.message, /已停止自动重试/)
    assert.match(failure.message.slice(0, 160), /Request ID 01M4Q6FJ05BX8Z4SWZ01RXSNSS/)
    assert.doesNotMatch(failure.message, /fixture-credential|private-command|unrelated-secret|report\.md/)
    assert.equal((await step()).code, 'PI_AI_ERROR')
    assert.equal(events.filter(event => event.type === 'tool/result').length, 1)
    assert.deepEqual(codex.stats(), { live: 1, opened: 1, continued: 0 })
  })
}

test(`DSH ${runtimeVersion} compaction during a Codex image receipt keeps the active tool chain`, async t => {
  const { ctx, agent, codex, config, events, step, current, input } = await codexCompaction(t, 'image-series')
  assert.equal(await step(), 'echo 1')
  assert.equal(await step(), 'sample.png')
  await ctx.waterfall('agent/pre-step', { agent, signal: new AbortController().signal, modelSelection: config }, () => Promise.resolve())
  const summary = events.find(e => e.type === 'compaction/summary')
  assert.equal(summary?.data.shadowedSeqs.length, 166)
  assert.equal(summary.data.shadowedTokenCount, 114432)
  assert.equal(current()[0].source.kind, 'compact-checkpoint')
  assert.deepEqual(current().map(m => m.role), ['user', 'assistant', 'tool'])
  input('after compaction', 'runtime-context')
  assert.equal(await step(), 'echo 3')
  assert.equal(await step(), 'series complete')
  assert.equal(codex.stats().opened, 2, 'only the original CLI and the isolated summarizer')
})

test(`DSH ${runtimeVersion} retries Astra step 26 after overflow without replaying any of the 25 operations`, async t => {
  let prompts = 0, summaries = 0, writes = 0
  const { ctx, agent, events, step, current } = await codexCompaction(t, 'Generate report', async ({ tools }) => ({
    close() {},
    async prompt(blocks, turn) {
      if (!tools) {
        summaries++
        turn.notify('item/completed', { item: { type: 'agentMessage', id: 'summary', text: 'Inspected the project.' } })
        return
      }
      prompts++
      for (let n = 1; n <= 25; n++) {
        writes++
        turn.notify('item/completed', { item: {
          type: 'commandExecution', id: 'cmd-' + n, command: 'append ' + n, status: 'completed', exitCode: 0,
        } })
      }
      const last = { inputTokens: 1_050_001, cachedInputTokens: 1_000_000, outputTokens: 1 }
      turn.notify('thread/tokenUsage/updated', { tokenUsage: { last, total: last } })
      // A successful turn can end with no text after the last command.
    },
  }), 'xhigh')
  for (let n = 1; n <= 25; n++) assert.equal(await step(), 'append ' + n)
  const receipt = current().at(-1)
  const failure = await step()
  assert.equal(failure.code, 'CONTEXT_WINDOW_EXCEEDED')
  const signal = new AbortController().signal
  const retry = rc040
    ? await ctx.waterfall('agent/request-finish', { agent, reason: { kind: 'error', failure }, signal }, () => Promise.resolve())
    : await ctx.waterfall('agent/request-error', { agent, failure, signal }, () => Promise.resolve())
  assert.equal(retry?.kind, 'retry')
  assert.equal(current()[0].source.kind, 'compact-checkpoint')
  if (rc040) {
    assert.deepEqual(current().map(m => m.role), ['user'])
    const checkpoint = events[agent.session.surface.nodes[0]]
    assert.equal(events[checkpoint.surfaceOp.endSeq].data.message.id, receipt.id)
  } else {
    assert.deepEqual(current().map(m => m.role), ['user', 'assistant', 'tool'])
    assert.equal(current().at(-1).id, receipt.id)
  }
  assert.match(await step(), /未返回额外文字/)
  assert.equal(events.filter(event => event.type === 'tool/result').length, 25)
  assert.deepEqual({ prompts, summaries, writes }, { prompts: 1, summaries: 1, writes: 25 })
})

for (const calls of [19, 34]) test(`DSH ${runtimeVersion} Astra delivers the answer at step ${calls + 1} after cumulative inputs cross 1M`, async t => {
  const { BlockAssembler, createToolResultMessage } = hostRequire('@deepseek-ai/dsh-llm')
  const config = { provider: 'packycode', model: 'gpt-6.3-astra', reasoningEffort: 'high' }
  const sessionId = 'long-tool-series'
  let tool, starts = 0, writes = 0
  const agent = { session: { id: sessionId }, ctx: { tools: { register(def) { tool = def; return () => {} } } } }
  const bridge = plugin.createCodexBridge({ serviceFor: (_, name) => name === 'approval' ? { request: () => 'rejected' } : undefined })
  bridge.attach(agent)
  const codex = plugin.createCodexTransport({
    access: request => bridge.access(agent, request),
    binary: () => 'fixture',
    open: async () => ({
      close() {},
      async prompt(blocks, turn) {
        starts++
        const sample = n => ({
          inputTokens: n * 60_000, cachedInputTokens: n * 50_000,
          outputTokens: n * 300, reasoningOutputTokens: n * 200, totalTokens: n * 60_300,
        })
        // Buffer the entire native turn before the host consumes its receipts.
        for (let n = 1; n <= calls + 1; n++) {
          turn.notify('thread/tokenUsage/updated', { tokenUsage: { total: sample(n), last: sample(1) } })
          if (n > calls) break
          if (n === calls) writes++
          const item = n === calls
            ? { type: 'fileChange', id: 'file', status: 'completed', changes: [{ path: 'report.md', kind: { type: 'add' }, diff: 'ok' }] }
            : { type: 'commandExecution', id: 'read-' + n, command: 'read sample', exitCode: 0, status: 'completed' }
          turn.notify('item/completed', { item })
        }
        turn.notify('item/completed', { item: { type: 'agentMessage', id: 'final', text: '[Report](report.md)' } })
      },
    }),
  })
  t.after(async () => { bridge.close(); await codex.close() })
  const { llm } = await route(t, { codex, resolveWorkingDirectory: () => process.cwd() })
  const messages = [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Generate report' }] })]
  let total = 0
  for (let n = 1; n <= calls + 1; n++) {
    const prepared = await llm.prepareCall(config)
    const builder = new BlockAssembler()
    for await (const chunk of prepared.stream({ ...prepared.config, sessionId, messages, tools: [tool] })) builder.push(chunk)
    assert.equal(builder.finish.kind, n <= calls ? 'tool-calls' : 'stop', builder.finish.failure?.message)
    assert.deepEqual(builder.usage, { inputTokens: 10_000, cacheReadTokens: 50_000, outputTokens: 300, totalTokens: 60_300 })
    total += builder.usage.totalTokens
    if (n > calls) {
      assert.equal(builder.blocks().find(b => b.type === 'text').text, '[Report](report.md)')
      assert.ok(total > prepared.context.contextWindow)
      break
    }
    messages.push(builder.message({ kind: 'model', ...config }))
    const call = builder.blocks().find(b => b.type === 'tool-call')
    const args = JSON.parse(call.arguments)
    const shown = await tool.execute(args, { agent, callId: call.id })
    messages.push(createToolResultMessage({ callId: call.id, content: tool.output.render(args, shown), isError: false }))
  }
  assert.equal(total, (calls + 1) * 60_300)
  assert.equal(writes, 1)
  assert.equal(starts, 1)
})
