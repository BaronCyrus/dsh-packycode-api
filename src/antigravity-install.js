/** Host-only installation of the official agy release used by the ACP route. */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, createWriteStream } from 'node:fs'
import { chmod, copyFile, link, lstat, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'

import { antigravityInstallPath, isolatedAntigravityEnvironment, locateAntigravity } from './antigravity-acp.js'
import { createCachedRead } from './cached-read.js'
import { parseSemver } from './plugin-version.js'
import { ambientFetch, boundedFetch } from './request.js'

const run = promisify(execFile)
// The manifest service and archive member used by Google's official install.sh / install.ps1.
const MANIFEST_ROOT = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/'
const PAYLOAD_ROOT = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/'
const releaseError = code => Object.assign(new Error('Antigravity installation failed'), { installCode: code })
const versionString = value => typeof value === 'string' && value.length <= 80 && parseSemver(value) ? value.trim() : undefined

export function antigravityPlatform(platform, arch, musl) {
  const os = { win32: 'windows', darwin: 'darwin', linux: 'linux', android: 'android' }[platform]
  const cpu = { x64: 'amd64', arm64: 'arm64' }[arch]
  if (!os || !cpu) return undefined
  return `${os}_${cpu}${platform === 'linux' && musl ? '_musl' : ''}`
}

async function readVersion(path, signal) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-agy-version-'))
  try {
    const { stdout, stderr } = await run(path, ['--version'], {
      cwd: home, env: isolatedAntigravityEnvironment(home), windowsHide: true,
      timeout: 8000, killSignal: 'SIGKILL', maxBuffer: 4096, signal,
    })
    const output = (stdout.trim() || stderr.trim()).replace(/^(?:(?:Antigravity CLI|agy)\s+(?:version\s+)?)?\s*v?(?=\d)/iu, '')
    return versionString(output)
  } catch {
    return undefined
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

function failureCode(error) {
  if (error?.installCode) return error.installCode
  if (['EACCES', 'EPERM', 'EROFS'].includes(error?.code)) return 'permission'
  if (error?.code === 'ENOSPC') return 'space'
  return 'failed'
}

export function createAntigravityCliManager({
  platform = process.platform, arch = process.arch, home, env = process.env, musl,
  fetchImpl = ambientFetch, versionOf = readVersion,
} = {}) {
  const location = { platform, home, env }
  const target = antigravityInstallPath(location)
  const supported = Boolean(antigravityPlatform(platform, arch, false))
  const lifetime = new AbortController()
  const { signal } = lifetime
  let job
  let state = { state: 'idle' }

  const fetchRelease = async (url, timeoutMs) => {
    try {
      const response = await boundedFetch(url, {}, { fetchImpl, timeoutMs, signal })
      if (response.ok) return response
      await response.body?.cancel()
    } catch { /* Neither the response body nor host diagnostics reach the browser. */ }
    throw releaseError('network')
  }

  const manifest = createCachedRead(async () => {
    if (!supported) throw releaseError('unsupported')
    const release = antigravityPlatform(platform, arch, musl ?? (platform === 'linux' && !process.report.getReport().header.glibcVersionRuntime))
    const response = await fetchRelease(MANIFEST_ROOT + release + '.json', 15_000)
    const item = await response.json().catch(() => undefined)
    const version = versionString(item?.version)
    if (!version || typeof item.url !== 'string' || typeof item.sha512 !== 'string' || !/^[a-f0-9]{128}$/iu.test(item.sha512)) throw releaseError('manifest')
    const url = URL.parse(item.url)
    if (!url?.href.startsWith(PAYLOAD_ROOT) || url.username || url.password) throw releaseError('manifest')
    return { version, url: url.href, sha512: item.sha512.toLowerCase(), fetchedAt: Date.now() }
  }, { ttlMs: 10 * 60_000 })

  const detect = async () => {
    const path = locateAntigravity(location)
    if (!path) return { installed: false }
    const version = await versionOf(path, signal)
    return { installed: true, path, ...(version ? { version } : {}) }
  }

  const install = async () => {
    const existing = await detect()
    if (existing.installed) {
      if (existing.version) return
      throw releaseError('existing')
    }
    const item = await manifest.read({ signal })
    const parent = dirname(target)
    await mkdir(parent, { recursive: true })
    // Stage on the destination volume. A hard link makes only a complete binary
    // visible and cannot replace a CLI another profile or installer just installed.
    const stage = await mkdtemp(join(parent, '.dsh-agy-'))
    try {
      const archive = new URL(item.url).pathname.endsWith('.tar.gz')
      const binary = join(stage, platform === 'win32' ? 'agy.exe' : 'antigravity')
      const payload = archive ? join(stage, 'release.tar.gz') : binary
      const response = await fetchRelease(item.url, 10 * 60_000)
      if (!response.body) throw releaseError('network')
      const hash = createHash('sha512')
      const digest = new Transform({ transform(chunk, _encoding, next) { hash.update(chunk); next(null, chunk) } })
      await pipeline(Readable.fromWeb(response.body), digest, createWriteStream(payload, { flags: 'wx', mode: 0o600 }), { signal })
      if (hash.digest('hex') !== item.sha512) throw releaseError('integrity')
      if (archive) {
        try {
          await run('tar', ['-xzf', payload, '-C', stage, 'antigravity'], {
            cwd: stage, env: { ...isolatedAntigravityEnvironment(stage), PATH: '/usr/bin:/bin' },
            timeout: 120_000, maxBuffer: 8192, windowsHide: true, signal,
          })
        } catch { throw releaseError('archive') }
      }
      if (!(await lstat(binary)).isFile()) throw releaseError('archive')
      await chmod(binary, 0o755)
      if (await versionOf(binary, signal) !== item.version) throw releaseError('version')
      signal.throwIfAborted()
      try {
        try { await link(binary, target) } catch (error) {
          if (!['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM'].includes(error?.code)) throw error
          // FAT and some network homes lack hard links. Copy with exclusive
          // creation so a manual installation still takes precedence.
          await copyFile(binary, target, constants.COPYFILE_EXCL)
        }
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error
        if (!(await detect()).version) throw releaseError('existing')
      }
    } finally {
      await rm(stage, { recursive: true, force: true, maxRetries: 3 })
    }
  }

  return {
    async status() {
      const before = state
      let local = await detect()
      if (!local.installed && before !== state && state.state === 'succeeded') local = await detect()
      return { ...local, supported, install: { ...state } }
    },
    async latest({ force = false } = {}) {
      try { return { version: (await manifest.read({ force, signal })).version } } catch { return {} }
    },
    install() {
      if (job) return job
      state = { state: 'running' }
      job = install().then(() => { state = { state: 'succeeded' } }, error => {
        manifest.invalidate()
        state = { state: 'failed', code: failureCode(error) }
      }).finally(() => { job = undefined })
      return job
    },
    close() { lifetime.abort(); return job },
  }
}
