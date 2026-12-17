import assert from 'node:assert/strict'
import { channel } from 'node:diagnostics_channel'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import dns from 'node:dns'
import test from 'node:test'

import { apply, Config, inject, name } from '../src/index.js'
import { fakeCredentials, stubClaudeLatest } from './helpers.mjs'
import { PackyCodeKeyRing } from '../src/key-ring.js'
import { fieldValue } from '../src/preferences.js'
import { anthropicStream } from './fixtures/anthropic.mjs'

/**
 * A context that records what the plugin registers. Every service this plugin
 * injects is present, so a wiring mistake in `apply()` fails here rather than
 * at the user's next boot.
 */
function stubContext() {
  const registered = { adapters: [], directories: [], rpc: [], effects: [], tools: [] }
  const ctx = {
    credentials: fakeCredentials(),
    injected: [],
    injectedOptions: [],
    attachments: undefined,
    logger: { warn: () => {} },
    llm: {
      registerAdapter(providers, adapter) {
        registered.adapters.push({ providers, adapter })
        return () => {}
      },
      registerConfigurableProviders(entries) {
        registered.directories.push(entries)
        return () => {}
      },
    },
    connection: {
      rpc: {
        handle(channel, handler) {
          registered.rpc.push({ channel, handler })
          return () => {}
        },
      },
    },
    tools: {
      register(definition) {
        registered.tools.push(definition)
        return () => {}
      },
    },
    get: () => undefined,
    inject(services, callback) {
      ctx.injected.push(services)
      callback(ctx)
    },
    effect(callback, label) {
      registered.effects.push(label)
      const disposer = callback()
      return typeof disposer === 'function' ? disposer : () => {}
    },
  }
  return { ctx, registered }
}

/** A configured CLI path that cannot exist, so no test starts a real Claude Code CLI. */
const NO_CLI = '/nonexistent/packycode-test-claude-cli'

for (const legacy of [true, false]) test('Codex CLI path round trips through ' + (legacy ? 'settings sections' : 'volatile settings') + ' and the registered RPC', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'packy-cli-space '))
  const file = join(directory, process.platform === 'win32' ? 'node_modules/@openai/codex/bin/codex.js' : 'codex')
  await mkdir(dirname(file), { recursive: true })
  await writeFile(join(dirname(file), 'package.json'), '{"type":"module"}')
  await writeFile(file, await readFile(new URL('fixtures/fake-codex.mjs', import.meta.url)), { mode: 0o755 })
  t.after(() => rm(directory, { force: true, recursive: true }))
  const { ctx, registered } = stubContext()
  const values = { codexCliPath: join(directory, 'missing', 'codex') }
  const writes = []
  ctx.settings = {
    writable: true, configure() {},
    update: async (_, patch) => { writes.push(patch); Object.assign(values, patch) },
    ...(legacy ? { installSection(_ctx, _namespace, _schema, _initial, hooks) { hooks.setSource(() => values) } } : {}),
  }
  apply(ctx, { codexCliPath: { get: () => values.codexCliPath } })
  const rpc = registered.rpc.find(item => item.channel === '/packycode-api').handler
  const status = (await rpc('codex-cli/status')).value
  assert.equal(status.writable, true)
  assert.equal(status.issue, 'missing-path')
  assert.deepEqual(status.processes, { live: 0, opened: 0, continued: 0 })
  const saved = await rpc('codex-cli/path', { path: file, apiHost: 'untrusted', gptFastMode: true })
  assert.equal(saved.value?.version, '0.178.0')
  assert.equal(saved.value?.path, file)
  assert.deepEqual(writes, [{ codexCliPath: file }])
  assert.equal((await rpc('codex-cli/path', { path: 'codex --help' })).ok, false)
  assert.equal(writes.length, 1)
  assert.equal((await rpc('codex-cli/status')).value.configuredPath, file)
})

