import assert from 'node:assert/strict'
import test from 'node:test'

import {
  catalogCoverage,
  createGroupReader,
  FAILED_GROUP_RETRY_MS,
  GROUP_PROBE_MODEL,
  parsePricing,
  parseSelectedGroups,
  pickKeyForModel,
} from '../src/groups.js'
import { IMAGE_MODEL_IDS } from '../src/image-models.js'

/** The gateway's own refusal text for a model the token cannot route. */
const REFUSAL = (groups) => `当前令牌未覆盖供应商 ""（模型=${GROUP_PROBE_MODEL}，已选分组=[${groups.join(' ')}]） (request id: 01M4SRE5WPZ0QTBASEW8KNN68F)`

/** A trimmed copy of the public `/api/pricing` body. */
const PRICING = {
  data: [
    { model_name: 'deepseek-flash', enable_groups: ['deepseek-sale', 'deepseek-officially'] },
    { model_name: 'deepseek-v4-pro', enable_groups: ['deepseek-officially', 'deepseek-sale'] },
    { model_name: 'gpt-6.2-sol', enable_groups: ['codex-sale', 'codex'], supported_endpoint_types: ['openai-response'] },
    { model_name: 'gpt-6.2-astra', enable_groups: ['codex', 'azure-officially'], supported_endpoint_types: ['openai-response', 'openai'] },
    { model_name: 'gpt-6.3-astra', enable_groups: ['codex'], supported_endpoint_types: ['openai-response'] },
    { model_name: 'gpt-5.6-sol', enable_groups: ['azure-officially', 'codex-sale', 'codex'] },
    { model_name: 'claude-fable-5-2', enable_groups: ['aws-q', 'cc-expensive', 'cc', 'claude-officially', 'cc-sale'], supported_endpoint_types: ['anthropic'] },
    { model_name: 'claude-opus-5-5', enable_groups: ['cc', 'cc-expensive', 'claude-officially', 'cc-sale'] },
    { model_name: 'claude-sonnet-5-5', enable_groups: ['cc-expensive', 'claude-officially', 'cc-sale', 'cc'] },
    { model_name: 'claude-opus-5-6', enable_groups: ['cc', 'test'], supported_endpoint_types: ['anthropic'] },
    { model_name: 'claude-sonnet-5-6', enable_groups: ['cc', 'test'], supported_endpoint_types: ['anthropic'] },
    { model_name: 'claude-haiku-5-5', enable_groups: ['claude-officially', 'cc'] },
    { model_name: 'grok-4.6', enable_groups: ['grok-sale'] },
    { model_name: 'hy4', enable_groups: ['hunyuan-officially'], supported_endpoint_types: ['anthropic', 'openai', 'openai-response'] },
    { model_name: 'jev-1.14.0', enable_groups: ['typesafe-officially'], supported_endpoint_types: ['systemone'] },
  ],
  usable_group: { cc: 'claude code专用', codex: 'codex专用', 'kimi-sale': ' 便宜的kimi分组，非逆向', '<script>': 'x' },
}

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) })

test('the token groups are read out of the gateway refusal', () => {
  assert.deepEqual(parseSelectedGroups(REFUSAL(['codex', 'deepseek-officially', 'kimi-sale'])), ['codex', 'deepseek-officially', 'kimi-sale'])
  assert.deepEqual(parseSelectedGroups('已选分组=[cc, cc-sale，cc]'), ['cc', 'cc-sale'])
  assert.deepEqual(parseSelectedGroups('已选分组=[]'), [])
  assert.equal(parseSelectedGroups('model_not_found'), undefined)
  // Anything that is not a group name never reaches the browser.
  assert.deepEqual(parseSelectedGroups('已选分组=[cc <img/onerror=x> ok]'), ['cc', 'ok'])
})

test('a single-group token\'s refusal names its one group (issue #3)', () => {
  // The gateway's 503 for a cc-sale key, as reported on 2026-10-25.
  assert.deepEqual(parseSelectedGroups(`分组 cc-sale 下模型 ${GROUP_PROBE_MODEL} 无可用渠道（distributor），请尝试切换其他分组 (request id: 01M5SA33JE47ZE96XKY19HQK05)`), ['cc-sale'])
  assert.deepEqual(parseSelectedGroups(`分组 cc 下模型 ${GROUP_PROBE_MODEL} 无可用渠道（distributor）`), ['cc'])
  // The older wording of the same refusal.
  assert.deepEqual(parseSelectedGroups(`当前分组 codex 下对于模型 ${GROUP_PROBE_MODEL} 无可用渠道`), ['codex'])
  // The list form still wins where both could match.
  assert.deepEqual(parseSelectedGroups(REFUSAL(['cc', 'codex'])), ['cc', 'codex'])
  assert.equal(parseSelectedGroups('分组<script> 下模型 x 无可用渠道'), undefined)
})

