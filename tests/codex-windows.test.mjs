import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, win32 as path } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { codexAccess } from '../src/codex-agent.js'
import { codexConfiguration, openCodexSession } from '../src/codex-app-server.js'
import { codexExecutable, locateCodex } from '../src/codex-binary.js'
import { createCodexCliManager } from '../src/codex-install.js'
import { DEFAULT_API_HOST } from '../src/constants.js'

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

const model = 'gpt-6.2-sol'
const modes = ['read-only', 'workspace-write', 'danger-full-access']
const fixture = fileURLToPath(new URL('./fixtures/fake-codex.mjs', import.meta.url))

test('only Windows selects a sandbox implementation, independently of thread permissions', () => {
  const env = { HOME: prefix, CODEX_HOME: prefix, Path: node, PATH: '/usr/bin', SystemRoot: 'D:\\Windows' }
  const config = (platform, sandbox) => codexConfiguration({ model, platform, sandbox, tools: true, contextWindow: 1_050_000 }, prefix, env)
  for (const mode of modes) {
    const win = config('win32', mode)
    assert.equal(win.match(/^\[windows\]$/gmu)?.length, 1)
    assert.match(win, /^\[windows\]\nsandbox = "unelevated"\n\[/mu)
    assert.match(win, /^\[sandbox_workspace_write\]\nnetwork_access = false$/mu)
    assert.ok(win.includes('PATH = ' + JSON.stringify(node)))
    assert.ok(win.includes('SystemRoot = ' + JSON.stringify(env.SystemRoot)))
    assert.doesNotMatch(win, /^sandbox_mode\s*=/mu)
    const unix = config('linux', mode)
    assert.equal(unix, config('darwin', mode))
    assert.doesNotMatch(unix, /^\[windows\]|^sandbox\s*=|^USERPROFILE\s*=|^SystemRoot\s*=/mu)
    assert.match(unix, /^PATH = "\/usr\/bin"$/mu)
    assert.equal(config(undefined, mode), config(process.platform, mode))
  }
})

async function openTestThread(t, mode, { binary, platform = 'win32' } = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'codex-windows-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const services = {
    approval: { request: () => 'rejected' },
    permissionPresets: { current: () => mode, resolve: () => ({ sandbox: mode, approval: mode === 'danger-full-access' ? 'never' : 'ask' }) },
  }
  const { sandbox } = codexAccess({ session: { id: 'test' } }, 'test', (_, name) => services[name])
  assert.equal(sandbox, mode)
  return openCodexSession({
    model, cwd, sandbox, tools: true, apiKey: 'fixture-only', effort: 'xhigh', serviceTier: 'default',
    ...(binary ? { binary, contextWindow: 1_050_000 } : { binary: process.execPath, platform, contextWindow: 272_000 }),
    signal: AbortSignal.timeout(30_000),
  }, (program, args, options) => {
    if (!binary) return spawn(program, [fixture, ...args], { ...options, env: { ...options.env, FAKE_CODEX_WINDOWS: '1' } })
    // Native check stops at thread/start. Keep even catalog requests local.
    const file = join(options.cwd, 'config.toml')
    const config = readFileSync(file, 'utf8').replaceAll(DEFAULT_API_HOST, 'http://127.0.0.1:1')
    assert.equal(config.includes('[windows]\nsandbox = "unelevated"'), process.platform === 'win32')
    writeFileSync(file, config)
    return spawn(program, args, options)
  })
}

for (const mode of modes) {
  test('Windows Codex thread/start honors the DSH preset ' + mode, async t => {
    const session = await openTestThread(t, mode)
    await session.close()
  })

  const binary = process.env.PACKYCODE_TEST_CODEX_BIN
  if (binary) test('native Codex thread/start on ' + process.platform + ' honors ' + mode, async t => {
    const session = await openTestThread(t, mode, { binary })
    await session.close()
  })
}

test('Windows Codex rejects a read-only downgrade of workspace-write before starting a turn', async t => {
  // Reproduce the old configuration without the Windows table.
  await assert.rejects(openTestThread(t, 'workspace-write', { platform: 'linux' }), /did not apply the requested model, provider, effort or permissions/)
})
