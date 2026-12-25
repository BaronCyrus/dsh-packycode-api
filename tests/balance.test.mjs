import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'

import {
  createBalanceReader,
  parseTokenUsage,
  statusHostOrder,
} from '../src/balance.js'

/** The live shape `/api/usage/token/` answers with. */
const TOKEN_USAGE = {
  code: true,
  data: {
    expires_at: 0,
    name: '战魂銘人-张洋凡',
    object: 'token_usage',
    quota_limit: 250000000,
    quota_period_start: 1790784000,
    quota_reset_period: 'monthly',
    total_available: 249626442,
    total_granted: 250000000,
    total_used: 373558,
    unlimited_quota: false,
  },
  message: 'ok',
}

test('parses per-key quota into quota units and USD', () => {
  const usage = parseTokenUsage(TOKEN_USAGE)
  assert.equal(usage.name, '战魂銘人-张洋凡')
  assert.equal(usage.unlimitedQuota, false)
  assert.equal(usage.limitQuota, 250000000)
  assert.equal(usage.limitUsd, 500)
  assert.equal(usage.availableUsd, 499.252884)
  assert.equal(usage.usedUsd, 0.747116)
  assert.equal(usage.resetPeriod, 'monthly')
  assert.equal('expiresAt' in usage, false)
})

test('treats the no-period-limit sentinel as absent and honors unlimited quota', () => {
  const usage = parseTokenUsage({ data: { quota_limit: -1, unlimited_quota: true, total_available: 1000 } })
  assert.equal('limitQuota' in usage, false)
  assert.equal(usage.unlimitedQuota, true)
  assert.equal(usage.availableUsd, 0.002)
})

test('does not mistake another payload for token usage', () => {
  assert.equal(parseTokenUsage({ nothing: true }), undefined)
  // The billing family's shape is not a key's usage, even from the same key.
  assert.equal(parseTokenUsage({ object: 'billing_subscription', hard_limit_usd: 100 }), undefined)
})

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  }
}

function routedFetch(routes) {
  const calls = []
  const fetchImpl = async (url, options) => {
    calls.push(url)
    const route = routes.find(candidate => url.startsWith(candidate.prefix))
    if (route === undefined) throw new Error(`unrouted ${url}`)
    if (typeof route.reply === 'function') return route.reply(url, options)
    return jsonResponse(route.reply, route.status ?? 200)
  }
  return { fetchImpl, calls }
}

const KEYS = [{ id: 'a', label: 'primary', key: 'sk-aaaaaaaaaaaaaaaa', disabled: false }]
const HOSTS = { apiHost: 'https://cf.api.fan', statusHost: 'https://www.packyapi.ai' }
const TOKEN_URL = HOSTS.statusHost + '/api/usage/token/'
const SUBSCRIPTION_URL = HOSTS.apiHost + '/v1/dashboard/billing/subscription'
const USAGE_URL = HOSTS.apiHost + '/v1/dashboard/billing/usage'
const manyKeys = Array.from({ length: 9 }, (_, i) => ({ id: String(i), label: 'key ' + i, key: 'fixture-' + i }))

test('balance reads keep input order and limit simultaneous keys to four', async () => {
  const pending = manyKeys.map(() => Promise.withResolvers())
  let active = 0, peak = 0
  const reader = createBalanceReader({
    listKeys: async () => manyKeys, getHosts: () => HOSTS,
    fetchImpl: async (url, init) => {
      const n = manyKeys.findIndex(entry => init.headers.Authorization === 'Bearer ' + entry.key)
      peak = Math.max(peak, ++active)
      await pending[n].promise
      active--
      return jsonResponse({ total_available: (n + 1) * 500_000 })
    },
  })
  const read = reader.read()
  await tick()
  assert.equal(active, 4)
  pending[3].resolve()
  await tick()
  assert.equal(active, 4)
  for (const item of pending.reverse()) item.resolve()
  const result = await read
  assert.equal(peak, 4)
  assert.deepEqual(result.keys.map(row => [row.id, row.usage.availableUsd]), manyKeys.map((entry, i) => [entry.id, i + 1]))
})

