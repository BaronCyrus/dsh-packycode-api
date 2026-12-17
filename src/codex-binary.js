/** Locate the same Codex installation for status checks and chat. */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { nvmBinDirs, pathFor, pathKey, searchPath, withProgramDirOnPath } from './locate.js'

export const CODEX_TOKEN_VARIABLE = 'DSH_CODEX_PROVIDER_TOKEN'

/** On Windows use the npm package entry point directly, never cmd.exe. */
export function locateCodex({ platform = process.platform, env = process.env, home = homedir(), exists = existsSync } = {}) {
  const path = pathFor(platform)
  const windows = platform === 'win32'
  const names = windows ? ['codex.exe', 'node_modules/@openai/codex/bin/codex.js'] : ['codex']
  const dirs = windows
    ? [path.join(env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'npm'), path.join(home, '.local', 'bin')]
    : [path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', ...nvmBinDirs({ home, env })]
  const found = searchPath(names, { platform, env, exists: name => path.isAbsolute(name) && exists(name) })
  return found ?? dirs.flatMap(dir => names.map(name => path.join(dir, name))).find(name => path.isAbsolute(name) && exists(name))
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