test('a reading that could not reach a key is retried after a short wait, not after the full TTL', async () => {
  const fail = { 'sk-claude-key-BBBB': true }
  const net = gateway({ groupsByKey: { 'sk-codex-key-AAAA': ['codex'], 'sk-claude-key-BBBB': ['cc'] }, fail })
  let now = 1_000
  const reader = createGroupReader({ listKeys: async () => KEYS, getHosts: () => ({ apiHost: 'https://gw.example' }), fetchImpl: net.fetchImpl, now: () => now })
  const first = await reader.read()
  assert.equal(first.keys[1].groups, undefined)
  assert.match(first.keys[1].error, /fetch failed/u)
  assert.equal(reader.groupsOf('b'), undefined)

  delete fail['sk-claude-key-BBBB']
  const before = net.calls.length
  now += 10_000
  await reader.read()
  assert.equal(net.calls.length, before, 'still cached within the retry wait')
  now += FAILED_GROUP_RETRY_MS
  await reader.read()
  assert.ok(net.calls.length > before)
  assert.deepEqual(reader.groupsOf('b'), ['cc'])
  // Once every key is read, the full TTL applies again.
  const settled = net.calls.length
  now += FAILED_GROUP_RETRY_MS * 2
  await reader.read()
  assert.equal(net.calls.length, settled)
})

test('pricing skips the retired console and model gateways that cannot serve /api/pricing', async () => {
  const calls = []
  const reader = createGroupReader({
    listKeys: async () => [],
    getHosts: () => ({ statusHost: 'https://www.packyapi.com', apiHost: 'https://slb-v1.api.fan' }),
    fetchImpl: async url => { calls.push(url); return json(403, {}) },
  })
  await reader.read()
  assert.deepEqual(calls, ['https://www.packyapi.ai/api/pricing'])
})

test('pricing keeps the catalog models\' groups and each group\'s description', () => {
  const pricing = parsePricing(PRICING)
  // jev-1.14.0 is not in the picker, but auto review asks it, so its group counts.
  assert.deepEqual(Object.keys(pricing.modelGroups).sort(), ['claude-fable-5-2', 'claude-haiku-5-5', 'claude-opus-5-6', 'claude-sonnet-5-6', 'deepseek-flash', 'deepseek-v4-pro', 'gpt-6.2-sol', 'gpt-6.3-astra', 'hy4', 'jev-1.14.0'])
  assert.deepEqual(pricing.modelGroups['jev-1.14.0'], ['typesafe-officially'])
  assert.deepEqual(pricing.modelGroups.hy4, ['hunyuan-officially'])
  assert.deepEqual(pricing.modelGroups['claude-haiku-5-5'], ['cc', 'claude-officially'])
  assert.deepEqual(pricing.descriptions, { cc: 'claude code专用', codex: 'codex专用', 'kimi-sale': '便宜的kimi分组，非逆向' })
  assert.equal(parsePricing({ nope: true }), undefined)
})

