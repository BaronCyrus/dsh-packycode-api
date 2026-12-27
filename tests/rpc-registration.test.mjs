import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import test from 'node:test'

import { Context } from '@deepseek-ai/cordis'
import { HostConnectionService, serverResponseSchema } from '@deepseek-ai/dsh-client-connection'
import { Context as Context020, HostConnectionService as Connection020, serverResponseSchema as response020 } from 'packycode-host-v020-fixture'
import * as rc030 from 'packycode-host-v030-fixture'
import * as rc040 from 'packycode-host-v040-fixture'

import * as packycode from '../src/index.js'
import { fakeCredentials, stubClaudeLatest } from './helpers.mjs'

const hosts = [
  { name: 'DSH 0.2.0-rc.2', Context: Context020, Connection: Connection020, responseSchema: response020 },
  { name: 'DSH 0.2.1-rc.2', Context, Connection: HostConnectionService, responseSchema: serverResponseSchema },
  ...[rc030, rc040].map(host => ({
    name: `DSH ${host.getDshRuntimeVersion()}`, Context: host.Context, Connection: host.HostConnectionService,
    responseSchema: host.serverResponseSchema, Authentication: host.ConnectionAuthentication,
  })),
]
const COOKIE = 'fixture-session=authenticated'

/**
 * Connection is the shipped service, with its real injection checks,
 * Host/Origin admission, HTTP bridge and RPC envelope parser. Only the
 * webserver's prefix dispatch and browser-session identity are fixtures.
 * Services live in sibling fibers, as they do in Loader: providing webServer
 * on the root would accidentally authorize reads without an inject.
 */
