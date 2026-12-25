/**
 * Per-key balance.
 *
 * Prefer the console's /api/usage/token/ for the full quota and reset period.
 * Where the console is unreachable, the model gateway's /v1/dashboard/billing
 * endpoints report the same key's grant and spend. Neither route reports the
 * user's account balance.
 *
 * Credentials and response bodies stay host-side; the browser receives only
 * the projection built here.
 *
 * @module dsh-packycode-api/balance
 */

import { createCachedRead } from './cached-read.js'
import {
  DEFAULT_BALANCE_TTL_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  QUOTA_PER_USD,
  UNLIMITED_QUOTA_SENTINEL,
} from './constants.js'
import { isBillingHost, statusHostOrder } from './hosts.js'
import { ambientFetch, boundedFetch, mapLimited, waitForSharedRequest } from './request.js'
import { redactSecrets } from './secret-redactor.js'

export { statusHostOrder } from './hosts.js'

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const KEY_CONCURRENCY = 4
const UNLIMITED_BILLING_USD = 100_000_000

function number(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function money(quota) {
  const value = number(quota)
  if (value === undefined) return undefined
  return Math.round(value / QUOTA_PER_USD * 1e6) / 1e6
}

/** Normalize one quoted amount, treating the "no period limit" sentinel as absent. */
function quotaFields(prefix, quota) {
  const value = number(quota)
  if (value === undefined || value === UNLIMITED_QUOTA_SENTINEL) return {}
  return { [`${prefix}Quota`]: value, [`${prefix}Usd`]: money(value) }
}

/**
 * Normalize `/api/usage/token/`.
 * @param payload - the endpoint's payload, wrapped or bare.
 * @returns a small projection, or undefined when the shape is unrecognized.
 */
export function parseTokenUsage(payload) {
  const data = record(payload?.data) ? payload.data : payload
  if (!record(data)) return undefined
  const recognized = ['name', 'quota_limit', 'total_granted', 'total_used', 'total_available', 'unlimited_quota', 'quota_reset_period']
    .some(field => data[field] !== undefined)
  if (!recognized) return undefined
  const expiresAt = number(data.expires_at)
  return {
    unlimitedQuota: data.unlimited_quota === true,
    ...(typeof data.name === 'string' && data.name !== '' ? { name: data.name } : {}),
    ...quotaFields('limit', data.quota_limit),
    ...quotaFields('granted', data.total_granted),
    ...quotaFields('used', data.total_used),
    ...quotaFields('available', data.total_available),
    ...(typeof data.quota_reset_period === 'string' && data.quota_reset_period !== ''
      ? { resetPeriod: data.quota_reset_period }
      : {}),
    ...(expiresAt === undefined || expiresAt <= 0 ? {} : { expiresAt }),
  }
}

function statusMessage(status) {
  if (status === 401) return 'this API key was rejected (401)'
  if (status === 402 || status === 403) return `the gateway refused this balance read (${status})`
  if (status === 429) return 'the gateway is rate limiting balance reads (429)'
  return `the gateway answered HTTP ${status}`
}

async function getJson(url, key, options) {
  const response = await boundedFetch(url, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } }, options)
  if (!response.ok) throw Object.assign(new Error(statusMessage(response.status)), { status: response.status })
  let payload
  try { payload = await response.json() }
  catch { throw new Error('the gateway returned unreadable balance data') }
  if (payload?.error || payload?.success === false || payload?.code === false) {
    throw new Error('the gateway returned a balance error')
  }
  return payload
}

/** Billing quotes the grant in USD and cumulative spend in cents. Convert
 * each to integer quota units before subtracting. Neither is a period cap. */
async function readBilling(host, key, options) {
  const base = `${host}/v1/dashboard/billing`
  const subscription = await getJson(`${base}/subscription`, key, options)
  const limit = number(subscription?.hard_limit_usd)
  const grantedQuota = Math.round(limit * QUOTA_PER_USD)
  if (!Number.isSafeInteger(grantedQuota) || limit < 0) throw new Error('the gateway returned an invalid billing limit')

  options.signal.throwIfAborted()
  const usage = await getJson(`${base}/usage`, key, options)
  const cents = number(usage?.total_usage)
  const usedQuota = Math.round(cents * (QUOTA_PER_USD / 100))
  if (!Number.isSafeInteger(usedQuota) || cents < 0) throw new Error('the gateway returned invalid billing usage')

  const unlimitedQuota = limit === UNLIMITED_BILLING_USD
  const availableQuota = grantedQuota - usedQuota
  return {
    source: 'billing', unlimitedQuota, usedQuota, usedUsd: money(usedQuota),
    ...(unlimitedQuota ? {} : { availableQuota, availableUsd: money(availableQuota) }),
  }
}