test('coverage takes either source as evidence and leaves the rest unknown', () => {
  const { modelGroups } = parsePricing(PRICING)
  assert.deepEqual(catalogCoverage({ groups: ['codex', 'deepseek-officially'], modelGroups }), {
    'deepseek-flash': true,
    'deepseek-v4-pro': true,
    'gpt-6.2-sol': true,
    'gpt-6.3-astra': true,
    'hy4': false,
    'gemini-4-carbon': false,
    'gemini-4-hydrogen': false,
    'gemini-4-neon': false,
    'claude-fable-5-2': false,
    'claude-opus-5-6': false,
    'claude-sonnet-5-6': false,
    'claude-haiku-5-5': false,
    'jev-1.14.0': false,
  })
  // Only typesafe-officially reaches Jev, and only hunyuan-officially Hy4.
  assert.equal(catalogCoverage({ groups: ['typesafe-officially'], modelGroups })['jev-1.14.0'], true)
  assert.equal(catalogCoverage({ groups: ['codex-sale', 'hunyuan-officially'], modelGroups }).hy4, true)
  assert.equal(catalogCoverage({ groups: ['codex-sale'], modelGroups })['gpt-6.2-sol'], true)
  assert.equal(catalogCoverage({ groups: ['azure-officially'], modelGroups })['gpt-6.2-sol'], false)
  // This pricing sample includes Fable but not Haiku in cc-sale.
  assert.equal(catalogCoverage({ groups: ['cc-sale'], modelGroups })['claude-haiku-5-5'], false)
  assert.equal(catalogCoverage({ groups: ['cc-sale'], modelGroups })['claude-fable-5-2'], true)
  // The key's own model list wins a disagreement in the reachable direction.
  assert.equal(catalogCoverage({ groups: ['codex'], models: new Set(['claude-opus-5-6']), modelGroups })['claude-opus-5-6'], true)
  // No groups, no pricing, no model list: nothing is claimed.
  assert.deepEqual(catalogCoverage({}), {})
  assert.deepEqual(catalogCoverage({ models: new Set(['deepseek-flash']) }), {
    'deepseek-flash': true,
    'deepseek-v4-pro': false,
    'gpt-6.2-sol': false,
    'gpt-6.3-astra': false,
    'grok-4.7': false,
    'hy4': false,
    'gemini-4-carbon': false,
    'gemini-4-hydrogen': false,
    'gemini-4-neon': false,
    'claude-fable-5-2': false,
    'claude-opus-5-6': false,
    'claude-sonnet-5-6': false,
    'claude-haiku-5-5': false,
    'jev-1.14.0': false,
  })
})

test('Opus and Sonnet 5.6 coverage does not inherit access to 5.5', () => {
  const { modelGroups } = parsePricing(PRICING)
  const older = new Set(['claude-opus-5-5', 'claude-sonnet-5-5'])
  const sale = catalogCoverage({ groups: ['cc-sale'], models: older, modelGroups })
  const cc = catalogCoverage({ groups: ['cc'], modelGroups })
  for (const id of ['claude-opus-5-6', 'claude-sonnet-5-6']) {
    assert.equal(sale[id], false)
    assert.equal(cc[id], true)
  }
})

test('GPT-6.3 Astra coverage uses its own gateway entry even when GPT-6.2 Astra is still listed', () => {
  const { modelGroups } = parsePricing(PRICING)
  const id = 'gpt-6.3-astra'
  assert.deepEqual(modelGroups[id], ['codex'])
  assert.equal(catalogCoverage({ groups: ['codex-sale'], modelGroups })[id], false)
  assert.equal(catalogCoverage({ groups: ['azure-officially'], models: new Set(['gpt-6.2-astra']), modelGroups })[id], false)
  assert.equal(catalogCoverage({ groups: ['codex'], modelGroups })[id], true)
})

test('Gemini coverage uses gateway evidence without guessing a token group', () => {
  for (const id of ['gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-4-neon']) {
    const { modelGroups } = parsePricing({
      data: [{ model_name: id, enable_groups: ['gemini'] }],
    })
    assert.deepEqual(modelGroups[id], ['gemini'])
    assert.equal(catalogCoverage({ groups: ['gemini'], modelGroups })[id], true)
    assert.equal(catalogCoverage({ groups: ['codex'], modelGroups })[id], false)
    assert.equal(catalogCoverage({ models: new Set([id]) })[id], true)
    assert.equal(catalogCoverage({ groups: ['codex'] })[id], false)
  }
})