test('one balance deadline covers all keys and hosts and preserves both successes and stale rows', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let online = true, started = 0, aborted = 0
  const reader = createBalanceReader({
    listKeys: async () => manyKeys, getHosts: () => HOSTS,
    fetchImpl: async (_, { headers, signal }) => {
      if (online) return jsonResponse(TOKEN_USAGE)
      started++
      if (headers.Authorization === 'Bearer ' + manyKeys[0].key) return jsonResponse({ total_available: 500_000 })
      return new Promise((_, reject) => signal.addEventListener('abort', () => { aborted++; reject(signal.reason) }, { once: true }))
    },
  })
  await reader.read()
  online = false
  const reading = reader.read({ force: true })
  await tick()
  t.mock.timers.tick(20_000)
  await tick()
  assert.equal(aborted, 4)
  const result = await reading
  assert.equal(started, 5, 'no more queries start after the batch expires')
  assert.equal(result.keys[0].usage.availableUsd, 1)
  assert.equal(result.keys.length, manyKeys.length)
  for (const row of result.keys.slice(1)) {
    assert.match(row.stale.error, /timed out/)
    assert.equal(row.usage.availableUsd, 499.252884)
  }
})

test('cancelling a forced balance read stops every worker without trying more hosts', async () => {
  const cancel = new AbortController()
  let requests = 0
  const reader = createBalanceReader({
    listKeys: async () => manyKeys, getHosts: () => HOSTS,
    fetchImpl: (_, { signal }) => {
      requests++
      signal.throwIfAborted()
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    },
  })
  const read = reader.read({ force: true, signal: cancel.signal })
  await tick()
  cancel.abort()
  await assert.rejects(read, { name: 'AbortError' })
  assert.equal(requests, 4)
})

test('late balance reads cannot overwrite a fresh cache or its last successful values', async () => {
  const slow = Promise.withResolvers()
  let calls = 0
  const reader = createBalanceReader({
    listKeys: async () => KEYS, getHosts: () => HOSTS,
    fetchImpl: async () => {
      if (++calls === 1) return slow.promise
      if (calls === 2) return jsonResponse({ total_available: 500_000 })
      throw new Error('offline')
    },
  })
  const old = reader.read()
  await tick()
  await reader.read({ force: true })
  slow.resolve(jsonResponse(TOKEN_USAGE))
  await old
  assert.equal((await reader.read()).keys[0].usage.availableUsd, 1)
  const stale = (await reader.read({ force: true })).keys[0]
  assert.equal(stale.usage.availableUsd, 1)
  assert.match(stale.stale.error, /offline/)
})

test('a working console needs just one token usage request and no billing calls', async () => {
  const requests = []
  const reader = createBalanceReader({ listKeys: async () => KEYS, getHosts: () => HOSTS,
    fetchImpl: async (url, init) => {
      requests.push(url)
      assert.equal(new URL(url).pathname, '/api/usage/token/')
      assert.equal(init.redirect, 'error')
      assert.ok(init.signal instanceof AbortSignal)
      return jsonResponse(TOKEN_USAGE)
    },
  })
  const value = await reader.read()
  assert.equal(value.keys[0].usage.availableUsd, 499.252884)
  assert.equal(Object.hasOwn(value, 'account'), false)
  assert.equal(requests.length, 1)
  assert.match(requests[0], /^https:\/\/www\.packyapi\.ai/u)
  await reader.read()
  assert.equal(requests.length, 1)
  await reader.read({ force: true })
  assert.equal(requests.length, 2)
})

test('a read without keys makes no authenticated request', async () => {
  const reader = createBalanceReader({ listKeys: async () => [], getHosts: () => HOSTS,
    fetchImpl: async () => { assert.fail('must not fall back to another credential') },
  })
  const value = await reader.read()
  assert.deepEqual(value.keys, [])
  assert.equal(Object.hasOwn(value, 'account'), false)
})

