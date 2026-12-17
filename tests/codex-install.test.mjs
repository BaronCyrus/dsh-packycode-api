import assert from 'node:assert/strict'
import test from 'node:test'
import { codexConfiguredPath, createCodexCliManager, parseCodexVersion, CODEX_NPM_LATEST_URL } from '../src/codex-install.js'
import { createPackyCodeRpc } from '../src/rpc.js'
import { createCliLatestReader } from '../src/cli-npm.js'

const installed = '/tools/bin/codex'
const entry = '/tools/lib/node_modules/@openai/codex/bin/codex.js'
const npm = '/tools/bin/npm'
const stored = 'sk-manager-test-only'

function fixture(t, { before = '0.162.0', method = 'npm', prefix = '/tools', custom = '', missingNpm = false } = {}) {
  let pin = custom
  const state = { version: before, now: 0, executions: [], writes: [] }
  const files = new Set([...(missingNpm ? [] : [npm]), '/opt/homebrew/bin/brew', '/opt/codex path/codex'])
  if (before !== null) files.add(installed)
  const cli = createCodexCliManager({
    explicitPath: () => pin, home: '/home/demo', platform: 'darwin', exists: file => files.has(file),
    realpath: file => file !== installed ? file : method === 'npm' ? entry
      : method === 'brew' ? '/opt/homebrew/Caskroom/codex/0.162.0/codex-aarch64-apple-darwin' : installed,
    env: { PATH: '/tools/bin', OPENAI_API_KEY: stored, PACKY_CODE_API_KEY: stored,
      DSH_CODEX_PROVIDER_TOKEN: stored, NODE_OPTIONS: '--import=untrusted', CODEX_HOME: '/personal' },
    latestReader: { read: async () => '0.178.0' },
    now: () => state.now,
    async run(program, args, options) {
      state.executions.push([program, args])
      assert.notEqual(options.cwd, '/home/demo')
      assert.notEqual(options.env.CODEX_HOME, '/personal')
      assert.equal(JSON.stringify(options).includes(stored), false)
      assert.equal(options.env.NODE_OPTIONS, undefined)
      assert.equal(options.shell, undefined)
      if (args[0] === 'prefix') return { stdout: prefix }
      if (args[0] === '--version') return { stdout: state.invalid ? 'not codex' : 'codex-cli ' + state.version + '\n' }
      if (args[0] === 'app-server') return { stdout: state.incompatible ? 'help' : 'app-server --listen stdio://' }
      if (state.fault) throw Object.assign(Error(stored), { stderr: 'EACCES ' + stored })
      if (!state.unchanged) state.version = '0.178.0'
      files.add(installed)
      return { stdout: stored }
    },
  })
  const write = async patch => { state.writes.push(patch); pin = patch.codexCliPath }
  t.after(cli.close)
  return { cli, state, write, files }
}

test('Codex detection requires an absolute executable and verifies the app-server capability', async t => {
  assert.equal(parseCodexVersion('codex-cli 0.178.0'), '0.178.0')
  assert.equal(parseCodexVersion('other 0.178.0'), undefined)
  assert.equal(codexConfiguredPath('C:\\Users\\A B\\codex.cmd', 'win32'), 'C:\\Users\\A B\\node_modules\\@openai\\codex\\bin\\codex.js')
  for (const value of ['relative/codex', '/tmp/sh', '/bin/codex --version', '/tmp/codex\n', '/tmp/sk-fake-secret/codex', null]) {
    assert.equal(codexConfiguredPath(value, 'darwin'), undefined)
  }
  const { cli, state } = fixture(t)
  await Promise.all([cli.detect(), cli.detect()])
  assert.equal(state.executions.length, 2)
  assert.deepEqual(await cli.binary(), { path: installed, version: '0.162.0' })
  assert.equal((await cli.status()).source, 'npm')
  assert.equal(state.executions.length, 2)
  state.incompatible = true
  assert.equal((await cli.status({ force: true })).issue, 'unsupported')
  await assert.rejects(cli.binary(), /Codex CLI/)
})