async function runningHost(t, { Context, Connection, Authentication }, { withWebServer = true, withModels = true } = {}) {
  // The settings routes make one network request, npm's newest Claude Code
  // release for the CLI card; answered here, no request below waits on npm.
  const refused = stubClaudeLatest(t)
  t.after(() => assert.deepEqual(refused, [], 'the settings routes made no other request'))
  const ctx = new Context()
  const routes = new Map()
  let connectionStarts = 0
  await ctx.plugin({ name: 'existing-credential-service', apply(owner) {
    owner.provide('credentials', fakeCredentials())
  } })
  const modelPlugin = { name: 'existing-model-service', apply(owner) {
    owner.provide('llm', { registerAdapter: () => () => {}, registerConfigurableProviders: () => () => {} })
  } }
  let modelFiber = withModels ? await ctx.plugin(modelPlugin) : undefined
  const webPlugin = { name: 'existing-web-server', apply(owner) {
    owner.provide('webServer', {
      register(route) {
        assert.equal(routes.has(route.path), false, `duplicate route ${route.path}`)
        if (Authentication) assert.equal(route.auth, 'required')
        routes.set(route.path, route)
        return () => { routes.delete(route.path) }
      },
    })
  } }
  let webFiber = withWebServer ? await ctx.plugin(webPlugin) : undefined
  // In 0.3 WebServer admits a Peer through Connection before calling the channel.
  let connection
  if (Authentication) await ctx.plugin({ name: 'existing-auth', apply(owner) { new Authentication(owner) } })
  const connectionFiber = await ctx.plugin({ name: 'existing-connection', inject: Authentication ? ['connection.authentication'] : ['credentials'], apply(owner) {
    connectionStarts += 1
    if (Authentication) {
      connection = new Connection(owner, [])
      owner['connection.authentication'].register({
        authenticate: request => request.headers.cookie === COOKIE ? connection.browserPeer : undefined,
      })
      return
    }
    // DSH 0.2.1 also asks browser auth for an API-token peer; this host has none.
    new Connection(owner, [], { isAuthenticated: request => request.headers.cookie === COOKIE, authenticateApi: () => undefined })
  } })
  const server = createServer((req, res) => {
    const route = [...routes.values()].find(route => req.url.startsWith(`${route.path}/`))
    if (route === undefined) { res.writeHead(req.method === 'POST' ? 405 : 404); res.end(); return }
    const admission = connection?.admit(req)
    if (admission?.rejection) { res.writeHead(admission.rejection); res.end(); return }
    Promise.resolve(route.handler(req, res, admission?.peer)).catch(() => { res.writeHead(500); res.end() })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    await ctx.fiber.dispose()
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections() })
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const settled = async () => Promise.allSettled([...ctx.registry.values()]
    .flatMap(runtime => [...runtime.fibers].map(fiber => fiber.await())))
  // node:http permits the hostile Host header needed to exercise rebinding
  // rejection; Fetch can replace that forbidden header with the URL's host.
  const request = (method = 'status', { channel = '/packycode-api', payload = null, headers = {}, cookie = true, body } = {}) => new Promise((resolve, reject) => {
    const outgoing = httpRequest(`${base}${channel}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie: COOKIE } : {}), ...headers },
    }, incoming => {
      const chunks = []
      incoming.on('data', chunk => chunks.push(chunk))
      incoming.on('error', reject)
      incoming.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: incoming.statusCode })))
    })
    outgoing.on('error', reject)
    outgoing.setTimeout(5000, () => outgoing.destroy(new Error('fixture request timed out')))
    outgoing.end(JSON.stringify(body ?? { type: 'client-request', rpcId: 'fixture-request', method, payload }))
  })
  return {
    ctx, routes, base, request, settled,
    // A CLI path that cannot exist keeps the status probe off any real Claude Code CLI.
    async install() { const fiber = await ctx.plugin(packycode, { claudeCliPath: '/nonexistent/packycode-registration-cli' }); await settled(); return fiber },
    async addModels() { modelFiber = await ctx.plugin(modelPlugin); await settled() },
    async removeModels() { await modelFiber.dispose(); await settled() },
    async removeWebServer() { await webFiber.dispose(); await settled() },
    async addWebServer() { webFiber = await ctx.plugin(webPlugin); await settled() },
    assertUnrestarted() {
      assert.equal(connectionStarts, 1)
      assert.equal(connectionFiber.state, 2)
      assert.equal(server.listening, true)
    },
  }
}

for (const host of hosts) {
  test(`${host.name}: first hot install serves every settings channel without restarting`, async t => {
    const env = await runningHost(t, host)
    assert.equal((await env.request()).status, 405, 'there is no plugin before first install')
    const fiber = await env.install()
    assert.equal(fiber.state, 2, 'the plugin itself loaded')
    for (const method of ['status', 'search/status', 'models/status', 'composer/status', 'gpt/status']) {
      const response = await env.request(method)
      assert.equal(response.status, 200, `${method} must be available immediately after install`)
      const parsed = host.responseSchema.parse(await response.json())
      assert.equal(parsed.rpcId, 'fixture-request')
      assert.equal(parsed.result.ok, true, method)
    }
    // Check the version card without querying npm. Native
    // envelope rejection proves these paths reached Connection, not a 405.
    for (const method of ['plugin/version']) {
      const response = await env.request(method, { body: {} })
      assert.equal(response.status, 200, method)
      assert.equal(host.responseSchema.parse(await response.json()).result.error.code, 'gateway/bad-request')
    }
    // The CLI status is served from the first install (install and update run npm or the CLI, so they are not exercised here).
    const cli = host.responseSchema.parse(await (await env.request('claude-cli/status')).json())
    assert.equal(cli.result.ok, true)
    assert.equal(cli.result.value.installed, false)
    assert.equal(cli.result.value.minVersion, '2.1.259')
    assert.equal(cli.result.value.latest, '2.1.303', 'the newest release came from the stub, not npm')
    assert.equal(Object.hasOwn(cli.result.value, 'transport'), false)
    env.assertUnrestarted()
    await fiber.dispose()
    assert.equal((await env.request()).status, 405, 'uninstall removes this plugin route')
    assert.equal(env.routes.size, 0)
    env.assertUnrestarted()
    const reinstalled = await env.install()
    assert.equal((await env.request()).status, 200, 'reinstall must not collide with a leaked route')
    env.assertUnrestarted()
    await reinstalled.dispose()
  })

  test(`${host.name}: hot-installed RPC preserves browser auth and Host/Origin fences`, async t => {
    const env = await runningHost(t, host)
    await env.install()
    assert.equal((await env.request('status', { cookie: false })).status, 401)
    for (const headers of [
      { host: 'evil.invalid' },
      { origin: 'http://evil.invalid' },
      { 'sec-fetch-site': 'cross-site' },
    ]) assert.equal((await env.request('status', { headers })).status, 403, JSON.stringify(headers))
    assert.equal((await env.request('status', { headers: { origin: env.base } })).status, 200)
    env.assertUnrestarted()
  })

  test(`${host.name}: CLI management works before model services exist and survives their disposal`, async t => {
    const env = await runningHost(t, host, { withModels: false })
    const cli = { channel: '/antigravity-cli' }
    const plugin = await env.install()
    assert.equal(plugin.state, 2)
    const check = async () => {
      const response = await env.request('status', cli)
      assert.equal(response.status, 200)
      const { result } = host.responseSchema.parse(await response.json())
      assert.equal(result.ok, true)
      assert.equal(typeof result.value.installed, 'boolean')
    }
    await check()
    assert.equal((await env.request()).status, 405, 'PackyCode RPC has not been mounted')
    for (const method of ['install', 'update']) {
      assert.equal((await env.request(method, { ...cli, cookie: false })).status, 401)
      assert.equal((await env.request(method, { ...cli, headers: { origin: 'http://evil.invalid' } })).status, 403)
    }
    await env.addModels()
    assert.equal((await env.request()).status, 200)
    const legacy = await env.request('antigravity-cli/status')
    assert.equal(host.responseSchema.parse(await legacy.json()).result.ok, false, 'PackyCode no longer handles CLI management')
    await env.removeModels()
    assert.equal((await env.request()).status, 405)
    await check()
    await plugin.dispose()
    assert.equal((await env.request('status', cli)).status, 405)
    env.assertUnrestarted()
  })

  test(`${host.name}: RPC follows optional webServer availability and cleans up its own scope`, async t => {
    const env = await runningHost(t, host, { withWebServer: false })
    const plugin = await env.install()
    assert.equal(plugin.state, 2)
    assert.equal(env.routes.size, 0)
    await env.addWebServer()
    assert.equal((await env.request()).status, 200)
    assert.equal((await env.request('status', { channel: '/antigravity-cli' })).status, 200)
    await env.removeWebServer()
    assert.equal(env.routes.size, 0, 'losing the injected webServer must remove its RPC route')
    assert.equal(plugin.state, 2, 'the model route remains loaded')
    await env.addWebServer()
    assert.equal((await env.request()).status, 200)
    assert.equal((await env.request('status', { channel: '/antigravity-cli' })).status, 200)
    env.assertUnrestarted()
  })
}
