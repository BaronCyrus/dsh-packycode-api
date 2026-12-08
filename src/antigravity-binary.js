/** Local binary discovery and process environment shared by agy management and ACP. */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { pathFor, searchPath } from './locate.js'

/** Google's default per-user binary location, also used by the settings installer. */
export function antigravityInstallPath({ platform = process.platform, home = homedir(), env = process.env } = {}) {
  const path = pathFor(platform)
  return platform === 'win32'
    ? path.join(env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'agy', 'bin', 'agy.exe')
    : path.join(home, '.local', 'bin', 'agy')
}

/** The native install locations also work when DSH starts outside a login shell. */
export function locateAntigravity({ platform = process.platform, home = homedir(), env = process.env, exists = existsSync } = {}) {
  const path = pathFor(platform)
  const name = platform === 'win32' ? 'agy.exe' : 'agy'
  const installed = antigravityInstallPath({ platform, home, env })
  if (exists(installed)) return installed
  const found = searchPath([name], { platform, env, exists })
  return found && path.isAbsolute(found) ? found : undefined
}

export function isolatedAntigravityEnvironment(directory) {
  const env = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (/^(path|systemroot|windir|comspec|pathext|lang|lc_all|https?_proxy|all_proxy|no_proxy)$/iu.test(name)) env[name] = value
  }
  return {
    ...env, HOME: directory, USERPROFILE: directory, AGY_CLI_DISABLE_AUTO_UPDATE: 'true', APPDATA: join(directory, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(directory, 'AppData', 'Local'), XDG_CONFIG_HOME: join(directory, '.config'),
    XDG_DATA_HOME: join(directory, '.local', 'share'), XDG_CACHE_HOME: join(directory, '.cache'),
    ...(process.platform === 'win32' ? {} : { SHELL: '/bin/sh' }),
  }
}
