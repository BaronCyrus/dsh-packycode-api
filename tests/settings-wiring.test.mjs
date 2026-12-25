import assert from 'node:assert/strict'
import test from 'node:test'

import { apply } from '../src/index.js'
import { fakeCredentials } from './helpers.mjs'

/**
 * A context whose settings and connection services behave like the real ones
 * at the two seams this plugin uses: a section install that hands back a live
 * source, and a loopback RPC registration.
 */
function makeContext({ installSection = true, update = true } = {}) {
  const seen = { installed: undefined, updates: [], handler: undefined, adapters: [], injected: [] }
  const ctx = {
    credentials: fakeCredentials(),
    attachments: undefined,
    logger: { warn: () => {} },
    llm: {
      registerAdapter(providers, adapter) {
        seen.adapters.push({ providers, adapter })
        return () => {}
      },
      registerConfigurableProviders() {
        return () => {}
      },
    },
    get: () => undefined,
    inject(services, callback) {
      if (services.includes('llm')) return callback(ctx)
      seen.injected.push(services)
      if (services.includes('settings')) {
        const settings = {
          installSection(owner, ns, schema, entry, hooks) {
            if (!installSection) throw new Error('this profile mounts no settings provider')
            seen.installed = { owner, ns, schema, entry, hooks }
          },
        }
        if (update) {
          settings.update = async (ns, patch) => {
            seen.updates.push({ ns, patch })
          }
        }
        return callback({ settings })
      }
      if (services.includes('tools')) {
        return callback({ tools: { register: () => () => {} } })
      }
      if (services.includes('connection')) {
        return callback({
          effect: ctx.effect,
          connection: {
            rpc: {
              handle(channel, handler) {
                if (channel !== '/packycode-api') return () => {}
                seen.handler = handler
                seen.channel = channel
                return () => {}
              },
            },
          },
        })
      }
      return callback(ctx)
    },
    effect(callback) {
      const disposer = callback()
      return typeof disposer === 'function' ? disposer : () => {}
    },
  }
  return { ctx, seen }
}

test('installs its host-override section under its own namespace', () => {
  const { ctx, seen } = makeContext()
  apply(ctx)
  assert.equal(seen.installed.ns, 'packycode-api')
  assert.equal(seen.installed.entry.apiHost, 'https://cf.api.fan')
  assert.equal(seen.installed.entry.statusHost, 'https://www.packyapi.ai')
  assert.equal(typeof seen.installed.hooks.setSource, 'function')
  assert.equal(typeof seen.installed.hooks.onChange, 'function')
})

test('retired balance hosts resolve to the current console without editing saved settings', async () => {
  const { ctx, seen } = makeContext()
  apply(ctx)
  seen.installed.hooks.setSource(() => ({ statusHost: 'https://www.packyapi.com/' }))
  assert.equal((await seen.handler('status')).value.hosts.statusHost, 'https://www.packyapi.ai')
  assert.deepEqual(seen.updates, [])
  await seen.handler('hosts/update', { statusHost: 'https://packyapi.com/' })
  assert.equal(seen.updates[0].patch.statusHost, 'https://www.packyapi.ai')
})

test('the settings source becomes the host resolution, and writes go back to it', async () => {
  const { ctx, seen } = makeContext()
  apply(ctx)

  const before = await seen.handler('status')
  assert.equal(before.value.hosts.apiHost, 'https://cf.api.fan')
  assert.equal(before.value.writable, true)

  // The real service hands back a getter; a plain value must work too.
  let current = { apiHost: 'https://gateway.example/', statusHost: 'https://status.example' }
  seen.installed.hooks.setSource(() => current)
  const after = await seen.handler('status')
  assert.equal(after.value.hosts.apiHost, 'https://gateway.example')
  assert.equal(after.value.hosts.statusHost, 'https://status.example')

  // A trailing slash is dropped; an unusable value falls back to what stands.
  const updated = await seen.handler('hosts/update', { apiHost: 'https://other.example//', statusHost: 'not a url' })
  assert.equal(updated.ok, true)
  assert.deepEqual(seen.updates[0], {
    ns: 'packycode-api',
    patch: { apiHost: 'https://other.example', statusHost: 'https://status.example' },
  })

  // ...and the section's change hook is wired to drop the balance cache.
  seen.installed.hooks.onChange()
})

test('a runtime whose settings service cannot write keeps the read-only posture', async () => {
  const { ctx, seen } = makeContext({ update: false })
  apply(ctx)
  const status = await seen.handler('status')
  assert.equal(status.value.writable, false)
  const refused = await seen.handler('hosts/update', { apiHost: 'https://x.example' })
  assert.equal(refused.ok, false)
  assert.match(refused.error.message, /not writable/u)
})

test('a profile without a settings provider still serves its route', () => {
  const { ctx, seen } = makeContext({ installSection: false })
  apply(ctx)
  assert.equal(seen.installed, undefined)
  assert.equal(seen.adapters.length, 1)
  assert.deepEqual(seen.injected, [['connection', 'webServer'], ['settings'], ['web'], ['connection', 'webServer'], ['tools', 'attachments']])
  assert.equal(seen.channel, '/packycode-api')
})

test('settings under the model scope still configure and update the owning profile row', async () => {
  const { ctx, seen } = makeContext()
  const inject = ctx.inject.bind(ctx)
  const profileFiber = { entry: { options: { id: 'alternate-packy-row' } } }
  ctx.fiber = profileFiber
  const writes = []
  let configuredOwner
  ctx.inject = (services, mount) => {
    if (!services.includes('llm')) return inject(services, mount)
    const modelScope = Object.create(ctx)
    modelScope.fiber = {}
    modelScope.inject = (deps, callback) => deps.includes('settings')
      ? callback({ effect: ctx.effect, settings: {
        configure(_policy, owner) { configuredOwner = owner; return () => {} },
        async update(id, patch) { writes.push([id, patch]) },
      } })
      : inject(deps, callback)
    return mount(modelScope)
  }
  apply(ctx)
  assert.equal(configuredOwner, profileFiber)
  const reply = await seen.handler('gpt/update', { gptFastMode: true })
  assert.equal(reply.ok, true)
  assert.deepEqual(writes, [['alternate-packy-row', { gptFastMode: true }]])
})