test('quota projections redact credentials echoed in names, reset periods and transport diagnostics', async () => {
  let failing = false
  const key = KEYS[0].key
  const reader = createBalanceReader({ listKeys: async () => KEYS, getHosts: () => HOSTS,
    fetchImpl: async () => {
      if (failing) throw new Error(`connection failed with Bearer ${key}`)
      return jsonResponse({ data: { name: `image account ${key}`, total_available: 500000, quota_reset_period: key } })
    },
  })
  const first = await reader.read()
  assert.equal(JSON.stringify(first).includes(key), false)
  assert.match(first.keys[0].usage.name, /\[redacted\]/u)
  failing = true
  const stale = await reader.read({ force: true })
  assert.equal(stale.keys[0].usage.availableUsd, 1)
  assert.ok(stale.keys[0].stale)
  assert.equal(JSON.stringify(stale).includes(key), false)
})

test('an invalid JSON balance response never exposes a secret from its parse error', async () => {
  const reader = createBalanceReader({ listKeys: async () => KEYS, getHosts: () => HOSTS,
    fetchImpl: async () => ({ ok: true, json: async () => { throw new SyntaxError(`invalid JSON near ${KEYS[0].key}`) } }),
  })
  const value = await reader.read()
  assert.match(value.keys[0].error, /unreadable balance data/u)
  assert.equal(JSON.stringify(value).includes(KEYS[0].key), false)
})

test('a custom status host still gets the token path before the default console', async () => {
  const { fetchImpl, calls } = routedFetch([
    { prefix: 'https://status.example/api/usage/token/', reply: { error: 'not found' }, status: 404 },
    { prefix: TOKEN_URL, reply: TOKEN_USAGE },
  ])
  const reader = createBalanceReader({ listKeys: async () => KEYS, getHosts: () => ({ ...HOSTS, statusHost: 'https://status.example' }), fetchImpl })
  const value = await reader.read()
  assert.equal(value.keys[0].error, undefined)
  assert.equal(value.keys[0].usage.limitUsd, 500)
  assert.deepEqual(calls, ['https://status.example/api/usage/token/', TOKEN_URL])
})

test('a rejected key reports its own error without failing the whole read', async () => {
  const { fetchImpl, calls } = routedFetch([
    { prefix: TOKEN_URL, reply: { error: { message: '无效的令牌' } }, status: 401 },
  ])
  const reader = createBalanceReader({ listKeys: async () => KEYS, getHosts: () => HOSTS, fetchImpl })
  const value = await reader.read()
  assert.equal(value.keys[0].usage, undefined)
  assert.match(value.keys[0].error, /rejected \(401\)/u)
  assert.deepEqual(calls, [TOKEN_URL])
})

test('each key reports with its own credential, so a rejected key leaves the others intact', async () => {
  const keys = [
    { id: 'bad', label: 'bad', key: 'sk-invalid-000000', disabled: false },
    { id: 'good', label: 'good', key: 'sk-valid-000000', disabled: false },
  ]
  const isBad = options => String(options.headers.Authorization).includes('sk-invalid')
  const { fetchImpl } = routedFetch([
    {
      prefix: 'https://www.packyapi.ai/api/usage/token/',
      reply: (_url, options) => (isBad(options) ? jsonResponse({ error: { message: '无效的令牌' } }, 401) : jsonResponse(TOKEN_USAGE)),
    },
  ])
  const reader = createBalanceReader({ listKeys: async () => keys, getHosts: () => HOSTS, fetchImpl })
  const value = await reader.read()
  assert.match(value.keys[0].error, /rejected \(401\)/u)
  assert.equal(value.keys[1].usage.availableUsd, 499.252884)
  assert.equal(value.keys[1].error, undefined)
})

test('caches a read, shares one in flight, and forgets on invalidate', async () => {
  let calls = 0
  const { fetchImpl } = routedFetch([
    {
      prefix: 'https://www.packyapi.ai/api/usage/token/',
      reply: () => {
        calls += 1
        return jsonResponse(TOKEN_USAGE)
      },
    },
  ])
  const reader = createBalanceReader({ listKeys: async () => KEYS, getHosts: () => HOSTS, fetchImpl, now: () => 1000 })
  const [first, second] = await Promise.all([reader.read(), reader.read()])
  assert.equal(calls, 1)
  assert.equal(first.fetchedAt, second.fetchedAt)
  await reader.read()
  assert.equal(calls, 1)
  reader.invalidate()
  await reader.read()
  assert.equal(calls, 2)
})

