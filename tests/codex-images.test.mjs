import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { BlockAssembler, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'

import { createVisionFixture } from '../scripts/vision-fixture.mjs'
import { createCodexBridge } from '../src/codex-agent.js'
import { codexProgress } from '../src/codex-recovery.js'
import { createCodexTransport } from '../src/codex-transport.js'
import { imageConversationNode } from '../src/image-conversation.js'
import { createPackyCodeImageClient, createPackyCodeImageTool, IMAGE_TOOL_NAME } from '../src/images.js'
import { PackyCodeKeyRing } from '../src/key-ring.js'
import { createRouteAdapter } from '../src/route.js'
import { fakeCredentials } from './helpers.mjs'

const user = (text, ...images) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }, ...images] })
const chatKey = randomUUID()
const imageKey = randomUUID()

// Exercise the actual app-server framing as well as the DSH adapter and tool
// runtime. The peer waits for the result on the original RPC, across DSH steps.
function peer(state) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), exitCode: null, signalCode: null,
    kill() { this.stdout.end(); queueMicrotask(() => this.emit('close')) },
  })
  const threadId = randomUUID()
  const send = frame => child.stdout.writable && child.stdout.write(JSON.stringify(frame) + '\n')
  const pending = new Map()
  child.stdin.on('data', line => {
    const { method, id, result, params } = JSON.parse(line)
    if (method === 'initialize') send({ id, result: {} })
    else if (method === 'thread/start') {
      state.threads.push(params)
      send({ id, result: { ...params, thread: { id: threadId, ephemeral: true }, sandbox: { type: 'readOnly' } } })
    } else if (method === 'turn/start') {
      state.inputs.push(params.input)
      const turnId = randomUUID()
      send({ id, result: { turn: { id: turnId } } })
      const event = (method, fields) => send({ method, params: { threadId, turnId, ...fields } })
      event('item/completed', { item: { type: 'userMessage', clientId: params.clientUserMessageId } })
      const call = (args, extra) => {
        const id = randomUUID()
        const wait = Promise.withResolvers()
        const item = { type: 'dynamicToolCall', id, tool: IMAGE_TOOL_NAME, arguments: args, namespace: null }
        event('item/started', { item: { ...item, status: 'inProgress' } })
        pending.set(id, wait.resolve)
        send({ method: 'item/tool/call', id, params: { threadId, turnId, tool: item.tool, callId: id, namespace: null, arguments: args, ...extra } })
        return wait.promise.then(response => {
          event('item/completed', { item: { ...item, status: response?.success ? 'completed' : 'failed', ...response, ...state.completion } })
          return response
        })
      }
      void state.run(call, params.input, event).then(() => {
        event('item/completed', { item: { type: 'agentMessage', id: 'reply', text: 'finished' } })
        event('turn/completed', { turn: { id: turnId, status: 'completed' } })
      })
    } else if (!method) {
      state.replies.push(result)
      pending.get(id)(result)
      pending.delete(id)
    }
  })
  return child
}

