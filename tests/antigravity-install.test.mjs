import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'

import { antigravityInstallPath, locateAntigravity } from '../src/antigravity-binary.js'
import { createAntigravityCliRpc } from '../src/antigravity-cli-rpc.js'
import { antigravityPlatform, createAntigravityCliManager } from '../src/antigravity-install.js'

const manifestRoot = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/'
const payloadRoot = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/'
const version = '1.5.25'
const bytes = Buffer.from(version)
const sha512 = data => createHash('sha512').update(data).digest('hex')
const manifest = { version, sha512: sha512(bytes), url: payloadRoot + 'fixture/agy' }

async function fixture(t, overrides = {}) {
  const home = await mkdtemp(join(tmpdir(), 'packy-agy-install-test-'))
  const env = { PATH: '', LOCALAPPDATA: join(home, 'local') }
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push(url)
    assert.equal(init.redirect, 'error')
    assert.ok(init.signal instanceof AbortSignal)
    assert.equal(new Headers(init.headers).has('authorization'), false)
    if (url.startsWith(manifestRoot)) return Response.json(overrides.manifest ?? manifest)
    if (!url.startsWith(payloadRoot)) assert.fail('A payload must come from the official origin.')
    return overrides.download ? overrides.download(init.signal) : new Response(bytes)
  }
  const manager = createAntigravityCliManager({
    home, env, fetchImpl, platform: process.platform, arch: 'x64', musl: false,
    versionOf: async path => (await readFile(path, 'utf8')).trim() || undefined,
    execUpdate: overrides.execUpdate,
  })
  const target = antigravityInstallPath({ home, env })
  t.after(async () => { await manager.close(); await rm(home, { recursive: true, force: true }) })
  return { manager, target, calls, home, env }
}

test('release and target selection use Google platform names and the path ACP will execute', () => {
  for (const [platform, arch, musl, name] of [
    ['darwin', 'arm64', false, 'darwin_arm64'], ['darwin', 'x64', false, 'darwin_amd64'],
    ['win32', 'arm64', false, 'windows_arm64'], ['win32', 'x64', false, 'windows_amd64'],
    ['linux', 'x64', false, 'linux_amd64'], ['linux', 'arm64', true, 'linux_arm64_musl'],
    ['freebsd', 'x64', false, undefined], ['linux', 'ia32', false, undefined],
  ]) assert.equal(antigravityPlatform(platform, arch, musl), name)
  assert.equal(antigravityInstallPath({ platform: 'win32', home: 'C:\\Users\\u', env: { LOCALAPPDATA: 'D:\\Local' } }), 'D:\\Local\\agy\\bin\\agy.exe')
})

test('status is local; a single shared install verifies the binary and exposes its usable version', async t => {
  const gate = Promise.withResolvers()
  const f = await fixture(t, { download: async () => { await gate.promise; return new Response(bytes) } })
  const rpc = createAntigravityCliRpc(f.manager)
  assert.deepEqual(await rpc('status'), { ok: true, value: { installed: false, supported: true, install: { state: 'idle' } } })
  assert.deepEqual(f.calls, [])
  assert.deepEqual(await rpc('latest', { force: true }), { ok: true, value: { version } })
  const started = await rpc('install', { url: 'https://example.invalid/payload', path: 'ignored' })
  assert.equal(started.value.install.state, 'running')
  const job = f.manager.install()
  assert.equal(f.manager.install(), job)
  assert.equal((await f.manager.status()).install.state, 'running')
  gate.resolve()
  await job
  assert.deepEqual(await rpc('status'), { ok: true, value: { installed: true, supported: true, version, path: f.target, install: { state: 'succeeded' } } })
  assert.equal(locateAntigravity({ home: f.home, env: f.env }), f.target)
  await f.manager.install()
  assert.equal(f.calls.length, 2, 'existing installs are left alone and the manifest was shared')
  assert.deepEqual(await readdir(dirname(f.target)), [basename(f.target)])
})

