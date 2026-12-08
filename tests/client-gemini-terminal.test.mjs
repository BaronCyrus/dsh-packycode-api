import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import * as react from 'react'
import * as jsx from 'react/jsx-runtime'
import TestRenderer from 'react-test-renderer'
import { zh } from '../src/client-copy.js'

const { act, create } = TestRenderer
const settle = () => act(async () => { await new Promise(resolve => setImmediate(resolve)) })

test('the built Windows recovery action switches only the selected idle Gemini chat on a click and never submits a prompt', async t => {
  let client, slot, root, running = false, current = 'gemini-4-neon', preset = 'danger-full-access'
  let available = true, commandFails = false, deferred
  const listeners = new Set(), commands = [], requests = []
  const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn) }
  const directory = { getSnapshot: () => ({ current: { model: current, provider: 'packycode' } }), subscribe }
  const permissions = { getSnapshot: () => ({ currentValue: preset }), subscribe }
  const session = {
    getSnapshot: () => ({ running }), subscribe, projections: { faceOf: () => permissions },
    async command(line) {
      commands.push(line)
      if (commandFails) return { ok: false }
      preset = 'workspace-write'
      for (const notify of listeners) notify()
      return { ok: true, value: { matched: true } }
    },
    prompt() { assert.fail('a permission change must never replay the previous request') },
  }
  const services = { sessions: { binding: id => id === 'selected' ? { session } : undefined }, connection: { rpc: { async call(channel, endpoint, payload) {
    assert.equal(channel, '/packycode-api')
    assert.equal(endpoint, 'gemini/terminal-review')
    assert.equal(payload.sessionId, 'selected')
    requests.push(payload.model)
    if (deferred) await deferred.promise
    return { ok: true, value: { available } }
  } } } }
  const ctx = {
    effect: fn => fn(), locale: { register() {}, bind: () => key => zh[key] }, get: name => services[name],
    inject: (deps, fn) => { if (deps.every(name => name === 'modelDirectories' || services[name])) fn(ctx) },
    modelDirectories: { directoryFor: () => ({ store: directory }) },
    slots: { inject(name, fn) { if (name === 'conversation.input.dock') fn() }, register(def, component) { slot = { def, component } } },
  }
  const window = { __ModuleLoader__: { load(spec) { client = spec.factory(name => name === 'react' ? react : jsx) } } }
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window, document: { head: { append() {} }, createElement: () => ({ dataset: {}, remove() {} }) },
  })
  client.apply(ctx)
  const button = () => root.root.findAllByType('button')[0]
  const repaint = async () => { await act(async () => { for (const notify of listeners) notify() }); await settle() }
  await act(async () => { root = create(react.createElement(slot.component, slot.def.inject('selected'))) })
  t.after(() => act(() => root.unmount()))
  await settle()
  assert.ok(button())
  assert.equal(commands.length, 0)
  available = false
  await act(async () => button().props.onClick())
  assert.equal(commands.length, 0, 'recheck the host immediately before the native command')
  assert.equal(button(), undefined)
  available = true; running = true; await repaint(); running = false; await repaint()
  commandFails = true
  await act(async () => button().props.onClick())
  assert.equal(root.root.findAllByProps({ role: 'alert' }).length, 1)
  commandFails = false
  const pending = Promise.withResolvers()
  deferred = pending
  let click
  await act(async () => { click = button().props.onClick() })
  current = 'gpt-6.2-sol'; await repaint()
  pending.resolve(); await click; deferred = undefined
  assert.equal(commands.length, 1, 'changing the selected model invalidated the in-flight click')
  current = 'gemini-4-neon'; await repaint()
  await act(async () => button().props.onClick())
  assert.deepEqual(commands, ['/permission workspace-write', '/permission workspace-write'])
  assert.equal(button(), undefined)
  assert.ok(requests.every(model => model === 'gemini-4-neon'))
})