async function setup(t, model = 'gpt-6.2-sol') {
  const cwd = await mkdtemp(join(tmpdir(), 'packy-codex-image-'))
  const state = { threads: [], inputs: [], replies: [], requests: [], groups: ['codex'], run: async () => {} }
  const incoming = createVisionFixture('red'), generated = createVisionFixture('blue')
  const fixture = ref => [incoming, generated].find(f => f.block.attachment.attachmentId === ref.attachmentId)
  const attachments = {
    imageLimits: { maxMessageImageBytes: 1024 * 1024 },
    readImageRequest: ref => fixture(ref).attachments.readImageRequest(ref),
    readImage: async ref => ({ data: fixture(ref).data, ref }),
    saveImage: async () => generated.block.attachment,
  }
  const ctx = new Context()
  const id = randomUUID()
  const agent = { id, session: { id, header: { cwd }, append: () => ({ seq: 1 }) }, ctx }
  ctx.provide('systemPrompt', { tools() {} })
  ctx.provide('agents', { currentInitiator: () => agent })
  const runtime = new ToolRuntime(ctx, { mode: 'native' })
  const services = { approval: { request: async () => 'rejected' }, planMode: { get: () => ({ active: !!state.plan }) } }
  const bridge = createCodexBridge({ serviceFor: (_, name) => services[name] })
  agent.ctx = { tools: runtime }
  bridge.attach(agent)
  const messages = []
  runtime.register(createPackyCodeImageTool({
    attachments, getSessionMessages: session => session === id ? messages : [], imageDirectory: cwd,
    getPreference: () => ({ imageEnabled: true, imageModel: 'gpt-image-2.6-sunburst', imageQuality: 'high' }),
    client: createPackyCodeImageClient({
      resolveKey: () => ({ key: imageKey }), getHost: () => 'https://image.invalid',
      fetchImpl: async (url, init) => {
        state.requests.push({ url, ...init })
        return Response.json({ data: [{ b64_json: generated.data.toString('base64') }] })
      },
    }),
  }))
  const ring = new PackyCodeKeyRing(fakeCredentials())
  await ring.add(chatKey)
  const codex = createCodexTransport({
    binary: () => fileURLToPath(new URL('./fixtures/fake-codex.mjs', import.meta.url)),
    launch: () => peer(state), access: request => bridge.access(agent, request),
  })
  t.after(async () => { bridge.close(); await codex.close(); await ctx.fiber.dispose(); await rm(cwd, { recursive: true, force: true }) })
  const adapter = createRouteAdapter({
    ring, codex, resolveWorkingDirectory: () => cwd, getGptContextWindow: () => '272k', resolveAttachments: () => attachments,
    getRouteSettings: () => ({ maxRetries: state.maxRetries }),
    keys: { active: () => ring.activeKey(), idOf: () => 'key', groupsOf: () => state.groups, forRequest: (_, key) => key },
  })
  const prepared = await adapter.prepareCall('packycode', model)
  const tools = runtime.schemas(agent)
  const signal = AbortSignal.timeout(5000)
  async function step(extra) {
    const builder = new BlockAssembler()
    for await (const chunk of prepared.stream({ provider: 'packycode', model, sessionId: id, messages, tools, signal, ...extra })) builder.push(chunk)
    if (builder.finish.kind !== 'error') messages.push(builder.message({ kind: 'model', provider: 'packycode', model }))
    return { finish: builder.finish, call: builder.blocks().find(part => part.type === 'tool-call') }
  }
  async function execute(call) {
    assert.equal(call.name, IMAGE_TOOL_NAME)
    const result = await runtime.execute({ name: call.name, callId: call.id, arguments: JSON.parse(call.arguments), agent, signal })
    const message = createToolResultMessage({ callId: call.id, content: result.content, isError: result.isError })
    messages.push(message)
    assert.equal(imageConversationNode.match({ type: 'tool/result', data: { message, meta: result.meta } })?.id, call.id)
    return message
  }
  return { state, messages, tools, step, execute, incoming, generated, id, codex }
}

test('Sol generates through the DSH image key and continues the same RPC with only the prepared preview', async t => {
  const { state, messages, step, execute, generated, id, codex } = await setup(t)
  state.run = call => call({ prompt: 'blue', model: 'settings', quality: 'settings' })
  messages.push(user('create an image'))
  const { call } = await step()
  const [spec] = state.threads
  assert.deepEqual(spec.dynamicTools.map(t => t.name), [IMAGE_TOOL_NAME])
  assert.equal(spec.dynamicTools[0].type, 'function')
  assert.equal(spec.dynamicTools[0].inputSchema.properties.referenceImages.items.type, 'string')
  assert.equal(state.requests.length, 0)
  assert.equal(state.replies.length, 0)
  const message = await execute(call)
  const original = message.content[0].text.split('Original PNG on the DSH host: ')[1]
  assert.deepEqual(await readFile(original), generated.data)
  assert.equal((await step()).finish.kind, 'stop')
  assert.equal(state.inputs.length, 1)
  assert.equal(state.requests.length, 1)
  const [request] = state.requests
  assert.equal(request.url, 'https://image.invalid/v1/images/generations')
  assert.ok(request.headers.authorization === 'Bearer ' + imageKey)
  assert.equal(JSON.parse(request.body).model, 'gpt-image-2.6-sunburst')
  assert.equal(JSON.parse(request.body).quality, 'high')
  const [reply] = state.replies
  assert.equal(reply.success, true)
  assert.match(reply.contentItems[0].text, /img_[a-f0-9]+/)
  assert.equal(reply.contentItems[1].imageUrl, 'data:image/png;base64,' + generated.data.toString('base64'))
  const sent = JSON.stringify([state.threads, state.inputs, state.replies, codex.events(id)])
  for (const secret of [chatKey, imageKey, original, generated.block.attachment.attachmentId]) assert.ok(!sent.includes(secret))
  assert.equal((await step({ messages: messages.slice(0, -1) })).finish.kind, 'error')
  assert.equal(state.inputs.length, 1)
})