test('retired console addresses are skipped even if saved in the profile', async () => {
  const { fetchImpl, calls } = routedFetch([
    { prefix: 'https://www.packyapi.ai/api/usage/token/', reply: TOKEN_USAGE },
  ])
  const legacy = { apiHost: 'https://cf.api.fan', statusHost: 'https://www.packyapi.com' }
  const reader = createBalanceReader({ listKeys: async () => KEYS, getHosts: () => legacy, fetchImpl })
  const value = await reader.read()
  assert.equal(value.keys[0].usage.availableUsd, 499.252884)
  assert.match(calls[0], /^https:\/\/www\.packyapi\.ai\//u)
  assert.deepEqual(statusHostOrder(legacy), [HOSTS.statusHost, HOSTS.apiHost])
  assert.deepEqual(statusHostOrder({ apiHost: 'https://www.packyapi.com', statusHost: 'https://packyapi.com/' }), [HOSTS.statusHost, HOSTS.apiHost])
  // An explicit non-legacy override still goes first.
  assert.equal(statusHostOrder({ apiHost: 'https://cf.api.fan', statusHost: 'https://status.example' })[0], 'https://status.example')
})

test('a console timeout falls back to the same key’s billing pair within the refresh budget', async t => {
  const timeouts = []
  t.mock.method(AbortSignal, 'timeout', ms => {
    const controller = new AbortController()
    timeouts.push({ ms, controller })
    return controller.signal
  })
  const calls = []
  const reader = createBalanceReader({
    listKeys: async () => KEYS, getHosts: () => HOSTS,
    fetchImpl: async (url, { headers, signal, redirect }) => {
      calls.push(url)
      assert.equal(redirect, 'error')
      assert.equal(headers.Authorization, 'Bearer ' + KEYS[0].key)
      signal.throwIfAborted()
      if (url === TOKEN_URL) return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
      if (url === SUBSCRIPTION_URL) return jsonResponse({ object: 'billing_subscription', hard_limit_usd: 500 })
      if (url === USAGE_URL) return jsonResponse({ object: 'list', total_usage: 74.7116, extra: KEYS[0].key })
      assert.fail('unexpected host or path')
    },
  })
  const reading = reader.read({ force: true })
  await tick()
  assert.deepEqual(calls, [TOKEN_URL])
  timeouts[0].controller.abort()
  const result = await reading
  assert.deepEqual(calls, [TOKEN_URL, SUBSCRIPTION_URL, USAGE_URL])
  assert.ok(timeouts[0].ms > 0 && timeouts[0].ms < 10_000)
  assert.ok(timeouts.slice(1).every(({ ms }) => ms > timeouts[0].ms && ms <= 20_000))
  assert.deepEqual(result.keys[0].usage, {
    source: 'billing', unlimitedQuota: false, availableQuota: 249626442, availableUsd: 499.252884,
    usedQuota: 373558, usedUsd: 0.747116,
  })
  assert.equal('account' in result, false)
  assert.equal(JSON.stringify(result).includes(KEYS[0].key), false)
  await reader.read()
  assert.equal(calls.length, 3, 'the fallback reading is cached')
})

test('queued keys skip a timed-out console only for the current batch', async t => {
  const deadlines = []
  t.mock.method(AbortSignal, 'timeout', () => {
    const controller = new AbortController()
    deadlines.push(controller)
    return controller.signal
  })
  let online = false, consoleCalls = 0
  const reader = createBalanceReader({
    listKeys: async () => manyKeys, getHosts: () => HOSTS,
    fetchImpl: async (url, { signal }) => {
      if (url === TOKEN_URL) {
        consoleCalls++
        if (online) return jsonResponse(TOKEN_USAGE)
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
      }
      if (url === SUBSCRIPTION_URL) return jsonResponse({ hard_limit_usd: 50 })
      if (url === USAGE_URL) return jsonResponse({ total_usage: 125 })
      assert.fail('unexpected host or path')
    },
  })
  const reading = reader.read()
  await tick()
  assert.equal(consoleCalls, 4)
  for (const controller of deadlines) controller.abort()
  await tick()
  assert.equal(consoleCalls, 4)
  assert.ok((await reading).keys.every(row => row.usage.availableUsd === 48.75))
  online = true
  assert.ok((await reader.read({ force: true })).keys.every(row => row.usage.resetPeriod === 'monthly'))
  assert.equal(consoleCalls, 4 + manyKeys.length)
})

test('a stalled billing usage request cannot outlive the batch or commit an incomplete reading', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let pending
  const reader = createBalanceReader({
    listKeys: async () => KEYS, getHosts: () => HOSTS,
    fetchImpl: async (url, { signal }) => {
      if (url === TOKEN_URL) return jsonResponse({}, 403)
      if (url === SUBSCRIPTION_URL) return jsonResponse({ hard_limit_usd: 50 })
      pending = signal
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
    },
  })
  const reading = reader.read({ force: true })
  await tick()
  assert.equal(pending.aborted, false)
  t.mock.timers.tick(20_000)
  const [row] = (await reading).keys
  assert.equal(pending.aborted, true)
  assert.match(row.error, /timed out/)
  assert.equal(row.usage, undefined)
})

