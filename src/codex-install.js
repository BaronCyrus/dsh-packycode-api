/** Host-only management of the official CLI used by the Codex app-server route. */
import { execFile } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { createCliLatestReader, locateNpm } from './cli-npm.js'
import { CODEX_NPM_ENTRY, codexEnvironment, codexExecutable, locateCodexEntry } from './codex-binary.js'
import { pathFor } from './locate.js'
import { compareSemver, parseSemver } from './semver.js'

const execute = promisify(execFile)
export const CODEX_NPM_LATEST_URL = 'https://registry.npmjs.org/@openai/codex/latest'
const INSTALL = ['install', '-g', '@openai/codex@latest', '--include=optional', '--ignore-scripts']
const COMMANDS = { npm: 'npm ' + INSTALL.join(' '), brew: 'brew upgrade --cask codex', native: 'codex update' }
const TTL = 5 * 60_000
const problem = code => Object.assign(new Error('Codex CLI management failed'), { managementCode: code })

export function parseCodexVersion(value) {
  const match = /^codex-cli\s+(\S{1,64})$/u.exec(String(value ?? '').trim())
  return match && parseSemver(match[1]) ? match[1] : undefined
}

/** Never interpret a setting as a command line or run a Windows command shim in a shell. */
export function codexConfiguredPath(value, platform = process.platform) {
  const path = pathFor(platform)
  if (typeof value !== 'string' || /[\x00-\x1f\x7f]|sk-[\w-]{8,}|bearer\s/iu.test(value) || value.length > 4096) return
  const file = value.trim()
  if (!file) return ''
  if (!path.isAbsolute(file) || (platform === 'win32' && !/^[a-z]:[\\/]/iu.test(file))) return
  if (platform === 'win32' && /^codex\.cmd$/iu.test(path.basename(file))) {
    return path.join(path.dirname(file), 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
  }
  if (CODEX_NPM_ENTRY.test(file) || /^codex(?:-(?:aarch64|x86_64)-(?:apple-darwin|unknown-linux-(?:musl|gnu)|pc-windows-msvc))?(?:\.exe)?$/iu.test(path.basename(file))) return file
}

function failureCode(error) {
  if (error?.managementCode) return error.managementCode
  const detail = String(error?.code) + ' ' + (error?.stderr ?? '')
  if (error?.killed || error?.code === 'ETIMEDOUT') return 'timeout'
  if (/EACCES|EPERM|EROFS|permission denied/iu.test(detail)) return 'permission'
  if (/ENOTFOUND|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|network/iu.test(detail)) return 'network'
  return 'failed'
}

/** Detect locally without fetching a catalog or exposing the interactive Codex home. */
export function createCodexCliManager({
  explicitPath = () => '', platform = process.platform, arch = process.arch, env = process.env, home = homedir(),
  exists = existsSync, realpath = realpathSync, run = execute, now = Date.now,
  latestReader = createCliLatestReader({ url: CODEX_NPM_LATEST_URL }),
} = {}) {
  const path = pathFor(platform)
  const location = { platform, arch, home, env, exists, realpath }
  const lifetime = new AbortController()
  let detection, inFlight, job, saving = false, revision = 0
  let installation = { state: 'idle' }
  const configured = () => codexConfiguredPath(explicitPath() ?? '', platform)
  const resolve = file => { try { return realpath(file) } catch { return file } }
  function source(file) {
    const target = resolve(file)
    if (CODEX_NPM_ENTRY.test(file) || CODEX_NPM_ENTRY.test(target)) return 'npm'
    if (platform === 'darwin' && target.includes('/Caskroom/codex/')) return 'brew'
    return 'native'
  }
  // Management never runs with a conversation credential or in the project.
  async function command(program, args, management = false) {
    if (!program || !path.isAbsolute(program)) throw problem('missing')
    const dir = await mkdtemp(join(tmpdir(), 'dsh-codex-manage-'))
    try {
      const childEnv = codexEnvironment(dir, program, undefined, env)
      if (management) {
        // Global package managers need the user's prefix and cache, not a throwaway prefix.
        childEnv.HOME = childEnv.USERPROFILE = home
        for (const [key, value] of Object.entries(env)) {
          if (/^(appdata|localappdata|npm_config_prefix|npm_config_registry|npm_config_cache|tmp|temp|tmpdir)$/iu.test(key)) childEnv[key] = value
        }
      }
      const js = /\.js$/iu.test(program)
      if (js) childEnv.ELECTRON_RUN_AS_NODE = '1'
      return await run(js ? process.execPath : program, js ? [program, ...args] : args, {
        cwd: dir, env: childEnv, windowsHide: true, timeout: management && !args.includes('prefix') ? 900_000 : 10_000,
        signal: lifetime.signal, maxBuffer: 256 * 1024, killSignal: 'SIGKILL',
      })
    } finally { await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {}) }
  }
  function npm(beside) {
    const name = platform === 'win32' ? 'npm.cmd' : 'npm'
    const sibling = beside && path.join(path.dirname(beside), name)
    const file = sibling && exists(sibling) ? sibling : locateNpm(location)
    if (!file || !path.isAbsolute(file)) throw problem('npm-missing')
    if (platform !== 'win32') return file
    const cli = path.join(path.dirname(file), 'node_modules', 'npm', 'bin', 'npm-cli.js')
    if (!exists(cli)) throw problem('npm-missing')
    return cli
  }
  async function npmBinary(program) {
    const { stdout } = await command(program, ['prefix', '-g'], true)
    const prefix = stdout.trim().split(/\r?\n/u).at(-1)
    if (!prefix || !path.isAbsolute(prefix)) return
    return platform === 'win32'
      ? path.join(prefix, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
      : path.join(prefix, 'bin', 'codex')
  }
  async function probe(pin) {
    if (pin === undefined) return { installed: false, issue: 'invalid-path' }
    let entry = pin || locateCodexEntry(location)
    if (!entry && !pin) {
      try { entry = await npmBinary(npm()) } catch { /* absent npm or prefix */ }
    }
    if (!entry || !exists(entry)) return { installed: false, ...(pin ? { issue: 'missing-path' } : {}) }
    const file = codexExecutable(entry, location)
    const value = { installed: true, entry, path: file ?? entry, source: source(entry) }
    if (!file) return { ...value, issue: value.source === 'npm' ? 'missing-executable' : 'invalid-path' }
    try {
      const { stdout } = await command(file, ['--version'])
      const version = parseCodexVersion(stdout)
      if (!version) return { ...value, issue: 'broken' }
      const help = await command(file, ['app-server', '--help'])
      if (!/--listen\b/u.test(help.stdout)) return { ...value, version, issue: 'unsupported' }
      return { ...value, version }
    } catch { return { ...value, issue: 'broken' } }
  }
  function detect({ force = false } = {}) {
    const pin = configured()
    if (!force && detection && detection.pin === pin && now() - detection.checkedAt < TTL
      && detection.version && exists(detection.path)
      && (detection.entry === detection.path || exists(detection.entry))) return Promise.resolve(detection)
    if (inFlight?.pin === pin) return inFlight.pending
    const pending = probe(pin).then(value => {
      const result = { ...value, pin, checkedAt: now() }
      if (inFlight?.pending === pending && configured() === pin) {
        if (detection && (detection.path !== result.path || detection.version !== result.version || detection.issue !== result.issue)) revision++
        detection = result
      }
      return result
    }).finally(() => { if (inFlight?.pending === pending) inFlight = undefined })
    inFlight = { pin, pending }
    return pending
  }
  async function runAction(action) {
    const before = await detect({ force: true })
    if (action === 'install' && (before.pin !== '' || before.installed)) throw problem('already-configured')
    if (action === 'update' && !before.path) throw problem('not-installed')
    if (before.source === 'brew') {
      const brew = path.join(resolve(before.path).split('/Caskroom/')[0], 'bin', 'brew')
      if (!exists(brew)) throw problem('brew-missing')
      await command(brew, ['upgrade', '--cask', 'codex'], true)
    } else if (before.source === 'native') {
      await command(before.path, ['update'], true)
    } else {
      const program = npm(before.entry)
      if (before.entry) {
        const target = await npmBinary(program)
        if (!target || path.relative(resolve(target), resolve(before.entry)) !== '') throw problem('different-prefix')
      }
      await command(program, INSTALL, true)
    }
    const after = await detect({ force: true })
    if (!after.version || after.issue) throw problem('unverified')
    if (action === 'update' && !before.issue && before.version && compareSemver(after.version, before.version) !== 1) {
      throw problem('not-updated')
    }
    return { state: 'succeeded', action, ...(before.version ? { from: before.version } : {}), to: after.version }
  }
  function start(action) {
    if (job || saving) return
    installation = { state: 'running', action, startedAt: now() }
    job = runAction(action).catch(async error => {
      if (!lifetime.signal.aborted) await detect({ force: true }).catch(() => {})
      return { state: 'failed', action, code: failureCode(error) }
    }).then(result => { installation = { ...result, finishedAt: now() } }).finally(() => { job = undefined })
  }
  return {
    detect,
    latest: options => latestReader.read(options),
    async status({ force = false } = {}) {
      const value = job ? detection : await detect({ force })
      const pin = configured()
      return {
        installed: value?.installed === true, configuredPath: pin ?? '',
        ...(value?.path ? { path: value.path, source: value.source, updateCommand: COMMANDS[value.source] } : {}),
        ...(value?.issue ? { issue: value.issue } : {}),
        ...(value?.version ? { version: value.version } : {}),
        command: COMMANDS.npm, install: { ...installation },
      }
    },
    async setPath(input, write) {
      const pin = codexConfiguredPath(input, platform)
      if (pin === undefined) throw new Error('PackyCode requires an absolute Codex CLI path')
      if (job || saving) throw new Error('PackyCode Codex CLI management is busy')
      saving = true
      try {
        if (pin) {
          const checked = await probe(pin)
          if (!checked.version || checked.issue) throw new Error('PackyCode could not verify this Codex CLI')
        }
        try { await write({ codexCliPath: pin }) } catch { throw new Error('PackyCode could not save the Codex CLI path') }
        detection = inFlight = undefined
        installation = { state: 'idle' }
        revision++
      } finally { saving = false }
    },
    async binary() {
      if (job) throw new Error('Codex CLI 正在安装或更新，请稍后重试。 / Codex CLI maintenance in progress.')
      const result = await detect()
      if (result.issue === 'missing-executable') throw new Error('npm 安装缺少对应架构的 codex.exe，请在 PackyCode 设置中更新 Codex CLI。 / Update Codex CLI to restore the Windows executable.')
      if (result.pin !== configured() || result.issue || !result.version) throw new Error('找不到可用的 Codex CLI，请在设置 → PackyCode → Codex CLI 安装、更新或检查路径。 / Check the Codex CLI in PackyCode settings.')
      return { path: result.path, version: result.version }
    },
    revision: () => JSON.stringify([configured(), revision]),
    install: () => start('install'),
    update: () => start('update'),
    settled: () => job ?? Promise.resolve(),
    close: () => lifetime.abort(),
  }
}