test('Astra uses only visible session references for an edit and a follow-up after a cold restart', async t => {
  const { state, messages, step, execute, incoming, generated, codex, id } = await setup(t, 'gpt-6.3-astra')
  state.groups = ['codex-sale']
  state.run = (call, input) => call({
    prompt: 'adjust color', operation: 'edit', referenceImages: [JSON.stringify(input).match(/img_[a-f0-9]+/u)?.[0]],
  })
  messages.push(user('edit the attachment', incoming.block))
  for (const fixture of [incoming, generated]) {
    const { call } = await step()
    assert.deepEqual(JSON.parse(call.arguments).referenceImages, [fixture.block.attachment])
    await execute(call)
    assert.equal((await step()).finish.kind, 'stop')
    const request = state.requests.at(-1)
    assert.equal(request.url, 'https://image.invalid/v1/images/edits')
    assert.deepEqual(Buffer.from(await request.body.get('image[]').arrayBuffer()), fixture.data)
    await codex.closeSession(id)
    messages.push(user('edit the last result'))
  }
  assert.equal(state.requests.length, 2)
})

test('a second image call in the same native turn can edit the first result after compaction', async t => {
  const { state, messages, step, execute, generated } = await setup(t)
  state.run = async call => {
    const response = await call({ prompt: 'generate' })
    const handle = response.contentItems[0].text.match(/img_[a-f0-9]+/u)[0]
    await call({ prompt: 'edit', referenceImages: [handle] })
  }
  messages.push(user('create, then edit'))
  await execute((await step()).call)
  messages[0] = createUserMessage({ source: { kind: 'compact-checkpoint', compactionId: 'summary' }, content: [{ type: 'text', text: 'earlier' }] })
  const { call } = await step()
  assert.deepEqual(JSON.parse(call.arguments).referenceImages, [generated.block.attachment])
  await execute(call)
  assert.equal((await step()).finish.kind, 'stop')
  assert.deepEqual(state.requests.map(req => req.url.split('/').at(-1)), ['generations', 'edits'])
  assert.equal(state.inputs.length, 1)
})

test('availability changes replace a cached thread on the next user turn', async t => {
  const { state, tools, messages, step } = await setup(t)
  const hidden = tools.filter(tool => tool.name !== IMAGE_TOOL_NAME)
  for (const available of [hidden, tools, tools, hidden]) {
    messages.push(user('ordinary chat'))
    assert.equal((await step({ tools: available })).finish.kind, 'stop')
  }
  assert.deepEqual(state.threads.map(spec => !!spec.dynamicTools), [false, true, false])
})