async function readUsage(attempts, key) {
  const tried = []
  for (const attempt of attempts) {
    const { host, options } = attempt
    options.signal.throwIfAborted()
    if (attempt.timeout) {
      tried.push(attempt.timeout)
      continue
    }
    try {
      if (isBillingHost(host)) return await readBilling(host, key, options)
      const usage = parseTokenUsage(await getJson(`${host}/api/usage/token/`, key, options))
      if (usage?.availableUsd === undefined && !usage?.unlimitedQuota) {
        throw new Error('the gateway returned an unrecognized usage payload')
      }
      return usage
    } catch (error) {
      options.signal.throwIfAborted()
      const message = `${host}: ${error instanceof Error ? error.message : String(error)}`
      tried.push(message)
      // Later workers in this batch need not wait on the same dead console.
      // Never share a key's HTTP response or failure with another key.
      if (!isBillingHost(host) && error.timedOut) attempt.timeout = message
      // A console access block (403) can be local to that host. A rejected
      // credential or a rate limit should not generate more requests.
      if ([401, 402, 429].includes(error.status)) break
    }
  }
  throw new Error(tried.join('; '))
}

/**
 * Cached, single-flight balance reader.
 *
 * A read that fails for one key — the gateway throttled it, a host was
 * unreachable — keeps showing the last balance that key did report, marked
 * `stale` with when it was read and why this read failed, instead of blanking
 * the row. These last-good values live in the host process: a page refresh
 * keeps them, a restart does not.
 * @param options - key listing, host resolution, and transport knobs.
 * @returns `{ read({force, signal}), invalidate() }`.
 */
export function createBalanceReader({
  listKeys,
  getHosts,
  fetchImpl = ambientFetch,
  now = Date.now,
  ttlMs = DEFAULT_BALANCE_TTL_MS,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
} = {}) {
  if (typeof listKeys !== 'function') throw new Error('PackyCode balance reader requires listKeys')
  if (typeof getHosts !== 'function') throw new Error('PackyCode balance reader requires getHosts')
  /** Last successful per-key usage, by key id. */
  const lastGood = new Map()

  const load = async signal => {
    signal?.throwIfAborted()
    const hosts = getHosts()
    const keys = await listKeys()
    signal?.throwIfAborted()
    const secrets = keys.map(entry => entry.key)
    const safe = value => redactSecrets(value, secrets)
    const order = statusHostOrder(hosts)
    const deadline = new AbortController()
    const batch = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal
    const timer = setTimeout(() => deadline.abort(new Error('balance read timed out')), timeoutMs)
    // Reserve time for both sequential billing requests. The last host can
    // spend the rest of the shared deadline on either request.
    const requests = order.reduce((count, host) => count + (isBillingHost(host) ? 2 : 1), 0)
    const slice = Math.max(1, Math.floor(timeoutMs / requests))
    const attempts = order.map(host => ({
      host, options: { fetchImpl, timeoutMs: host === order.at(-1) ? timeoutMs : slice, signal: batch },
    }))
    const read = async entry => {
      const base = { id: entry.id, label: safe(entry.label), disabled: entry.disabled === true }
      try {
        batch.throwIfAborted()
        const usage = await waitForSharedRequest(readUsage(attempts, entry.key), batch)
        if (usage.name !== undefined) usage.name = safe(usage.name)
        if (usage.resetPeriod !== undefined) usage.resetPeriod = safe(usage.resetPeriod)
        return { ...base, usage }
      } catch (error) {
        signal?.throwIfAborted()
        const message = safe(error instanceof Error ? error.message : String(error))
        const previous = lastGood.get(entry.id)
        return previous === undefined
          ? { ...base, error: message }
          : { ...base, usage: previous.usage, stale: { fetchedAt: previous.fetchedAt, error: message } }
      }
    }
    try {
      const entries = await mapLimited(keys, KEY_CONCURRENCY, read)
      signal?.throwIfAborted()
      return { keys: entries, hosts, fetchedAt: now() }
    } finally { clearTimeout(timer) }
  }

  const cache = createCachedRead(load, {
    ttlMs, now,
    onCommit({ keys, fetchedAt }) {
      // Only an accepted snapshot may update the fallback, including removal.
      lastGood.clear()
      for (const { id, usage, stale } of keys) {
        if (usage) lastGood.set(id, { usage, fetchedAt: stale?.fetchedAt ?? fetchedAt })
      }
    },
  })
  return Object.freeze({
    read: options => cache.read(options),
    invalidate: () => cache.invalidate(),
  })
}
