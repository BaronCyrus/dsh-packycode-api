/**
 * The settings card that turns one session into a numbers-only diagnosis a
 * user can copy into a bug report. The host builds the text; this card only
 * picks the session, shows the result and copies it.
 *
 * @module dsh-packycode-api/client-diagnostics
 */

import * as react from 'react'

const pad = value => String(value).padStart(2, '0')

/** The picker's local date and time; the report itself keeps UTC ISO times. */
function localTime(iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const messageOf = failure => (failure instanceof Error ? failure.message : String(failure))

const STAGES = { startup: 'codexStartup', 'before-tool': 'codexBeforeTool', 'tool-started': 'codexDuringTool', 'after-tool': 'codexAfterTool' }
const REASONS = { 'client-policy': 'codexPolicy', 'plan-access': 'codexPlanAccess', 'test-message': 'codexTestMessage', forbidden: 'codexForbidden' }
const PURPOSES = { chat: 'codexChat', 'session-title': 'codexTitle', 'auto-review': 'codexReview', compaction: 'codexCompaction' }
const OUTCOMES = {
  pending: 'codexPending', recovered: 'codexRecovered', failed: 'codexRetryFailed', cancelled: 'codexCancelled',
  confirmed: 'codexSteerConfirmed', unconfirmed: 'codexSteerUnconfirmed',
}
const ORIGINS = {
  fresh: 'codexNewThread', continued: 'codexContinuedThread', history: 'codexHistoryThread',
  'cross-model': 'codexMixedThread', checkpoint: 'codexSummaryThread', 'multiple-inputs': 'codexMultipleInputs',
}

function CodexWindow({ usage, t }) {
  if (!usage?.cliContextWindow) return null
  return <div className="pkc-callout">
    <b>Codex CLI · {usage.model}</b>
    <div className="pkc-meta">{[
      ['codexConfiguredWindow', usage.contextWindow], ['codexEffectiveWindow', usage.cliContextWindow],
      ['codexLastInput', usage.lastRequestInputTokens], ['codexThreadInput', usage.threadInputTokens],
    ].filter(([, n]) => Number.isSafeInteger(n)).map(([label, n]) => t(label) + ' ' + n.toLocaleString('en-US')).join(' · ')}</div>
  </div>
}

function CodexEventStatus({ event, t }) {
  const idle = event.kind === 'idle-timeout'
  const outcome = idle && !event.retry ? 'codexStopped' : OUTCOMES[event.outcome]
  const ok = event.outcome === 'confirmed' || event.outcome === 'recovered'
  const neutral = event.outcome === 'pending' || event.outcome === 'cancelled' || (event.retry && !outcome)
  const label = event.kind === 'steering'
    ? [t('codexSteering'), event.confirmed + '/' + event.submitted]
    : [event.status && 'HTTP ' + event.status,
      idle && t('codexIdleTimeout'), idle && event.timeoutMs && event.timeoutMs / 1000 + 's',
      event.retry && t(idle ? 'codexReattach' : event.retrySource === 'continuation' ? 'codexContinue' : 'codexRetry'),
      event.attempt && '#' + event.attempt,
      !event.retry && event.kind === 'transport' && !event.cause && t(event.stage === 'before-tool' ? 'codexRetryFailed' : 'codexInterrupted'),
      event.kind === 'transport' && event.cause && t('codexCause_' + event.cause),
      REASONS[event.kind] && t(REASONS[event.kind])]
  return <span className="pkc-chip" data-tone={ok ? 'success' : neutral ? 'neutral' : 'danger'}>
    {[...label, outcome && t(outcome)].filter(Boolean).join(' · ')}
  </span>
}

function CodexIncidents({ events, t }) {
  if (!events?.length) return null
  return <div className="pkc-callout">
    <b>{t('codexDiagnosis')}</b>
    <p className="pkc-note">{t('codexDiagHint')}</p>
    {[...events].reverse().map((event, i) => <div key={i} className="pkc-codex-event">
      <div className="pkc-status">
        {Object.hasOwn(PURPOSES, event.purpose) && <b>{t(PURPOSES[event.purpose])}</b>}
        {Object.hasOwn(ORIGINS, event.threadOrigin) && <span>{t(ORIGINS[event.threadOrigin])}</span>}
        <CodexEventStatus event={event} t={t} />
        {STAGES[event.stage] && <span>{t(STAGES[event.stage])}</span>}
      </div>
      <div className="pkc-meta">{[localTime(event.time), event.model, event.reasoningEffort, event.serviceTier,
        event.toolCount && event.kind !== 'steering' && t('codexReceiptCount') + ' ' + event.toolCount,
        event.groups?.join(' / '), event.cliVersion && 'Codex ' + event.cliVersion, event.transport].filter(Boolean).join(' · ')}</div>
      {event.turnStatus && <div className="pkc-meta">{[
        event.nativeCode, event.pendingAction && t('codexPendingAction'), event.awaitingDecision && t('codexAwaitingDecision'),
        t(event.threadRetained ? 'codexRetained' : 'codexNotRetained'),
      ].filter(Boolean).join(' · ')}</div>}
      {event.requestId && <span className="pkc-mono">Request ID {event.requestId}</span>}
    </div>)}
  </div>
}

export function DiagnosticsCard({ call, t }) {
  const [sessions, setSessions] = react.useState()
  const [selected, setSelected] = react.useState('')
  const [report, setReport] = react.useState()
  const [busy, setBusy] = react.useState(false)
  const [error, setError] = react.useState()
  const [copied, setCopied] = react.useState()
  const area = react.useRef(null)
  const mounted = react.useRef(true)
  react.useEffect(() => () => { mounted.current = false }, [])

  const loadSessions = react.useCallback(() => {
    setError(undefined)
    return call('diagnostics/sessions')
      .then(value => {
        if (!mounted.current) return
        const list = Array.isArray(value?.sessions) ? value.sessions : []
        setSessions(list)
        setSelected(current => (list.some(item => item.id === current) ? current : list[0]?.id ?? ''))
      })
      .catch(failure => { if (mounted.current) setError(messageOf(failure)) })
  }, [call])
  react.useEffect(() => { void loadSessions() }, [loadSessions])

  const generate = () => {
    if (selected === '') return
    setBusy(true)
    setError(undefined)
    setCopied(undefined)
    call('diagnostics/session', { sessionId: selected })
      .then(value => { if (mounted.current) setReport({ text: JSON.stringify(value, null, 2), codex: value.codex, usage: value.codexUsage }) })
      .catch(failure => { if (mounted.current) setError(messageOf(failure)) })
      .finally(() => { if (mounted.current) setBusy(false) })
  }

  /** Copy through the clipboard API, or select everything for a manual copy. */
  const copy = () => {
    if (report === undefined) return
    const selectAll = () => {
      area.current?.focus?.()
      area.current?.select?.()
      if (mounted.current) setCopied('selected')
    }
    const clipboard = globalThis.navigator?.clipboard
    if (typeof clipboard?.writeText !== 'function') {
      selectAll()
      return
    }
    clipboard.writeText(report.text).then(() => { if (mounted.current) setCopied('copied') }, selectAll)
  }

  const label = item => [localTime(item.createdAt), item.folder ?? t('diagNoFolder'), item.live ? t('diagLive') : undefined].filter(Boolean).join(' · ')

  return <section className="pkc-card">
    <header className="pkc-head">
      <h3 className="pkc-title">{t('diagTitle')}</h3>
      <span className="pkc-actions">
        <button className="pkc-btn" type="button" disabled={busy} onClick={() => { void loadSessions() }}>{t('refresh')}</button>
      </span>
    </header>
    <p className="pkc-note">{t('diagIntro')}</p>
    {sessions !== undefined && sessions.length === 0 && <p className="pkc-note">{t('diagNoSessions')}</p>}
    {sessions !== undefined && sessions.length > 0 && <div className="pkc-form">
      <select className="pkc-input pkc-diag-session" aria-label={t('diagSession')} value={selected} disabled={busy}
        onChange={event => { setSelected(event.target.value); setReport(undefined); setCopied(undefined) }}>
        {sessions.map(item => <option key={item.id} value={item.id}>{label(item)}</option>)}
      </select>
      <button className="pkc-btn" data-variant="primary" data-size="md" type="button" disabled={busy || selected === ''} onClick={generate}>
        {busy ? t('diagGenerating') : t('diagGenerate')}
      </button>
    </div>}
    {report !== undefined && <>
      <CodexWindow usage={report.usage} t={t} />
      <CodexIncidents events={report.codex} t={t} />
      <textarea ref={area} className="pkc-input pkc-mono pkc-diag-text" readOnly rows={14} value={report.text} aria-label={t('diagReport')} />
      <div className="pkc-form">
        <button className="pkc-btn" type="button" onClick={copy}>{copied === 'copied' ? t('diagCopied') : t('diagCopy')}</button>
        {copied === 'selected' && <span className="pkc-note">{t('diagSelected')}</span>}
      </div>
      <p className="pkc-note">{t('diagPrivacy')}</p>
    </>}
    {error !== undefined && <p className="pkc-error" role="alert">{`${t('diagError')}: ${error}`}</p>}
  </section>
}