test('an inactive tool, a plan, a background call or another tool cannot request an image', async t => {
  const { state, messages, tools, step } = await setup(t)
  state.run = call => call({ prompt: 'denied' })
  messages.push(user('without key'))
  assert.equal((await step({ tools: tools.filter(t => t.name !== IMAGE_TOOL_NAME) })).finish.kind, 'stop')
  state.plan = true
  messages.push(user('planning'))
  assert.equal((await step()).finish.kind, 'stop')
  state.plan = false
  messages.push(user('summary'))
  assert.equal((await step({ purpose: 'compaction' })).finish.kind, 'stop')
  assert.ok(state.threads.every(t => !t.dynamicTools))
  state.run = async call => {
    for (const extra of [{ tool: 'bash' }, { namespace: 'other' }, { threadId: 'foreign' }, { turnId: 'stale' }]) await call({ prompt: 'denied' }, extra)
  }
  messages.push(user('with key'))
  assert.equal((await step()).finish.kind, 'stop')
  assert.equal(state.threads.at(-1).dynamicTools[0].name, IMAGE_TOOL_NAME)
  assert.ok(state.replies.every(result => result === undefined))
})

test('invalid or hidden references cannot be replaced by a paid generation', async t => {
  const { state, step, messages, incoming } = await setup(t)
  const hidden = 'img_' + incoming.block.attachment.attachmentId.slice(7, 23)
  state.run = async call => {
    await call({ prompt: 'edit', referenceImages: [hidden] })
    await call({ prompt: 'generate' })
  }
  messages.push(createUserMessage({ source: { kind: 'runtime-context' }, content: [incoming.block] }), user('edit'))
  assert.equal((await step()).finish.kind, 'stop')
  assert.deepEqual(state.replies.map(reply => reply.success), [false, false])
  assert.ok(!JSON.stringify(state.inputs).includes(hidden))
})

test('a duplicate request or DSH denial cannot trigger another paid attempt', async t => {
  const { state, step, messages } = await setup(t)
  state.run = async call => {
    await call({ prompt: 'generate' }, { callId: 'paid' })
    await call({ prompt: 'duplicate' }, { callId: 'paid' })
    await call({ prompt: 'retry' })
  }
  messages.push(user('create'))
  const { call } = await step()
  assert.equal(JSON.parse(call.arguments).prompt, 'generate')
  messages.push(createToolResultMessage({ callId: call.id, isError: true, content: [{ type: 'text', text: 'sensitive rejection' }] }))
  assert.equal((await step()).finish.kind, 'stop')
  assert.deepEqual(state.replies.map(reply => reply?.success), [false, undefined, false])
  assert.doesNotMatch(JSON.stringify(state.replies), /sensitive rejection/)
})

test('an edit passes the correct separate PNG mask and a stale call cannot change transports', async t => {
  const { state, step, messages, execute, incoming, generated } = await setup(t)
  state.run = (call, input) => {
    const [image, mask] = JSON.stringify(input).match(/img_[a-f0-9]+/gu)
    return call({ prompt: 'mask', operation: 'edit', referenceImages: [image], maskImage: mask })
  }
  messages.push(user('edit with mask', incoming.block, generated.block))
  const { call } = await step()
  await execute(call)
  const body = state.requests[0].body
  assert.deepEqual(Buffer.from(await body.get('image[]').arrayBuffer()), incoming.data)
  assert.deepEqual(Buffer.from(await body.get('mask').arrayBuffer()), generated.data)
  state.groups = ['azure-officially']
  const { finish } = await step()
  assert.match(finish.failure.message, /group changed/)
  assert.deepEqual(state.replies, [])
  assert.equal(state.requests.length, 1)
})

const retryNotice = (status = 403, detail = '客户端存在异常，请使用标准 Codex 客户端。禁止二次分发') => ({
  willRetry: true,
  error: { message: 'Reconnecting...', additionalDetails: 'unexpected status ' + status + ' ' + detail,
    codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: status } } },
})

test('an image stays unsettled until both sides confirm the same call and cannot clear another blocker', () => {
  const progress = codexProgress({ imageTool: { name: IMAGE_TOOL_NAME } })
  progress.observe('item/completed', { item: { type: 'userMessage', clientId: progress.clientUserMessageId } })
  const start = id => {
    const item = { type: 'dynamicToolCall', id, tool: IMAGE_TOOL_NAME, namespace: null }
    progress.observe('item/started', { item: { ...item, status: 'inProgress' } })
    assert.equal(progress.canRetryRequest, false)
    const confirm = progress.beginRequest('item/tool/call', { tool: IMAGE_TOOL_NAME, callId: id })
    return () => {
      confirm({ success: true })
      assert.equal(progress.canRetryRequest, false)
      progress.observe('item/completed', { item: { ...item, status: 'completed', success: true } })
    }
  }
  const first = start('first')
  const second = start('second')
  first()
  assert.equal(progress.canRetryRequest, false)
  second()
  assert.equal(progress.canRetryRequest, true)
  assert.equal(progress.canContinue, false)
  const third = start('third')
  progress.beginRequest('item/permissions/requestApproval', {})
  third()
  assert.equal(progress.canRetryRequest, false)
})

