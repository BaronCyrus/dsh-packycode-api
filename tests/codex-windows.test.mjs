import assert from 'node:assert/strict'
import { win32 as path } from 'node:path'
import test from 'node:test'

import { codexExecutable, locateCodex } from '../src/codex-binary.js'
import { createCodexCliManager } from '../src/codex-install.js'

const prefix = 'C:\\Users\\Test User\\AppData\\Roaming\\npm'
const root = path.join(prefix, 'node_modules', '@openai', 'codex')
const entry = path.join(root, 'bin', 'codex.js')
const shim = path.join(prefix, 'codex.cmd')
const node = 'C:\\Program Files\\nodejs'
const npm = path.join(node, 'node_modules', 'npm', 'bin', 'npm-cli.js')
const exe = (arch, pkg = path.join(root, 'node_modules', '@openai', 'codex-win32-' + arch), folder = 'bin') =>
  path.join(pkg, 'vendor', (arch === 'x64' ? 'x86_64' : 'aarch64') + '-pc-windows-msvc', folder, 'codex.exe')

function windows(t, { arch = 'x64', pin = '', onPath = true, appData = 'C:\\other' } = {}) {
  const files = new Set([entry, shim, npm, path.join(node, 'npm.cmd')])
  const calls = []
  const location = {
    arch, platform: 'win32', home: 'C:\\Users\\Test User',
    env: { Path: onPath ? '"' + prefix + '";' + node : node, APPDATA: appData },
    exists: file => files.has(file), realpath: file => file,
  }
  const state = { version: '0.177.0', prefix, pin }
  const cli = createCodexCliManager({
    ...location, explicitPath: () => state.pin,
    async run(program, args, options) {
      const js = program === process.execPath
      calls.push([program, ...args])
      assert.equal(options.windowsHide, true)
      assert.ok(!options.shell)
      assert.equal(options.env.DSH_CODEX_PROVIDER_TOKEN, undefined)
      assert.equal(options.env.ELECTRON_RUN_AS_NODE, js ? '1' : undefined)
      if (js) {
        assert.equal(args[0], npm)
        if (args[1] === 'prefix') return { stdout: state.prefix + '\r\n' }
        assert.equal(args[1], 'install')
        assert.ok(args.includes('--include=optional'))
        state.version = '0.178.0'
        files.add(exe(arch))
        return { stdout: '' }
      }
      assert.match(program, /\\codex\.exe$/iu)
      return { stdout: args[0] === '--version' ? 'codex-cli ' + state.version : 'app-server --listen stdio://' }
    },
  })
  t.after(cli.close)
  return { files, location, calls, state, cli }
}

for (const arch of ['x64', 'arm64']) test('Windows npm probes and chats use the same native ' + arch + ' executable', async t => {
  const { files, location, calls, cli } = windows(t, { arch })
  files.add(exe('x64'))
  files.add(exe('arm64'))
  assert.equal(locateCodex(location), exe(arch))
  const status = await cli.status()
  assert.equal(status.source, 'npm')
  assert.equal(status.path, exe(arch))
  assert.match(status.updateCommand, /^npm /u)
  assert.deepEqual(await cli.binary(), { path: exe(arch), version: '0.177.0' })
  assert.deepEqual(calls, [[exe(arch), '--version'], [exe(arch), 'app-server', '--help']])
})

test('Windows locates hoisted, linked and bundled executables only inside the selected installation', t => {
  const { files, location } = windows(t, { onPath: false, appData: path.dirname(prefix) })
  const hoisted = exe('x64', path.join(root, '..', 'codex-win32-x64'))
  const bundled = exe('x64', root, 'codex')
  files.add(bundled)
  assert.equal(locateCodex(location), bundled)
  files.add(hoisted)
  assert.equal(locateCodex(location), hoisted)
  const linkedRoot = 'D:\\Store\\node_modules\\@openai\\codex'
  const linked = exe('x64', path.join(linkedRoot, 'node_modules', '@openai', 'codex-win32-x64'))
  files.add(linked)
  assert.equal(locateCodex({ ...location, realpath: () => path.join(linkedRoot, 'bin', 'codex.js') }), linked)
  // A broken nested package must not silently switch to a hoisted or bundled copy.
  files.add(path.join(root, 'node_modules', '@openai', 'codex-win32-x64', 'package.json'))
  assert.equal(locateCodex(location), undefined)
  assert.equal(codexExecutable(entry, { ...location, arch: 'ia32' }), undefined)
})

test('Windows npm prefix discovery and updates still check ownership of the original launcher', async t => {
  const { cli, files, state, calls } = windows(t, { onPath: false })
  files.add(exe('x64'))
  assert.equal((await cli.binary()).path, exe('x64'))
  assert.deepEqual(calls[0], [process.execPath, npm, 'prefix', '-g'])
  state.prefix = prefix.toUpperCase()
  state.pin = entry
  cli.update()
  await cli.settled()
  assert.equal((await cli.status()).install.state, 'succeeded')
  assert.equal((await cli.binary()).version, '0.178.0')
  state.prefix = 'D:\\Other'
  cli.update()
  await cli.settled()
  assert.equal((await cli.status()).install.code, 'different-prefix')
  assert.equal(calls.filter(args => args.includes('install')).length, 1)
})

test('a Windows codex.cmd pin never launches a shim or falls back to a different CLI when the executable goes missing', async t => {
  const { cli, files, calls, state } = windows(t)
  files.add(exe('x64'))
  files.add(path.join(prefix, 'codex.exe'))
  await cli.setPath(shim, patch => { state.pin = patch.codexCliPath })
  assert.equal(state.pin, entry)
  assert.equal((await cli.binary()).path, exe('x64'))
  files.delete(exe('x64'))
  files.add(exe('arm64'))
  await assert.rejects(cli.binary(), /codex\.exe/u)
  assert.equal((await cli.status()).issue, 'missing-executable')
  assert.ok(calls.every(([program]) => program === exe('x64')))
  cli.update()
  await cli.settled()
  assert.equal((await cli.status()).install.state, 'succeeded')
  assert.equal((await cli.binary()).path, exe('x64'))
  files.delete(entry)
  assert.equal((await cli.status()).issue, 'missing-path')
})

test('a standalone Windows codex.exe is used directly without npm', async t => {
  const { files, location, cli } = windows(t)
  const native = path.join(prefix, 'codex.exe')
  files.add(native)
  assert.equal(locateCodex(location), native)
  assert.equal((await cli.status()).source, 'native')
  assert.equal((await cli.binary()).path, native)
})