test('an image key ring reads which image engines each key is served', async () => {
  const pricing = {
    data: [
      { model_name: 'gpt-image-2', enable_groups: ['image', 'image-sale'] },
      { model_name: 'gpt-image-2.6-flare', enable_groups: ['image-sale', 'image'] },
      { model_name: 'gpt-image-2.6-sunburst', enable_groups: ['image-sale', 'image'] },
      { model_name: 'MiniMax-H3-Image', enable_groups: ['image'], supported_endpoint_types: ['image-generation'] },
      { model_name: 'MiniMax-H3-Image-Highspeed', enable_groups: ['image'], supported_endpoint_types: ['image-generation'] },
      { model_name: 'deepseek-flash', enable_groups: ['deepseek-officially'] },
    ],
    usable_group: { image: '官方稳定image 聚合', 'image-sale': 'image优惠渠道' },
  }
  const keys = [
    { id: 's', label: 'sale', key: 'sk-image-sale-SSSS', disabled: false },
    { id: 'o', label: 'official', key: 'sk-image-official-OOOO', disabled: false },
    { id: 'r', label: 'revoked', key: 'sk-image-revoked-RRRR', disabled: false },
  ]
  const gpt = ['gpt-image-2', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst']
  const net = gateway({
    pricing,
    groupsByKey: { 'sk-image-sale-SSSS': ['image-sale'], 'sk-image-official-OOOO': ['image'], 'sk-image-revoked-RRRR': 'rejected' },
    modelsByKey: { 'sk-image-sale-SSSS': gpt, 'sk-image-official-OOOO': [...gpt, ...IMAGE_MODEL_IDS.filter(id => id.startsWith('MiniMax-'))] },
  })
  const reader = createGroupReader({ listKeys: async () => keys, getHosts: () => ({ apiHost: 'https://gw.example', statusHost: 'https://status.example' }), fetchImpl: net.fetchImpl, modelIds: IMAGE_MODEL_IDS })
  const reading = await reader.read()
  const served = Object.fromEntries(gpt.map(id => [id, true]))
  assert.deepEqual(reading.keys[0], { id: 's', groups: ['image-sale'], coverage: { ...served, 'MiniMax-H3-Image': false, 'MiniMax-H3-Image-Highspeed': false } })
  assert.deepEqual(reading.keys[1], { id: 'o', groups: ['image'], coverage: { ...served, 'MiniMax-H3-Image': true, 'MiniMax-H3-Image-Highspeed': true } })
  assert.equal(reading.keys[2].rejected, true)
  assert.deepEqual(Object.values(reading.keys[2].coverage), IMAGE_MODEL_IDS.map(() => false))
  // Only the image engines are kept from pricing; a conversation model is not.
  assert.deepEqual(Object.keys(reading.requirements).sort(), [...IMAGE_MODEL_IDS].sort())
  assert.deepEqual(reading.requirements['MiniMax-H3-Image'], ['image'])
  assert.deepEqual(reading.descriptions, { image: '官方稳定image 聚合', 'image-sale': 'image优惠渠道' })
  assert.equal(reader.covers('s', 'MiniMax-H3-Image'), false)
  assert.equal(reader.covers('o', 'MiniMax-H3-Image-Highspeed'), true)
  assert.equal(JSON.stringify(reading).includes('sk-image'), false)
  for (const call of net.calls) assert.equal(call.redirect, 'error')
  // The refusal an image-sale key got for a MiniMax engine on 2026-11-11 names its one group.
  assert.deepEqual(parseSelectedGroups('分组 image-sale 下模型 MiniMax-H3-Image 无可用渠道（distributor），请尝试切换其他分组 (request id: 01M754ZW8JDFJ80RPBXYPKZTRA)'), ['image-sale'])
})

function gateway({ groupsByKey, modelsByKey = {}, pricing = PRICING, fail = {} }) {
  const calls = []
  const fetchImpl = async (url, init) => {
    const key = init.headers?.Authorization?.replace(/^Bearer /u, '')
    calls.push({ url, key, method: init.method ?? 'GET', redirect: init.redirect })
    if (fail[key]) throw new Error('fetch failed')
    if (url.endsWith('/api/pricing')) return json(200, pricing)
    if (url.endsWith('/v1/chat/completions')) {
      if (groupsByKey[key] === 'rejected') return json(401, { error: { message: '无效的令牌' } })
      return json(400, { error: { code: 'model_not_found', message: REFUSAL(groupsByKey[key] ?? []) } })
    }
    if (url.endsWith('/v1/models')) {
      if (groupsByKey[key] === 'rejected') return json(401, { error: { message: '无效的令牌' } })
      return json(200, { data: (modelsByKey[key] ?? []).map(id => ({ id })) })
    }
    return json(404, {})
  }
  return { calls, fetchImpl }
}

const KEYS = [
  { id: 'a', label: 'codex key', key: 'sk-codex-key-AAAA', disabled: false },
  { id: 'b', label: 'cc key', key: 'sk-claude-key-BBBB', disabled: false },
]

test('each key reports its groups and reachable catalog models, with no key material', async () => {
  const net = gateway({ groupsByKey: { 'sk-codex-key-AAAA': ['codex', 'deepseek-officially'], 'sk-claude-key-BBBB': ['cc'] } })
  let now = 1_000
  const reader = createGroupReader({ listKeys: async () => KEYS, getHosts: () => ({ apiHost: 'https://gw.example', statusHost: 'https://status.example' }), fetchImpl: net.fetchImpl, now: () => now })
  const value = await reader.read()
  assert.doesNotMatch(JSON.stringify(value), /sk-(codex|claude)-key/u)
  assert.deepEqual(value.keys.map(key => key.groups), [['codex', 'deepseek-officially'], ['cc']])
  assert.equal(value.keys[0].coverage['claude-opus-5-6'], false)
  assert.equal(value.keys[1].coverage['claude-opus-5-6'], true)
  assert.equal(value.descriptions.cc, 'claude code专用')
  assert.deepEqual(value.requirements['claude-opus-5-6'], ['cc', 'test'])
  // The probe never names a routable model, and nothing follows a redirect.
  const probes = net.calls.filter(call => call.url.endsWith('/v1/chat/completions'))
  assert.equal(probes.length, 2)
  assert.ok(net.calls.every(call => call.redirect === 'error'))
  assert.ok(net.calls.filter(call => call.url.endsWith('/api/pricing')).every(call => call.url.startsWith('https://status.example') && call.key === undefined))

  assert.equal(reader.covers('b', 'claude-opus-5-6'), true)
  assert.equal(reader.covers('a', 'claude-opus-5-6'), false)
  assert.equal(reader.covers('a', 'unknown-model'), undefined)
  assert.deepEqual(reader.groupsOf('b'), ['cc'])
  assert.deepEqual(reader.requiredGroups('claude-haiku-5-5'), ['cc', 'claude-officially'])

  // Cached for the TTL, refreshed when forced or invalidated.
  const before = net.calls.length
  await reader.read()
  assert.equal(net.calls.length, before)
  now += 11 * 60_000
  await reader.read()
  assert.ok(net.calls.length > before)
  const afterExpiry = net.calls.length
  reader.invalidate()
  assert.equal(reader.snapshot(), undefined)
  await reader.read({ force: true })
  assert.ok(net.calls.length > afterExpiry)
})

test('a rejected key reaches nothing; a failed read keeps the last good groups, marked stale', async () => {
  const groupsByKey = { 'sk-codex-key-AAAA': ['codex'], 'sk-claude-key-BBBB': 'rejected' }
  const fail = {}
  const net = gateway({ groupsByKey, fail })
  const reader = createGroupReader({ listKeys: async () => KEYS, getHosts: () => ({ apiHost: 'https://gw.example' }), fetchImpl: net.fetchImpl })
  const first = await reader.read()
  assert.equal(first.keys[1].rejected, true)
  assert.equal(reader.covers('b', 'deepseek-flash'), false)

  fail['sk-codex-key-AAAA'] = true
  const second = await reader.read({ force: true })
  assert.deepEqual(second.keys[0].groups, ['codex'])
  assert.match(second.keys[0].stale.error, /fetch failed/u)
})

test('keys are read concurrently and in order, and a lost probe keeps the model-list evidence', async () => {
  const PROBE_LOST = 'sk-probe-lost-key-DDDD'
  const SLOW = 'sk-slow-key-EEEE'
  const keys = [
    { id: 'slow', label: 'slow', key: SLOW, disabled: false },
    { id: 'lost', label: 'lost', key: PROBE_LOST, disabled: false },
  ]
  let inFlight = 0
  let peak = 0
  const fetchImpl = async (url, init) => {
    const key = init.headers?.Authorization?.replace(/^Bearer /u, '')
    inFlight += 1
    peak = Math.max(peak, inFlight)
    try {
      if (key === SLOW) await new Promise(resolve => { setTimeout(resolve, 40) })
      if (url.endsWith('/api/pricing')) return json(200, PRICING)
      if (url.endsWith('/v1/chat/completions')) {
        if (key === PROBE_LOST) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } })
        return json(400, { error: { message: REFUSAL(['codex']) } })
      }
      return json(200, { data: key === PROBE_LOST ? [{ id: 'deepseek-flash' }] : [] })
    } finally {
      inFlight -= 1
    }
  }
  const reader = createGroupReader({ listKeys: async () => keys, getHosts: () => ({ apiHost: 'https://gw.example' }), fetchImpl })
  const value = await reader.read()
  assert.deepEqual(value.keys.map(key => key.id), ['slow', 'lost'])
  assert.ok(peak >= 3, `requests overlapped (peak ${peak})`)
  assert.deepEqual(value.keys[0].groups, ['codex'])
  // The probe never answered; the model list still says what the key reaches.
  assert.equal(value.keys[1].groups, undefined)
  assert.equal(value.keys[1].coverage['deepseek-flash'], true)
  assert.equal(value.keys[1].coverage['claude-opus-5-6'], false)
})

