import * as react from 'react'

import { quotaSummary } from './totals.js'

/** Balance reads never own the key editor's busy state. Ignore superseded
 * replies even when the RPC transport cannot cancel an outstanding read. */
export function useSettingsBalance(call, endpoint) {
  const [balance, setBalance] = react.useState()
  const [loading, setLoading] = react.useState(false)
  const [error, setError] = react.useState()
  const pending = react.useRef()
  const actions = react.useMemo(() => {
    const cancel = () => {
      const previous = pending.current
      pending.current = undefined
      previous?.controller?.abort()
    }
    const clear = () => {
      cancel()
      setLoading(false)
      setError(undefined)
      setBalance(undefined)
    }
    const read = async (force = false) => {
      cancel()
      const request = { controller: typeof AbortController === 'function' ? new AbortController() : undefined }
      pending.current = request
      setLoading(true)
      setError(undefined)
      try {
        const value = await call(endpoint, { force }, request.controller?.signal)
        if (pending.current === request) setBalance(value)
      } catch (failure) {
        if (pending.current === request) setError(String(failure?.message ?? failure).slice(0, 200))
      } finally {
        if (pending.current === request) {
          pending.current = undefined
          setLoading(false)
        }
      }
    }
    return { read, clear, cancel }
  }, [call, endpoint])
  react.useEffect(() => actions.cancel, [actions])
  return { balance, loading, error, read: actions.read, clear: actions.clear }
}

export const fill = (text, values) => text.replace(/\{(\w+)\}/gu, (match, name) => values[name] === undefined ? match : String(values[name]))

export function formatUsd(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(value) }
  catch { return `$${value.toFixed(2)}` }
}

export function readTime(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—'
  try { return new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) }
  catch { return new Date(ms).toISOString().slice(11, 16) }
}

const RESET_KEYS = { monthly: 'resetMonthly', weekly: 'resetWeekly', daily: 'resetDaily', never: 'resetNever' }
const PERIOD_LIMIT_KEYS = { monthly: 'periodLimitMonthly', weekly: 'periodLimitWeekly', daily: 'periodLimitDaily' }

function quotaLabels(quota, usage, t) {
  if (usage?.source === 'billing') return { used: t('keyCumulativeUsed') }
  if (!quota.periodic) return { limit: t('accountLimit'), used: t('keyUsed') }
  const limitKey = Object.hasOwn(PERIOD_LIMIT_KEYS, quota.period) ? PERIOD_LIMIT_KEYS[quota.period] : 'periodLimit'
  return { limit: t(limitKey), used: t('keyCumulativeUsed') }
}

/** The same quota presentation for conversation and image credential records. */
export function KeyBalance({ row, t }) {
  if (!row) return null
  const usage = row?.usage
  const quota = quotaSummary(usage)
  const labels = quotaLabels(quota, usage, t)
  const remainingFigure = usage?.unlimitedQuota === true
    ? [t('keyRemaining'), t('keyUnlimited')]
    : usage?.availableUsd === undefined ? undefined : [t('keyRemaining'), formatUsd(usage.availableUsd)]
  const usedFigure = usage?.usedUsd === undefined ? undefined : [labels.used, formatUsd(usage.usedUsd)]
  const limitFigure = quota.totalUsd === undefined ? undefined : [labels.limit, formatUsd(quota.totalUsd)]
  const figures = (quota.periodic
    ? [remainingFigure, limitFigure, usedFigure]
    : [remainingFigure, usedFigure, limitFigure]).filter(Boolean)
  const resetKey = typeof usage?.resetPeriod === 'string' ? usage.resetPeriod.trim().toLowerCase() : undefined
  const meta = usage?.source === 'billing' ? t('billingBalance') : [
    usage?.name === undefined ? t('keyNameUnknown') : `${t('keyName')} ${usage.name}`,
    resetKey !== undefined && Object.hasOwn(RESET_KEYS, resetKey) ? t(RESET_KEYS[resetKey]) : undefined,
  ].filter(Boolean).join(' · ')
  const share = usage?.unlimitedQuota !== true && quota.totalUsd > 0 && Number.isFinite(usage?.availableUsd)
    ? Math.max(0, Math.min(1, usage.availableUsd / quota.totalUsd)) : undefined
  return <>
    <span className="pkc-meta">{meta}</span>
    {figures.length > 0 ? <div className="pkc-figures">
      {figures.map(([label, value]) => <span key={label}>{label}<b>{value}</b></span>)}
    </div> : <span className="pkc-meta">{row?.error === undefined ? t('keyNoBalance') : `${t('loadFailed')}: ${row.error}`}</span>}
    {share !== undefined && <div className="pkc-bar" data-level={share < 0.1 ? 'low' : share < 0.3 ? 'warn' : 'ok'} role="presentation">
      <span style={{ width: `${Math.round(share * 100)}%` }} />
    </div>}
    {row?.stale !== undefined && <span className="pkc-warn">{fill(t('staleNote'), { time: readTime(row.stale.fetchedAt), error: row.stale.error ?? '' })}</span>}
  </>
}

/**
 * A composer quota figure with the same details for either key ring. The help
 * cursor marks it; hovering or focusing it shows the key, its account, the
 * remaining, used and total quota and when it was read, and asks the caller
 * for an unforced read.
 * @param props.copy - the ring's own lines: `title`, `key`, `failed`, `loading`.
 * @param props.empty - what the figure shows while the remaining quota is unknown.
 * @param props.align - `end` opens the details leftward, for the composer's right side.
 */
export function QuotaHover({ row, fetchedAt, loading = false, failed = false, empty, copy, align, onRefresh, t }) {
  const tooltipId = react.useId()
  const usage = row?.usage
  const unlimited = usage?.unlimitedQuota === true
  const quota = quotaSummary(usage)
  const labels = quotaLabels(quota, usage, t)
  const remaining = unlimited ? t('keyUnlimited') : formatUsd(usage?.availableUsd)
  const stale = usage !== undefined && (failed || row.stale !== undefined)
  const display = remaining ?? empty
  const usedLine = `${labels.used}: ${formatUsd(usage?.usedUsd) ?? '—'}`
  const limitLine = labels.limit === undefined ? t('billingBalance')
    : `${labels.limit}: ${unlimited ? t('keyUnlimited') : formatUsd(quota.totalUsd) ?? '—'}`
  const details = [
    copy.title,
    row?.label ? `${copy.key}: ${row.label}` : undefined,
    copy.route,
    usage?.name ? `${t('keyName')}: ${usage.name}` : undefined,
    `${t('keyRemaining')}: ${remaining ?? '—'}`,
    ...(quota.periodic ? [limitLine, usedLine] : [usedLine, limitLine]),
    stale ? fill(t('composerStale'), { time: readTime(row.stale?.fetchedAt ?? fetchedAt) })
      : failed || row?.error ? copy.failed
        : loading ? copy.loading
          : fetchedAt === undefined ? undefined : fill(t('quotaReadAt'), { time: readTime(fetchedAt) }),
  ].filter(Boolean).join('\n')
  const refresh = () => { onRefresh?.() }
  return <span className="pkc-quota" data-align={align}>
    <span className="pkc-composer pkc-quota-value" role="status" tabIndex={0}
      aria-label={`${copy.title}: ${stale ? '≈' : ''}${display}`} aria-describedby={tooltipId}
      onMouseEnter={refresh} onFocus={refresh}>
      {stale ? `≈${display}` : display}
    </span>
    <span className="pkc-quota-tooltip" id={tooltipId} role="tooltip">{details}</span>
  </span>
}