test('billing stays per key after a console block, including zero remaining and unlimited grants', async () => {
  const keys = manyKeys.slice(0, 3)
  const reader = createBalanceReader({
    listKeys: async () => keys, getHosts: () => HOSTS,
    fetchImpl: async (url, { headers }) => {
      const index = keys.findIndex(entry => headers.Authorization === 'Bearer ' + entry.key)
      if (url === TOKEN_URL) return jsonResponse({}, 403)
      if (url === SUBSCRIPTION_URL) return jsonResponse({ hard_limit_usd: [1, '100000000', 1505.27][index] })
      if (url === USAGE_URL) return jsonResponse({ total_usage: [100, 0, '109255'][index] })
      assert.fail('unexpected host or path')
    },
  })
  const [empty, unlimited, periodic] = (await reader.read()).keys
  assert.equal(empty.usage.availableUsd, 0)
  assert.equal(unlimited.usage.unlimitedQuota, true)
  assert.equal(unlimited.usage.availableUsd, undefined)
  assert.equal(unlimited.usage.usedUsd, 0)
  assert.equal(periodic.usage.availableUsd, 412.72)
  assert.equal(periodic.usage.usedUsd, 1092.55)
  assert.equal(periodic.usage.limitUsd, undefined)
  assert.equal(periodic.usage.resetPeriod, undefined)
})

test('explicit model endpoints use billing directly and never combine replies across hosts', async () => {
  const optimized = 'https://slb-v1.api.fan'
  const { calls, fetchImpl } = routedFetch([
    { prefix: optimized + '/v1/dashboard/billing/subscription', reply: { hard_limit_usd: 700 } },
    { prefix: optimized + '/v1/dashboard/billing/usage', status: 503 },
    { prefix: TOKEN_URL, reply: { data: { name: 'missing usage' } } },
    { prefix: SUBSCRIPTION_URL, reply: { hard_limit_usd: 20 } },
    { prefix: USAGE_URL, reply: { total_usage: 125 } },
  ])
  const reader = createBalanceReader({
    listKeys: async () => KEYS, getHosts: () => ({ ...HOSTS, statusHost: optimized }), fetchImpl,
  })
  assert.equal((await reader.read()).keys[0].usage.availableUsd, 18.75)
  assert.deepEqual(calls, [optimized + '/v1/dashboard/billing/subscription', optimized + '/v1/dashboard/billing/usage',
    TOKEN_URL, SUBSCRIPTION_URL, USAGE_URL])
})