test('the CLI channel only serves management methods and keeps unexpected host errors private', async () => {
  const fail = () => { throw new Error('private fixture detail') }
  const rpc = createAntigravityCliRpc({ status: fail, latest: fail, install: fail, update: fail })
  for (const method of ['status', 'latest', 'install', 'update']) {
    const reply = await rpc(method)
    assert.deepEqual(reply, { ok: false, error: { code: 'antigravity-cli/request-failed', message: 'Antigravity CLI management request failed', details: {} } })
  }
  for (const method of ['keys/add', 'hosts/update', 'close', '__proto__']) {
    assert.equal((await rpc(method)).error.code, 'antigravity-cli/unknown-method')
  }
})

test('update runs the detected agy on the host and verifies the result through the same channel', async t => {
  const started = Promise.withResolvers(), finish = Promise.withResolvers()
  const commands = []
  const f = await fixture(t, { execUpdate: async (binary, args, options) => {
    commands.push({ binary, args, options })
    await writeFile(binary, '')
    started.resolve()
    await finish.promise
    await writeFile(binary, version)
  } })
  const bin = join(f.home, 'custom bin')
  f.env.PATH = bin
  const binary = join(bin, basename(f.target))
  await mkdir(bin)
  await writeFile(binary, '1.5.9')
  const rpc = createAntigravityCliRpc(f.manager)
  const reply = await rpc('update', { path: f.target, args: ['install'], url: 'ignored' })
  const job = f.manager.update()
  try {
    assert.deepEqual(reply.value.install, { state: 'running', action: 'update' })
    await Promise.race([started.promise, job.then(() => assert.fail('The updater did not start'))])
    assert.equal((await f.manager.status()).version, '1.5.9', 'polls do not probe a binary being replaced')
    assert.equal(f.manager.install(), job)
    assert.equal(f.manager.update(), job)
  } finally { finish.resolve() }
  await job
  assert.equal(commands.length, 1)
  const [{ binary: command, args, options }] = commands
  assert.equal(command, binary)
  assert.deepEqual(args, ['update'])
  assert.equal(options.env.HOME, options.cwd)
  assert.ok(options.cwd.startsWith(join(f.home, '.dsh')))
  assert.ok(!Object.keys(options.env).some(key => /API_KEY|TOKEN/iu.test(key)))
  assert.ok(options.signal instanceof AbortSignal && options.timeout > 0)
  assert.deepEqual((await rpc('status')).value, {
    installed: true, supported: true, path: binary, version,
    install: { state: 'succeeded', action: 'update', from: '1.5.9', to: version },
  })
  await assert.rejects(access(f.target), { code: 'ENOENT' })
})

test('update requires a readable installation and a newer official release', async t => {
  let commands = 0
  const f = await fixture(t, { execUpdate: async () => { commands++ } })
  await f.manager.update()
  assert.equal((await f.manager.status()).install.code, 'not-installed')
  await mkdir(dirname(f.target), { recursive: true })
  await writeFile(f.target, '')
  await f.manager.update()
  assert.equal((await f.manager.status()).install.code, 'existing')
  assert.deepEqual(f.calls, [])
  for (const current of [version, version + '+local', '1.10.0']) {
    await writeFile(f.target, current)
    await f.manager.update()
    assert.deepEqual((await f.manager.status()).install, { state: 'succeeded', action: 'update', from: current, to: current })
    assert.equal(await readFile(f.target, 'utf8'), current)
  }
  assert.equal(commands, 0)
})

test('an update can be retried after a command failure, unchanged version or unverified executable', async t => {
  let attempt = 0
  const f = await fixture(t, { execUpdate: async binary => {
    attempt++
    if (attempt === 1) throw new Error('private updater output')
    if (attempt === 2) return
    await writeFile(binary, attempt === 3 ? '' : version)
  } })
  await mkdir(dirname(f.target), { recursive: true })
  await writeFile(f.target, '1.5.9')
  for (const code of ['failed', 'not-updated', 'update-unverified']) {
    await f.manager.update()
    const result = await f.manager.status()
    assert.deepEqual(result.install, { state: 'failed', action: 'update', code })
    assert.equal(result.version, code === 'update-unverified' ? undefined : '1.5.9')
  }
  await writeFile(f.target, '1.5.9')
  await f.manager.update()
  assert.equal((await f.manager.status()).version, version)
  assert.equal((await f.manager.status()).install.state, 'succeeded')
})