test('a key is passed over only on evidence, and the active pointer is never moved', () => {
  const usable = [
    { id: 'a', label: 'A', key: 'ka' },
    { id: 'b', label: 'B', key: 'kb' },
    { id: 'c', label: 'C', key: 'kc' },
  ]
  const evidence = { 'a:claude': false, 'b:claude': undefined, 'c:claude': true, 'a:gpt': true }
  const covers = (id, model) => evidence[`${id}:${model}`]
  // The active key serves what it is not known to be excluded from.
  assert.deepEqual(pickKeyForModel('gpt', usable[0], usable, covers), usable[0])
  assert.deepEqual(pickKeyForModel('unknown', usable[0], usable, covers), usable[0])
  // Known excluded: the next key that surely can, ahead of one that may.
  assert.deepEqual(pickKeyForModel('claude', usable[0], usable, covers), { id: 'c', label: 'C', key: 'kc', switchedFrom: { id: 'a', label: 'A' } })
  // With no sure key, one with no evidence either way.
  evidence['c:claude'] = false
  assert.equal(pickKeyForModel('claude', usable[0], usable, covers).id, 'b')
  // With nothing better, the active key, marked uncovered.
  evidence['b:claude'] = false
  assert.deepEqual(pickKeyForModel('claude', usable[0], usable, covers), { ...usable[0], uncovered: true })
  // Ring order starts after the active key.
  evidence['a:claude'] = true
  evidence['c:claude'] = true
  assert.equal(pickKeyForModel('claude', usable[1], usable, covers).id, 'c')
  assert.equal(pickKeyForModel('claude', undefined, usable, covers), undefined)
})

