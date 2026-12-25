/**
 * The quota total and progress basis one key shows.
 *
 * PackyCode's `/api/usage/token/` resets `total_available` back to `quota_limit`
 * on each reset period (`monthly`, `weekly`, `daily`, …), while `total_used`
 * keeps accumulating across history. For periodic keys with a positive
 * `limitUsd`, the displayed quota and progress denominator are `limitUsd` so
 * historical spend never shrinks the current period's progress bar. For
 * non-resetting keys (`quota_reset_period: 'never'`, `quota_limit: -1`) or
 * keys without a positive period cap, the displayed total stays remaining plus
 * used. The billing fallback has no reset information, so it cannot tell us
 * the cap. Settings shows each key on its own row and adds nothing across keys:
 * an API key cannot read the PackyCode account's own balance, and an unlimited
 * key has no amount to add.
 *
 * @module dsh-packycode-api/totals
 */

const amount = value => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)

function normalizedPeriod(usage) {
  if (typeof usage?.resetPeriod !== 'string') return undefined
  const value = usage.resetPeriod.trim().toLowerCase()
  return value === '' ? undefined : value
}

/** True when a key resets periodically and reports a positive per-period cap. */
export function hasPeriodicQuota(usage) {
  if (usage?.unlimitedQuota === true) return false
  const period = normalizedPeriod(usage)
  if (period === undefined || period === 'never') return false
  const limit = amount(usage?.limitUsd)
  return limit !== undefined && limit > 0
}

/**
 * Displayed quota cap and whether it represents a periodic reset cap.
 * @returns `{ totalUsd, periodic, period }`.
 */
export function quotaSummary(usage) {
  if (usage?.unlimitedQuota === true || usage?.source === 'billing') {
    return { totalUsd: undefined, periodic: false, period: undefined }
  }
  if (hasPeriodicQuota(usage)) {
    return { totalUsd: amount(usage.limitUsd), periodic: true, period: normalizedPeriod(usage) }
  }
  const remaining = amount(usage?.availableUsd)
  const used = amount(usage?.usedUsd)
  if (remaining === undefined || used === undefined) return { totalUsd: undefined, periodic: false, period: undefined }
  return { totalUsd: amount(Number((remaining + used).toFixed(6))), periodic: false, period: undefined }
}

/** Displayed key quota: periodic `limitUsd` when resetting, otherwise remaining plus used. */
export function quotaTotalUsd(usage) {
  return quotaSummary(usage).totalUsd
}