test('registers one route and one directory entry, and defers the browser surface', async t => {
  // The CLI status below waits for npm's newest Claude Code release.
  const refused = stubClaudeLatest(t)
  const { ctx, registered } = stubContext()
  apply(ctx, { claudeCliPath: NO_CLI })

  assert.equal(name, 'packycode-api')
  // Each branch waits for its own dependencies.
  assert.deepEqual(inject, [])

  assert.equal(registered.adapters.length, 1)
  assert.deepEqual(registered.adapters[0].providers, ['packycode'])
  // DSH 0.2.1 lists a route's models only once its key resolves.
  await new PackyCodeKeyRing(ctx.credentials).add('sk-apply-listing-fixture', 'listing')
  const models = await registered.adapters[0].adapter.listModels('packycode')
  assert.deepEqual(models.map(model => model.id), ['deepseek-flash', 'deepseek-v4-pro', 'gpt-6.2-sol', 'gpt-6.3-astra', 'grok-4.7', 'hy4', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-4-neon', 'claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'])

  assert.deepEqual(registered.directories[0], [{
    provider: 'packycode',
    displayName: 'PackyCode',
    settingsNs: 'packycode-api',
    settingsPath: [],
  }])

  // Every optional surface is requested through ctx.inject, never injected.
  // `webServer` rides with `connection`: channel registration writes through
  // `owner.webServer`, so a scope holding only `connection` cannot register.
  // `web` carries the search providers; a profile without it still boots.
  assert.deepEqual(ctx.injected, [['connection', 'webServer'], ['llm', 'credentials'], ['settings'], ['web'], ['connection', 'webServer'], ['tools', 'attachments']])
  assert.deepEqual(registered.rpc.map(item => item.channel).sort(), ['/antigravity-cli', '/packycode-api'])
  assert.ok(registered.effects.some(label => label.includes('loopback')))

  // The CLI is a transport, never a tool the model sees: nothing is registered
  // for it, and the 1.2 delegation settings stay gone.
  assert.deepEqual(registered.tools, [])
  assert.ok(registered.effects.includes('packycode-api: Claude Code CLI processes'))
  assert.equal(fieldValue(Config({}).claudeCliPath), '')
  // The route follows the key's groups; 1.3.4's route pin is gone with the 1.2 settings.
  for (const field of ['claudeTransport', 'claudeCliMode', 'claudeCliCwd']) assert.equal(Object.hasOwn(Config.dict, field), false)
  assert.doesNotThrow(() => Config({ claudeTransport: 'http' }), 'a profile still holding the pin loads')
  const cli = await registered.rpc.find(item => item.channel === '/packycode-api').handler('claude-cli/status')
  assert.equal(cli.ok, true)
  assert.equal(cli.value.installed, false)
  assert.equal(cli.value.configuredPath, NO_CLI)
  assert.equal(Object.hasOwn(cli.value, 'transport'), false)
  assert.equal(cli.value.minVersion, '2.1.259')
  assert.equal(cli.value.latest, '2.1.303', 'the newest release came from the stub, not npm')
  assert.deepEqual(cli.value.processes, { live: 0, opened: 0, continued: 0, resumed: 0, rebuilt: 0 })
  assert.deepEqual(refused, [], 'nothing else reached the network')
})

test('native image generation remains registered after CLI delegation is removed', async () => {
  const { ctx, registered } = stubContext()
  ctx.attachments = { saveImage() {}, readImage() {} }
  apply(ctx)
  const reply = await registered.rpc.find(item => item.channel === '/packycode-api').handler('images/keys/add', { key: 'sk-image-fixture', label: 'images' })
  assert.equal(reply.ok, true)
  assert.deepEqual(registered.tools.map(tool => tool.name), ['packycode_image_generate'])
  assert.equal(typeof registered.tools[0].execute, 'function')
})

test('a profile without a connection service still registers the route', () => {
  const { ctx, registered } = stubContext()
  // The connection service never appears, exactly as in a headless profile.
  ctx.inject = (services, callback) => {
    ctx.injected.push(services)
    if (services.includes('connection')) return
    callback(ctx)
  }
  apply(ctx)
  assert.equal(registered.adapters.length, 1)
  assert.deepEqual(registered.rpc, [])
})

test('Claude turns on a key outside the CLI-only groups stay on HTTP, ignoring 1.2 CLI settings', async t => {
  const { ctx, registered } = stubContext()
  await new PackyCodeKeyRing(ctx.credentials).add('sk-native-apply-fixture', 'native')
  apply(ctx, { claudeCliPath: NO_CLI, claudeCliMode: 'full', claudeCliCwd: '/nonexistent/workspace' })
  const requests = []
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const request = new Request(input, init)
    const path = new URL(request.url).pathname
    // The group reading: this key is in cc-sale, which accepts third-party clients.
    if (path === '/v1/chat/completions') return Response.json({ error: { message: '当前令牌未覆盖供应商（已选分组=[cc-sale]）' } }, { status: 400 })
    if (path === '/v1/models' || path === '/api/pricing') return Response.json({ data: [] })
    const body = await request.json()
    requests.push(body)
    return anthropicStream(body.model)
  })
  for (const model of ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']) {
    const prepared = await registered.adapters[0].adapter.prepareCall('packycode', model)
    const chunks = []
    for await (const chunk of prepared.stream({ provider: 'packycode', model, maxTokens: 2048, messages: [{ role: 'user', content: [{ type: 'text', text: 'ok' }] }] })) chunks.push(chunk)
    assert.equal(chunks.at(-1).reason.kind, 'stop')
    assert.equal(requests.at(-1).model, model)
  }
  assert.equal(requests.length, 4)
})

