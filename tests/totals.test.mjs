import assert from 'node:assert/strict'
import test from 'node:test'

import { hasPeriodicQuota, quotaSummary, quotaTotalUsd } from '../src/totals.js'
import { parseTokenUsage } from '../src/balance.js'

test('a periodic resetting key uses its period cap instead of remaining plus historical used', () => {
  const monthly = {
    name: '战魂銘人-谢宇楠',
    availableUsd: 412.72,
    usedUsd: 1092.55,
    limitUsd: 500,
    grantedUsd: 1505.27,
    resetPeriod: 'monthly',
    unlimitedQuota: false,
  }
  assert.equal(hasPeriodicQuota(monthly), true)
  assert.deepEqual(quotaSummary(monthly), { totalUsd: 500, periodic: true, period: 'monthly' })
  assert.equal(quotaTotalUsd(monthly), 500)

  // Even after years of cumulative usage, a fresh reset still uses the period cap.
  assert.equal(quotaTotalUsd({ availableUsd: 500, usedUsd: 6000, limitUsd: 500, resetPeriod: 'monthly' }), 500)
  // Period caps also apply to weekly, daily, custom and mixed-case period names, and when usedUsd is omitted.
  assert.deepEqual(quotaSummary({ availableUsd: 120, usedUsd: 800, limitUsd: 200, resetPeriod: 'weekly' }), { totalUsd: 200, periodic: true, period: 'weekly' })
  assert.deepEqual(quotaSummary({ availableUsd: 5, usedUsd: 300, limitUsd: 20, resetPeriod: 'Daily' }), { totalUsd: 20, periodic: true, period: 'daily' })
  assert.deepEqual(quotaSummary({ availableUsd: 620, usedUsd: 1092.55, limitUsd: 500, resetPeriod: 'monthly' }), { totalUsd: 500, periodic: true, period: 'monthly' })
  assert.deepEqual(quotaSummary({ availableUsd: 400, limitUsd: 500, resetPeriod: 'monthly' }), { totalUsd: 500, periodic: true, period: 'monthly' })
  assert.deepEqual(quotaSummary({ availableUsd: 50, usedUsd: 200, limitUsd: 100, resetPeriod: 'yearly' }), { totalUsd: 100, periodic: true, period: 'yearly' })
})

test('a periodic key without a positive limitUsd falls back to remaining plus used', () => {
  assert.deepEqual(quotaSummary({ availableUsd: 42.5, usedUsd: 7.5, resetPeriod: 'monthly' }), { totalUsd: 50, periodic: false, period: undefined })
  assert.deepEqual(quotaSummary({ availableUsd: 42.5, usedUsd: 7.5, limitUsd: 0, resetPeriod: 'monthly' }), { totalUsd: 50, periodic: false, period: undefined })
  assert.equal(hasPeriodicQuota({ availableUsd: 42.5, usedUsd: 7.5, resetPeriod: 'monthly' }), false)
})

test('a non-resetting key totals remaining and used without a period limit', () => {
  const usage = parseTokenUsage({ data: { quota_limit: -1, quota_reset_period: 'never', total_granted: 25_000_000,
    total_available: 20_000_000, total_used: 5_000_000, unlimited_quota: false } })
  assert.equal(usage.limitUsd, undefined)
  assert.equal(hasPeriodicQuota(usage), false)
  assert.deepEqual(quotaSummary(usage), { totalUsd: 50, periodic: false, period: undefined })
  assert.equal(quotaTotalUsd(usage), 50, 'a key does not need a periodic cap to show its remaining plus used quota')
  assert.equal(quotaTotalUsd({ availableUsd: 0, usedUsd: 0 }), 0)
})

test('non-resetting keys ignore stray limits and grants and keep remaining plus used', () => {
  assert.deepEqual(quotaSummary({ availableUsd: 10, usedUsd: 5, limitUsd: 1, grantedUsd: 50 }), { totalUsd: 15, periodic: false, period: undefined })
  assert.deepEqual(quotaSummary({ availableUsd: 10, usedUsd: 5, limitUsd: 1, resetPeriod: ' never ' }), { totalUsd: 15, periodic: false, period: undefined })
  assert.equal(quotaTotalUsd({ availableUsd: 20, usedUsd: 5, grantedUsd: 99 }), 25)
})

test('an unlimited or partly read non-periodic key has no quota amount', () => {
  // An unlimited key's remaining figure is not a balance, however large.
  assert.deepEqual(quotaSummary({ unlimitedQuota: true, availableUsd: 1_000_000, usedUsd: 1_000_000, limitUsd: 500, resetPeriod: 'monthly' }), {
    totalUsd: undefined,
    periodic: false,
    period: undefined,
  })
  assert.equal(quotaTotalUsd({ availableUsd: 9.5 }), undefined)
  assert.equal(quotaTotalUsd({ limitUsd: 12, grantedUsd: 50 }), undefined)
  assert.equal(quotaTotalUsd(undefined), undefined)
})