test('native updater diagnostics expose only a classified failure to settings', async t => {
  let failure
  const f = await fixture(t, { execUpdate: async () => { throw failure } })
  await mkdir(dirname(f.target), { recursive: true })
  await writeFile(f.target, '1.5.9')
  const rpc = createAntigravityCliRpc(f.manager)
  for (const [properties, code] of [
    [{ killed: true }, 'timeout'],
    [{ stderr: 'Network failure downloading release package: private host detail' }, 'network'],
    [{ code: 'EACCES' }, 'permission'],
  ]) {
    failure = Object.assign(new Error('private fixture detail'), properties)
    await f.manager.update()
    assert.deepEqual((await rpc('status')).value.install, { state: 'failed', action: 'update', code })
  }
})

test('invalid manifests, changed payloads and version mismatches cannot install a binary', async t => {
  for (const [name, item, expected] of [
    ['untrusted origin', { ...manifest, url: 'https://example.invalid/payload' }, 'manifest'],
    ['wrong digest', { ...manifest, sha512: 'a'.repeat(128) }, 'integrity'],
    ['wrong version', { ...manifest, version: '2.0.0' }, 'version'],
  ]) {
    const f = await fixture(t, { manifest: item })
    await f.manager.install()
    assert.deepEqual((await f.manager.status()).install, { state: 'failed', code: expected }, name)
    await assert.rejects(access(f.target))
  }
})

test('a competing installer wins without being overwritten; an unreadable existing version can be rechecked', async t => {
  const started = Promise.withResolvers(), finish = Promise.withResolvers()
  const f = await fixture(t, { download: async () => { started.resolve(); await finish.promise; return new Response(bytes) } })
  const job = f.manager.install()
  await started.promise
  await writeFile(f.target, '1.8.0', { mode: 0o755 })
  finish.resolve()
  await job
  assert.equal((await f.manager.status()).version, '1.8.0')
  assert.equal(await readFile(f.target, 'utf8'), '1.8.0')
  await writeFile(f.target, '')
  await f.manager.install()
  assert.deepEqual((await f.manager.status()).install, { state: 'failed', code: 'existing' })
  assert.equal(await readFile(f.target, 'utf8'), '')
  await writeFile(f.target, '1.8.1')
  assert.equal((await f.manager.status()).version, '1.8.1')
})

test('a failed download can be retried, and disposing a download leaves no partial executable', async t => {
  let requests = 0
  const f = await fixture(t, { download: async () => ++requests === 1 ? new Response(null, { status: 503 }) : new Response(bytes) })
  await f.manager.install()
  assert.deepEqual((await f.manager.status()).install, { state: 'failed', code: 'network' })
  await f.manager.install()
  assert.equal((await f.manager.status()).version, version)
  const started = Promise.withResolvers()
  const other = await fixture(t, { download: signal => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })
    started.resolve()
  }) })
  const job = other.manager.install()
  await started.promise
  await other.manager.close()
  await job
  assert.equal((await other.manager.status()).installed, false)
  assert.deepEqual(await readdir(dirname(other.target)), [])
})

test('a verified Unix archive is extracted and its actual agy --version is shown', { skip: process.platform === 'win32' }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'packy-agy-tar-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const build = join(home, 'src')
  await mkdir(build)
  await writeFile(join(build, 'antigravity'), '#!/bin/sh\n[ "$1" = "--version" ] && echo 1.5.25\n')
  const archive = execFileSync('tar', ['-czf', '-', '-C', build, 'antigravity'])
  const release = { version, url: payloadRoot + 'fixture/cli.tar.gz', sha512: sha512(archive) }
  const manager = createAntigravityCliManager({ home, env: { PATH: '' }, fetchImpl: async url => url === release.url ? new Response(archive) : Response.json(release) })
  t.after(() => manager.close())
  await manager.install()
  const found = await manager.status()
  assert.deepEqual(found.install, { state: 'succeeded' })
  assert.equal(found.version, version)
  assert.equal(found.path, join(home, '.local', 'bin', 'agy'))
})