test('the registered route clarifies only the initiating session cwd and follows later directory changes', async t => {
  const { ctx, registered } = stubContext()
  const session = { id: 'cwd-session', header: { cwd: '/tmp/真实目录.' } }
  ctx.get = name => name === 'agents' ? { currentInitiator: () => ({ session }) } : undefined
  await new PackyCodeKeyRing(ctx.credentials).add('sk-cwd-apply-fixture', 'fixture')
  apply(ctx)
  const requests = []
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const request = new Request(input, init)
    const path = new URL(request.url).pathname
    // The group reading: a cc-sale key, whose Claude requests use the HTTP route.
    if (path === '/v1/chat/completions') return Response.json({ error: { message: '分组 cc-sale 下模型 dsh-packycode-group-probe 无可用渠道（distributor）' } }, { status: 503 })
    if (path === '/v1/models' || path === '/api/pricing') return Response.json({ data: [] })
    const body = await request.json(); requests.push(body)
    return anthropicStream(body.model)
  })
  const call = await registered.adapters[0].adapter.prepareCall('packycode', 'claude-haiku-5-5')
  for (const sessionId of ['cwd-session', 'unrelated-session', 'cwd-session']) {
    const cwd = session.header.cwd
    for await (const _ of call.stream({ provider: 'packycode', model: 'claude-haiku-5-5', sessionId,
      system: `Your working directory is ${cwd}.`, maxTokens: 2048,
      messages: [{ role: 'user', content: [{ type: 'text', text: '统计当前目录的文件。' }] }],
    })) { /* Drain the real adapter stream. */ }
    const system = requests.at(-1).system.map(block => block.text ?? '').join('\n')
    assert.equal(system.includes('Current working directory (exact JSON string):'), sessionId === session.id)
    if (sessionId === session.id) assert.ok(system.includes(JSON.stringify(cwd)))
    session.header.cwd = 'C:\\Users\\测试\\Other Project'
  }
})

test('the RPC surface refuses key material and answers status without one', async () => {
  const { ctx, registered } = stubContext()
  apply(ctx)
  const handler = registered.rpc.find(item => item.channel === '/packycode-api').handler

  const status = await handler('status')
  assert.equal(status.ok, true)
  assert.deepEqual(status.value.keys, [])
  assert.equal(status.value.activeId, undefined)
  assert.equal(status.value.hosts.apiHost, 'https://cf.api.fan')
  assert.equal(status.value.hosts.statusHost, 'https://www.packyapi.ai')

  const added = await handler('keys/add', { key: 'sk-abcdefgh12345678', label: 'first' })
  assert.equal(added.ok, true)
  assert.equal(added.value.keys.length, 1)
  assert.equal(added.value.keys[0].label, 'first')
  assert.equal(JSON.stringify(added.value).includes('sk-abcdefgh'), false)

  const listed = await handler('keys/status')
  assert.equal(listed.ok, false)
  assert.match(listed.error.message, /Unknown PackyCode endpoint/u)

  const rejected = await handler('keys/add', { key: 'nope' })
  assert.equal(rejected.ok, false)
  assert.match(rejected.error.message, /printable ASCII/u)
})

