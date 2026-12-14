import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'

import {
  composeEntries, Context, createUserMessage, evaluatePluginCompatibility, getDshRuntimeVersion,
  hostRequire, LlmRuntime, loadProfileDirectory, NativeToolRegistry, ToolRuntime,
} from 'packycode-host-v030-fixture'
import manifest from '../package.json' with { type: 'json' }
import compatibility from '../compatibility.json' with { type: 'json' }
import { createVisionFixture } from '../scripts/vision-fixture.mjs'
import { responsesStream } from './fixtures/responses.mjs'
import { fakeCredentials } from './helpers.mjs'

const runtimeVersion = getDshRuntimeVersion()

// Resolve the plugin's imports just as a profile does, against the host's own
// graph. Keep the hook local to this import and leave the 0.2 suite untouched.
const host = import.meta.resolve('packycode-host-v030-fixture')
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

test('the DSH installer accepts the declared hosts without a version exemption', () => {
  assert.equal(runtimeVersion, compatibility.latestTested)
  assert.ok(compatibility.supported.includes(runtimeVersion))
  assert.equal(evaluatePluginCompatibility(manifest), undefined)
  for (const version of compatibility.supported) {
    assert.equal(evaluatePluginCompatibility(manifest, {}, version), undefined, version)
  }
  for (const [name, range] of Object.entries(manifest.peerDependencies)) {
    if (name.startsWith('@deepseek-ai/dsh-')) assert.equal(range, compatibility.acceptedRuntimeRange, name)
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

async function route(t, { attachments, claudeCli } = {}) {
  const ring = new plugin.PackyCodeKeyRing(fakeCredentials())
  const failed = []
  const adapter = plugin.createRouteAdapter({
    ring, resolveAttachments: () => attachments, claudeCli,
    keys: {
      active: () => ring.activeKey(), forRequest: (_model, key) => key,
      onKeyFailure: kind => failed.push(kind),
    },
  })
  assert.deepEqual(await adapter.listModels('packycode'), [])
  await ring.add('fixture-credential', 'DSH 0.3')
  const ctx = new Context()
  const llm = new LlmRuntime(ctx)
  llm.registerAdapter(['packycode'], adapter)
  t.after(() => ctx.fiber.dispose())
  return { adapter, llm, failed }
}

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
  await new plugin.PackyCodeKeyRing(credentials).add('fixture-credential', 'DSH 0.3')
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
  // The 0.3 slot core lives in the client module. Its package root is a host stub.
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
  } }, () => null)
  const fiber = await ctx.plugin({ ...modules.get('dsh-packycode-api/client'), name: 'packycode-client' })
  await Promise.all([...ctx.registry.values()].flatMap(runtime => [...runtime.fibers].map(child => child.await())))
  assert.equal(slots.entries('settings.section')[0]?.options.id, 'packycode-api')
  assert.equal(slots.entries('conversation.input.right')[0]?.options.id, 'packycode-api-balance')
  assert.equal(slots.entries('conversation.input.model.options')[0]?.options.id, 'packycode-gpt-fast')
  await fiber.dispose()
  assert.equal(slots.entries('settings.section').length, 0)
})