test('partial or malformed billing data preserves the last complete balance and its timestamp', async () => {
  let consoleUp = true, clock = 123, limit, spend
  const reader = createBalanceReader({
    listKeys: async () => KEYS, getHosts: () => HOSTS, now: () => clock,
    fetchImpl: async url => {
      if (url === TOKEN_URL) return consoleUp ? jsonResponse(TOKEN_USAGE) : jsonResponse({}, 503)
      if (url === SUBSCRIPTION_URL) return jsonResponse({ hard_limit_usd: limit })
      if (url === USAGE_URL) return jsonResponse(spend)
      assert.fail('unexpected host or path')
    },
  })
  await reader.read()
  consoleUp = false
  clock = 456
  for (const pair of [[null, {}], [1e100, {}], [10, {}], [10, { total_usage: -1 }],
    [10, { total_usage: 'NaN' }], [10, { total_usage: 0, error: { message: KEYS[0].key } }]]) {
    ;[limit, spend] = pair
    const [row] = (await reader.read({ force: true })).keys
    assert.equal(row.stale.fetchedAt, 123)
    assert.deepEqual(row.usage, parseTokenUsage(TOKEN_USAGE))
    assert.equal(JSON.stringify(row).includes(KEYS[0].key), false)
  }
  consoleUp = true
  assert.equal((await reader.read({ force: true })).keys[0].stale, undefined)
})

test('cancellation between the two billing requests stops the refresh', async () => {
  const cancel = new AbortController()
  const { calls, fetchImpl } = routedFetch([
    { prefix: TOKEN_URL, status: 503 },
    { prefix: SUBSCRIPTION_URL, reply: () => {
      cancel.abort()
      return jsonResponse({ hard_limit_usd: 42 })
    } },
  ])
  const reader = createBalanceReader({ listKeys: async () => KEYS, getHosts: () => HOSTS, fetchImpl })
  await assert.rejects(reader.read({ force: true, signal: cancel.signal }), { name: 'AbortError' })
  await tick()
  assert.deepEqual(calls, [TOKEN_URL, SUBSCRIPTION_URL])
})

test('unreachable console and failed billing report both causes without exposing response data', async () => {
  const dnsFailure = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('getaddrinfo ENOTFOUND www.packyapi.ai'), { code: 'ENOTFOUND' }) })
  const { fetchImpl } = routedFetch([
    { prefix: TOKEN_URL, reply: () => { throw dnsFailure } },
    { prefix: SUBSCRIPTION_URL, reply: { error: { message: KEYS[0].key } }, status: 401 },
  ])
  const reader = createBalanceReader({ listKeys: async () => KEYS, getHosts: () => HOSTS, fetchImpl })
  const value = await reader.read()
  assert.match(value.keys[0].error, /fetch failed \(ENOTFOUND\)/u)
  assert.match(value.keys[0].error, /rejected \(401\)/u)
  assert.equal(JSON.stringify(value).includes(KEYS[0].key), false)
})

test('a failed read keeps the last balance each key reported, marked stale', async () => {
  let up = true
  let clock = 1_000
  const { fetchImpl, calls } = routedFetch([
    {
      prefix: 'https://www.packyapi.ai/api/usage/token/',
      reply: () => (up ? jsonResponse(TOKEN_USAGE) : jsonResponse({ error: 'busy' }, 429)),
    },
  ])
  let keys = KEYS
  const reader = createBalanceReader({ listKeys: async () => keys, getHosts: () => HOSTS, fetchImpl, now: () => clock })
  const first = await reader.read()
  assert.equal(first.keys[0].stale, undefined)

  up = false
  clock = 99_000
  const second = await reader.read({ force: true })
  assert.equal(second.keys[0].usage.availableUsd, 499.252884, 'the last good balance stays visible')
  assert.equal(second.keys[0].stale.fetchedAt, 1_000)
  assert.match(second.keys[0].stale.error, /429/u)
  assert.equal(second.keys[0].error, undefined)
  assert.deepEqual(calls, [TOKEN_URL, TOKEN_URL], 'a rate limit does not trigger extra requests')

  // A key that is no longer stored takes its last balance with it.
  keys = [{ id: 'b', label: 'other', key: 'sk-bbbbbbbbbbbbbbbb', disabled: false }]
  const third = await reader.read({ force: true })
  assert.equal(third.keys[0].usage, undefined)
  assert.equal(third.keys[0].stale, undefined)
  assert.ok(third.keys[0].error)
})