test('the selected Codex path is verified before saving and a stale explicit pin never falls back', async t => {
  const { cli, state, write, files } = fixture(t)
  const initial = cli.revision()
  await assert.rejects(cli.setPath('codex', write))
  await assert.rejects(cli.setPath('/not-there/codex', write))
  assert.equal(state.writes.length, 0)
  const custom = '/opt/codex path/codex'
  await cli.setPath(custom, write)
  assert.notEqual(initial, cli.revision())
  assert.equal((await cli.binary()).path, custom)
  files.delete(custom)
  await assert.rejects(cli.binary(), /Codex CLI/)
  assert.equal((await cli.status()).issue, 'missing-path')
  await cli.setPath('', write)
  assert.equal((await cli.binary()).path, installed)
  assert.deepEqual(state.writes, [{ codexCliPath: custom }, { codexCliPath: '' }])
})

for (const method of ['npm', 'brew', 'native']) test('updates the active ' + method + ' Codex and verifies the new installation', async t => {
  const { cli, state } = fixture(t, { method })
  const rpc = createPackyCodeRpc({ codex: cli })
  const result = await rpc('codex-cli/update', { command: 'untrusted', args: ['--userconfig'], path: '/bad' })
  assert.equal(result.value.install.state, 'running')
  cli.install()
  cli.update()
  await cli.settled()
  const status = await rpc('codex-cli/status')
  assert.equal(status.value.version, '0.178.0')
  assert.equal(status.value.install.from, '0.162.0')
  assert.equal(status.value.install.state, 'succeeded')
  const actions = state.executions.filter(([, args]) => ['install', 'upgrade', 'update'].includes(args[0]))
  const command = {
    npm: [npm, ['install', '-g', '@openai/codex@latest', '--include=optional', '--ignore-scripts']],
    brew: ['/opt/homebrew/bin/brew', ['upgrade', '--cask', 'codex']],
    native: [installed, ['update']],
  }
  assert.deepEqual(actions, [command[method]])
  assert.ok(!JSON.stringify(status).includes(stored))
  assert.equal((await rpc('codex-cli/latest')).value.version, '0.178.0')
})

test('fresh install is single-flight and verifies a previously absent CLI', async t => {
  const { cli, state } = fixture(t, { before: null })
  assert.equal((await cli.status()).installed, false)
  cli.install()
  cli.install()
  await cli.settled()
  assert.equal((await cli.status()).install.state, 'succeeded')
  assert.equal(state.executions.filter(([, args]) => args[0] === 'install').length, 1)
})

test('no silent prefix change, stale version, leaked stderr or fallback install on management failures', async t => {
  for (const code of ['different-prefix', 'not-updated', 'permission', 'npm-missing']) {
    const { state, cli } = fixture(t, { prefix: code === 'different-prefix' ? '/elsewhere' : '/tools', missingNpm: code === 'npm-missing' })
    state.fault = code === 'permission'
    state.unchanged = code === 'not-updated'
    cli.update()
    await cli.settled()
    const status = await cli.status()
    assert.equal(status.install.code, code)
    assert.ok(!JSON.stringify(status).includes(stored))
    if (code === 'different-prefix') assert.ok(!state.executions.some(([, args]) => args[0] === 'install'))
  }
})

test('latest CLI metadata is bounded and cached, and a malformed registry answer stays hidden', async () => {
  let reads = 0
  const reader = createCliLatestReader({ url: CODEX_NPM_LATEST_URL, fetchImpl: async (url, init) => {
    assert.equal(url, 'https://registry.npmjs.org/@openai/codex/latest')
    assert.equal(init.redirect, 'error')
    assert.ok(init.signal)
    return Response.json({ version: ++reads === 1 ? '0.178.0' : stored })
  } })
  assert.equal(await reader.read(), '0.178.0')
  assert.equal(await reader.read(), '0.178.0')
  assert.equal(await reader.read({ force: true }), undefined)
  assert.equal(reads, 2)
})
