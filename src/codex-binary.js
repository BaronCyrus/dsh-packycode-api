/** Locate the same Codex installation for status checks and chat. */
import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { nvmBinDirs, pathFor, pathKey, searchPath, withProgramDirOnPath } from './locate.js'

export const CODEX_TOKEN_VARIABLE = 'DSH_CODEX_PROVIDER_TOKEN'
export const CODEX_NPM_ENTRY = /[\\/]node_modules[\\/]@openai[\\/]codex[\\/]bin[\\/]codex\.js$/iu

/** Keep the npm entry for installation ownership and prefix checks. Never execute a .cmd shim. */
export function locateCodexEntry({ platform = process.platform, env = process.env, home = homedir(), exists = existsSync } = {}) {
  const path = pathFor(platform)
  const windows = platform === 'win32'
  const names = windows ? ['codex.exe', 'node_modules/@openai/codex/bin/codex.js'] : ['codex']
  const dirs = windows
    ? [path.join(env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'npm'), path.join(home, '.local', 'bin')]
    : [path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', ...nvmBinDirs({ home, env })]
  const found = searchPath(names, { platform, env, exists: name => path.isAbsolute(name) && exists(name) })
  return found ?? dirs.flatMap(dir => names.map(name => path.join(dir, name))).find(name => path.isAbsolute(name) && exists(name))
}

/**
 * On Windows the npm launcher spawns a second process without windowsHide.
 * Resolve its platform package inside this install, so DSH owns codex.exe
 * directly. Never search the project, NODE_PATH or another npm prefix.
 */
export function codexExecutable(entry, {
  platform = process.platform, arch = process.arch, exists = existsSync, realpath = realpathSync,
} = {}) {
  if (!entry || platform !== 'win32') return entry
  const path = pathFor(platform)
  if (!CODEX_NPM_ENTRY.test(entry)) return /\.exe$/iu.test(entry) ? entry : undefined
  const cpu = arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'aarch64' : undefined
  if (!cpu || !exists(entry)) return
  let file = entry
  try { file = realpath(entry) } catch { /* keep the selected installation path */ }
  const root = path.dirname(path.dirname(file))
  const dependency = 'codex-win32-' + arch
  // Global npm nests optional packages. A hoisted install places both
  // packages under @openai. Older distributions bundle vendor/ directly.
  const packages = [path.join(root, 'node_modules', '@openai', dependency), path.join(root, '..', dependency), root]
  for (const pkg of packages) {
    const vendor = path.join(pkg, 'vendor', cpu + '-pc-windows-msvc')
    for (const dir of ['bin', 'codex']) {
      const exe = path.join(vendor, dir, 'codex.exe')
      if (exists(exe)) return exe
    }
    // A damaged optional dependency must not pick up another copy.
    if (exists(path.join(pkg, 'package.json'))) return
  }
}

export function locateCodex(options) {
  return codexExecutable(locateCodexEntry(options), options)
}

export function codexEnvironment(home, binary, apiKey, parent = process.env) {
  const env = {}
  for (const [key, value] of Object.entries(parent)) {
    if (/^(path|systemroot|windir|comspec|pathext|lang|lc_all|https?_proxy|all_proxy|no_proxy)$/iu.test(key)) env[key] = value
  }
  return withProgramDirOnPath({
    ...env, HOME: home, USERPROFILE: home, CODEX_HOME: home, ...(apiKey ? { [CODEX_TOKEN_VARIABLE]: apiKey } : {}),
    APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'),
    XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_CACHE_HOME: join(home, '.cache'), ...(process.platform === 'win32' ? {} : { SHELL: '/bin/sh' }),
  }, binary)
}
