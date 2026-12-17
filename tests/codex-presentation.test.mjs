import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import * as react from 'react'
import * as jsx from 'react/jsx-runtime'
import TestRenderer from 'react-test-renderer'
import { codexActivity, codexDiffs, presentCodexResult } from '../src/codex-tool-presentation.js'
import { zh } from '../src/client-copy.js'

const { act, create } = TestRenderer
const clean = text => text.replaceAll('private-credential', '[redacted]')
const change = (type, path, diff, move_path) => ({ path, diff, kind: { type, move_path } })
const changes = [
  change('add', 'new.txt', 'a\nb\n'),
  change('update', 'main.js', '--- old\n+++ new\n@@ -3,2 +3,2 @@\n context\n-old\n+new\n@@ -20 +20 @@\n-x\n+y\n\nMoved to: lib/main.js', 'lib/main.js'),
  change('delete', 'old.txt', 'removed\n'),
]

test('Codex applied new, moved and deleted files yield separate contextual DSH snippets', () => {
  const { args, meta } = codexActivity({ type: 'fileChange', status: 'completed', changes }, clean)
  assert.equal(meta.changes.length, 3)
  assert.doesNotMatch(meta.changes[1].diff, /Moved to:/)
  assert.deepEqual(presentCodexResult(args, { meta }), { card: 'diff', diffs: [
    { path: 'new.txt', oldText: null, newText: 'a\nb\n' },
    { path: 'lib/main.js', oldText: 'context\nold', newText: 'context\nnew' },
    { path: 'lib/main.js', oldText: 'x', newText: 'y' },
    { path: 'old.txt', oldText: 'removed\n', newText: '' },
  ] })
  for (const status of ['declined', 'failed', 'inProgress']) {
    const result = codexActivity({ type: 'fileChange', status, changes }, clean)
    assert.equal(result.meta.changes, undefined)
    assert.equal(presentCodexResult(args, result), undefined)
  }
  assert.deepEqual(codexDiffs([{ type: 'update', path: 'a', diff: '@@ -10,5 +10,3 @@\n partial' }]), [])
})

test('terminal output, metadata and long diffs are bounded and redacted before DSH sees them', () => {
  const secret = 'private-credential'
  const command = codexActivity({
    type: 'commandExecution', command: 'print ' + secret, cwd: '/tmp/' + secret, status: 'failed', exitCode: 2,
    durationMs: 100, aggregatedOutput: 'Bearer token-should-never-leak ' + secret + 'x'.repeat(40_000),
  }, clean)
  assert.equal(command.meta.exitCode, 2)
  assert.equal(command.meta.truncated, true)
  assert.ok(command.text.length < 33_000)
  assert.doesNotMatch(JSON.stringify(command), /private-credential|token-should-never-leak/)
  const patch = codexActivity({ type: 'fileChange', status: 'completed', changes: [
    change('update', secret, '+sk-should-never-leak\n+' + secret + 'a'.repeat(40_000), secret),
  ] }, clean)
  assert.equal(patch.meta.truncated, true)
  assert.equal(presentCodexResult(patch.args, patch), undefined)
  assert.doesNotMatch(JSON.stringify(patch), /private-credential|sk-should-never-leak/)
})

function mount(t, item) {
  let plugin, card, inspected = 0
  const opened = []
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load(spec) { plugin = spec.factory(name => name === 'react' ? react : jsx) } } },
    document: { head: { append() {} }, createElement: () => ({ dataset: {}, remove() {} }) },
  })
  plugin.apply({
    get: () => ({ rpc: {} }), locale: { register() {}, bind: () => key => zh[key] },
    effect: fn => fn(), inject() {},
    slots: { inject: (_name, register) => register(), register(spec, component) {
      if (spec.name === 'tool.call.toolview' && spec.key === 'codex_cli') card = props => react.createElement(component, { ...spec.inject('a'), ...props })
    } },
  })
  function view(activity, old = false) {
    const { args, text, meta } = codexActivity(activity, clean)
    const call = { name: 'codex_cli', argsRaw: JSON.stringify(args) }
    const block = { kind: 'tool-result', call, content: [{ type: 'text', text }], ...(old ? {} : { meta }) }
    return card({ block, phase: 'result', inspect: () => inspected++, openFile: path => opened.push(path) })
  }
  let root
  act(() => { root = create(view(item)) })
  t.after(() => act(() => root.unmount()))
  return {
    opened, inspected: () => inspected,
    display: () => JSON.stringify(root.toJSON()),
    click: text => act(() => root.root.findAllByType('button').find(button => button.children.includes(text)).props.onClick()),
    expand: () => act(() => root.root.findByProps({ 'aria-expanded': false }).props.onClick()),
    update: (next, old) => act(() => root.update(view(next, old))),
    buttons: name => root.root.findAllByType('button').filter(button => button.children.includes(name)),
  }
}

test('image views without a status display as recorded, including persisted receipts', t => {
  const item = { type: 'imageView', path: 'sample.png' }
  const view = mount(t, item)
  view.expand()
  for (const legacy of [false, true]) {
    view.update(item, legacy)
    assert.match(view.display(), /查看图片/)
    assert.match(view.display(), /sample\.png/)
    assert.match(view.display(), /已记录/)
    assert.doesNotMatch(view.display(), /unknown|已完成/)
  }
})

test('the built Codex command card shows failures, elapsed time, cwd, output and legacy receipts', t => {
  const item = { type: 'commandExecution', status: 'completed', command: 'node --test', exitCode: 1, cwd: '/project', durationMs: 28, aggregatedOutput: 'check failed\nmore details' }
  const view = mount(t, item)
  assert.match(view.display(), /退出码 1/)
  assert.match(view.display(), /执行失败/)
  assert.match(view.display(), /check failed/)
  assert.doesNotMatch(view.display(), /more details/)
  view.expand()
  for (const word of ['28 ms', '/project', 'node --test', 'more details']) assert.ok(view.display().includes(word))
  view.click(zh.cliInspectCall)
  assert.equal(view.inspected(), 1)
  view.update({ ...item, exitCode: 0, aggregatedOutput: 'old receipt' }, true)
  assert.match(view.display(), /退出码 0/)
  assert.match(view.display(), /old receipt/)
})

test('the built Codex file card shows only applied patches, opens live paths and hides denied edits', t => {
  const item = { type: 'fileChange', status: 'completed', changes }
  const view = mount(t, item)
  assert.match(view.display(), /3 个文件/)
  view.expand()
  for (const word of ['新增', '重命名', '删除', '+a', '-removed', '@@ -3', 'lib/main.js']) assert.ok(view.display().includes(word))
  assert.equal(view.buttons(zh.cliOpenFile).length, 2)
  act(() => view.buttons(zh.cliOpenFile)[1].props.onClick())
  assert.deepEqual(view.opened, ['lib/main.js'])
  view.update({ ...item, status: 'declined' })
  assert.match(view.display(), /已拒绝/)
  assert.doesNotMatch(view.display(), /实际文件改动|\+a|\-removed/)
})