test('original image RPC uses a cancellable read-only session observation and always releases its lease', async () => {
  const { ctx, registered } = stubContext()
  let released = 0, broken = false
  const signal = new AbortController().signal
  ctx.get = name => name === 'sessionQuery' ? { async observeSession(id, options) {
    assert.equal(id, 'image-session')
    assert.equal(options.signal, signal)
    assert.equal(options.projectionMode, 'none')
    return { get events() { if (broken) throw new Error('storage unavailable'); return [] }, [Symbol.dispose]() { released += 1 } }
  } } : undefined
  apply(ctx)
  const rpc = registered.rpc.find(item => item.channel === '/packycode-api').handler
  const request = { sessionId: 'image-session', attachmentId: `sha256:${'a'.repeat(64)}` }
  assert.equal((await rpc('images/original', request, signal)).ok, false)
  assert.equal(released, 1)
  broken = true
  assert.equal((await rpc('images/original', request, signal)).ok, false)
  assert.equal(released, 2)
})

test('the plugin listens on llm/stream and leaves every request it does not own to the waterfall', () => {
  const { ctx } = stubContext()
  const listeners = []
  ctx.on = (event, listener) => {
    listeners.push({ event, listener })
    return () => true
  }
  apply(ctx, Config({ claudeCliPath: NO_CLI }))
  const review = listeners.filter(entry => entry.event === 'llm/stream')
  assert.equal(review.length, 1)
  const request = { provider: 'packycode', model: 'deepseek-flash', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }
  assert.equal(review[0].listener(request, () => 'next'), 'next')
})

test('diagnostics report how requests to the PackyCode hosts ended, with stored keys redacted', async t => {
  // Group and balance reads of the stored key are refused in process, and no
  // host name is looked up on the network.
  stubClaudeLatest(t)
  t.mock.method(dns.promises, 'lookup', async () => [{ address: '104.18.15.63', family: 4 }, { address: '2606:4700::6812:f3f', family: 6 }])
  const { ctx, registered } = stubContext()
  const sessions = { listSessions: async () => [{ header: { id: 'session-1', createdAt: 1 }, live: true }], readSession: async () => ({ events: [] }) }
  ctx.get = service => (service === 'sessionQuery' ? sessions : undefined)
  apply(ctx, Config({ claudeCliPath: NO_CLI }))
  assert.ok(registered.effects.includes('packycode-api: network diagnostics'))
  const handler = registered.rpc.find(item => item.channel === '/packycode-api').handler
  const key = 'sk-network-fixture-0123456789'
  assert.equal((await handler('keys/add', { key, label: 'network' })).ok, true)

  const request = { origin: 'https://cf.api.fan', path: '/v1/responses', method: 'POST' }
  const error = Object.assign(new Error(`connect ETIMEDOUT 104.18.15.63:443 ${key}`), { code: 'ETIMEDOUT', address: '104.18.15.63', port: 443 })
  channel('undici:request:create').publish({ request })
  channel('undici:client:connectError').publish({ connectParams: { hostname: 'cf.api.fan' }, error })
  channel('undici:request:error').publish({ request, error })
  channel('undici:request:create').publish({ request: { origin: 'https://example.com', path: '/private', method: 'GET' } })

  const report = await handler('diagnostics/session', { sessionId: 'session-1' })
  assert.equal(report.ok, true)
  const { network } = report.value
  assert.deepEqual(network.hosts.map(host => host.host), ['cf.api.fan', 'www.packyapi.ai', 'www.packyapi.com'])
  assert.deepEqual(network.hosts[0].resolved, ['104.18.15.63', '2606:4700::6812:f3f'])
  assert.deepEqual(network.hosts[0].failed, { connect: 1 })
  assert.deepEqual(network.recentFailures.map(failure => [failure.host, failure.stage, failure.attempts]), [['cf.api.fan', 'connect', ['104.18.15.63 ETIMEDOUT']]])
  const text = JSON.stringify(report.value)
  for (const secret of [key, 'example.com', '/private']) assert.equal(text.includes(secret), false, `${secret} must not appear`)
})
