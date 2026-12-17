/** Shared npm discovery and bounded public version lookups for the CLI cards. */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { nvmBinDirs, pathFor, searchPath } from './locate.js'
import { parseSemver } from './semver.js'
import { ambientFetch, boundedFetch } from './request.js'

const LATEST_TIMEOUT_MS = 10_000
/** The newest release is read again after this long; the panel's refresh bypasses it. */
const LATEST_TTL_MS = 30 * 60 * 1000
/** An unanswered read is retried sooner, so one network blip does not hide an update for long. */
const LATEST_RETRY_MS = 2 * 60 * 1000

/**
 * Where npm usually lives, in the order tried after PATH.
 * @param options - platform, home, environment, the host's own Node, and a directory reader.
 * @returns absolute candidate paths.
 */
export function npmCandidates({ platform = process.platform, home = homedir(), env = process.env, execPath = process.execPath, readdir } = {}) {
  const path = pathFor(platform)
  const name = platform === 'win32' ? 'npm.cmd' : 'npm'
  const beside = typeof execPath === 'string' && execPath !== '' ? [path.join(path.dirname(execPath), name)] : []
  if (platform === 'win32') {
    return [
      ...beside,
      ...(env.NVM_SYMLINK ? [path.join(env.NVM_SYMLINK, name)] : []),
      path.join(env.ProgramFiles ?? 'C:\\Program Files', 'nodejs', name),
    ]
  }
  return [
    ...beside,
    '/opt/homebrew/bin/npm',
    '/usr/local/bin/npm',
    path.join(home, '.volta', 'bin', 'npm'),
    ...nvmBinDirs({ home, env, platform, readdir }).map(directory => path.join(directory, 'npm')),
  ]
}

/**
 * Locate npm: PATH first (the one the user's terminal runs), then the usual places.
 * @param options - as {@link npmCandidates}, plus an existence check.
 * @returns an absolute path, or undefined.
 */
export function locateNpm({ platform = process.platform, home = homedir(), env = process.env, execPath = process.execPath, exists = existsSync, readdir } = {}) {
  const onPath = searchPath(platform === 'win32' ? ['npm.cmd'] : ['npm'], { platform, env, exists })
  if (onPath !== undefined) return onPath
  return npmCandidates({ platform, home, env, execPath, readdir }).find(candidate => exists(candidate))
}

/**
 * The newest CLI version on npm, read host-side with a timeout
 * and redirects refused. A read never throws: no answer is `undefined`, which
 * offers no update.
 * @param options - fetch, registry URL, timeout, cache lifetimes and clock.
 * @returns `{ read({ force }), peek() }`.
 */
export function createCliLatestReader({
  fetchImpl = ambientFetch,
  url,
  timeoutMs = LATEST_TIMEOUT_MS,
  ttlMs = LATEST_TTL_MS,
  retryMs = LATEST_RETRY_MS,
  now = () => Date.now(),
} = {}) {
  let cached
  let inFlight
  const load = async () => {
    let version
    try {
      const response = await boundedFetch(url, { headers: { Accept: 'application/json' } }, { fetchImpl, timeoutMs })
      if (response.ok) version = (await response.json())?.version
    } catch {
      version = undefined
    }
    return { version: parseSemver(version) === undefined ? undefined : version, fetchedAt: now() }
  }
  return Object.freeze({
    async read({ force = false } = {}) {
      const lifetime = cached?.version === undefined ? retryMs : ttlMs
      if (!force && cached !== undefined && now() - cached.fetchedAt < lifetime) return cached.version
      if (inFlight === undefined) {
        inFlight = load().then(value => {
          cached = value
          return value
        }).finally(() => {
          inFlight = undefined
        })
      }
      return (await inFlight).version
    },
    /** The last version read, without a request. */
    peek: () => cached?.version,
  })
}