test('Sol can retry the refused reply after a confirmed edit without a second image request or turn', async t => {
  const { state, messages, incoming, step, execute, codex, id } = await setup(t)
  state.run = async (call, input, event) => {
    const handle = JSON.stringify(input).match(/img_[a-f0-9]+/u)[0]
    await call({ prompt: 'recolor', operation: 'edit', referenceImages: [handle] })
    event('error', retryNotice())
    event('error', retryNotice())
  }
  messages.push(user('edit', incoming.block))
  await execute((await step()).call)
  const { finish } = await step()
  assert.equal(finish.kind, 'stop', finish.failure?.message)
  assert.deepEqual(state.requests.map(r => r.url), ['https://image.invalid/v1/images/edits'])
  assert.equal(state.inputs.length, 1)
  assert.equal(state.replies.length, 1)
  assert.deepEqual(codex.events(id).map(e => [e.status, e.stage, e.retrySource, e.outcome, e.toolCount]), [
    [403, 'after-tool', 'cli', 'recovered', 1], [403, 'after-tool', 'cli', 'recovered', 1],
  ])
})

for (const reason of ['unmatched completion', 'unsuccessful completion', 'DSH denial', 'partial reply',
  'disabled retries', 'unknown 403', 'plan restriction', 'network failure']) {
  test('no automatic image or reply retry after ' + reason, async t => {
    const { state, messages, step, execute, codex, id } = await setup(t)
    if (reason === 'unmatched completion') state.completion = { id: 'wrong' }
    if (reason === 'unsuccessful completion') state.completion = { success: false }
    if (reason === 'disabled retries') state.maxRetries = 0
    if (reason === 'DSH denial') state.completion = { status: 'completed', success: true }
    const notice = reason === 'unknown 403' ? retryNotice(403, 'Forbidden')
      : reason === 'plan restriction' ? retryNotice(403, 'usage_not_included')
        : reason === 'network failure' ? retryNotice(503, 'Service unavailable') : retryNotice()
    state.run = async (call, _, event) => {
      await call({ prompt: 'blue' })
      if (reason === 'partial reply') event('item/agentMessage/delta', { itemId: 'reply', delta: 'partial' })
      event('error', notice)
    }
    messages.push(user('generate'))
    const { call } = await step()
    const denied = reason === 'DSH denial'
    if (denied) messages.push(createToolResultMessage({ callId: call.id, isError: true, content: [{ type: 'text', text: 'denied' }] }))
    else await execute(call)
    const { finish } = await step()
    assert.equal(finish.failure?.code, 'PI_AI_ERROR')
    assert.equal(finish.failure.message.includes('图片已保存'), !denied && reason !== 'network failure')
    assert.equal(codex.events(id).some(e => e.retry), false)
    assert.equal((await step()).finish.kind, 'error')
    assert.equal(state.requests.length, denied ? 0 : 1)
    assert.equal(state.inputs.length, 1)
    assert.equal(state.replies.length, 1)
  })
}

test('ending a turn invalidates an outstanding image RPC and its late result', async t => {
  const { state, messages, step, codex, id, generated } = await setup(t)
  state.run = call => call({ prompt: 'image' })
  messages.push(user('create'))
  const { call } = await step()
  await codex.endTurn(id)
  messages.push(createToolResultMessage({ callId: call.id, isError: false, content: [generated.block] }))
  assert.equal((await step()).finish.kind, 'error')
  assert.deepEqual(state.replies, [])
  assert.equal(state.inputs.length, 1)
})