test('stale SLB listings cannot advertise retired Gemini models or grant a key Gemini coverage', () => {
  const { modelGroups, descriptions } = parsePricing({
    data: [
      { model_name: 'gemini-4-carbon', enable_groups: ['gemini-slb', 'gemini'] },
      { model_name: 'gemini-4-argon', enable_groups: ['gemini-slb'] },
      { model_name: 'gemini-3.8-flash', enable_groups: ['gemini-slb'] },
    ],
    usable_group: { 'gemini-slb': 'retired', gemini: 'current' },
  })
  assert.deepEqual(modelGroups, { 'gemini-4-carbon': ['gemini'] })
  assert.deepEqual(descriptions, { gemini: 'current' })
  const models = new Set(['gemini-4-carbon'])
  const old = parseSelectedGroups(REFUSAL(['gemini-slb', 'codex']))
  assert.deepEqual(old, ['codex'])
  assert.equal(catalogCoverage({ groups: old, modelGroups, models })['gemini-4-carbon'], false)
  const mixed = parseSelectedGroups(REFUSAL(['gemini-slb', 'gemini', 'codex']))
  assert.deepEqual(mixed, ['gemini', 'codex'])
  assert.deepEqual(parseSelectedGroups('分组 gemini-slb/gemini 下模型 gemini-4-carbon 无可用渠道'), ['gemini'])
  assert.equal(catalogCoverage({ groups: mixed, modelGroups, models })['gemini-4-carbon'], true)
})

test('a Gemini request prefers a covered key over an unread active key and never falls through to an excluded key', () => {
  const keys = [{ id: 'old' }, { id: 'unknown' }, { id: 'current' }]
  const covers = id => ({ current: true, old: false })[id]
  assert.equal(pickKeyForModel('gemini-4-carbon', keys[1], keys, covers).id, 'current')
  assert.equal(pickKeyForModel('gemini-4-neon', keys[0], keys.slice(0, 2), covers), undefined)
})
