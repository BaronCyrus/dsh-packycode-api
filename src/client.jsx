/**
 * Browser half: the PackyCode settings page and the composer balance chip.
 *
 * Every number here comes from a host RPC channel; no key material crosses
 * the connection, and each read is a bounded projection
 * the host built.
 *
 * @module dsh-packycode-api/client
 */

import * as react from 'react'

import communityQr from '../docs/assets/qq-group.jpeg'
import { ANTIGRAVITY_CLI_CHANNEL } from './antigravity-cli-rpc.js'
import { ANTIGRAVITY_MODELS, GEMINI_GROUP } from './antigravity-models.js'
import { compareSemver } from './semver.js'
import { en, zh } from './client-copy.js'
import { STYLE } from './client-style.js'
import { GPT_MODEL_IDS, isGptResponsesModel, usesCodexCli } from './gpt-fast-mode.js'
import { GPT_CONTEXT_WINDOWS } from './gpt-settings.js'
import { installImagePresentation, PackyCodeImagesCard, PackyCodeImageShortcut } from './client-images.jsx'
import { fill, KeyBalance, QuotaHover, useSettingsBalance } from './client-balance.jsx'
import { KeyRenameForm, useKeyRename } from './client-key-rename.jsx'
import { DiagnosticsCard } from './client-diagnostics.jsx'
import { installGeminiTerminalReview } from './client-gemini-terminal.jsx'
import { CLAUDE_TASKS, claudeTaskNode } from './claude-tasks.js'
import { ClaudeTaskList, ClaudeToolCard } from './client-claude-tool.jsx'
import { CodexToolCard } from './client-codex-tool.jsx'

const NS = 'settings.packyCodeApi'
const PROVIDER = 'packycode'
const CHANNEL = '/packycode-api'
const REFRESH_MS = 60_000
/** PackyCode registration through the author's invite link, offered only until a key is stored. */
const INVITE_URL = 'https://www.packyapi.ai/register?aff=Im3l'
/** How long after a search change the panel re-reads what DSH applied (the patch hot-reloads). */
const SEARCH_SETTLE_MS = 1_500
/** While the CLI installs, the panel polls its status this often. */
const INSTALL_POLL_MS = 2_000
/** The auto review counts are re-read this often while the page is open. */
const REVIEW_POLL_MS = 5_000
const CLAUDE_MODELS = ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']
const OWN_SEARCH_IDS = { auto: 'packycode-api-auto', packycode: 'packycode-api' }
const FOREIGN_NAMES = { codex: 'Codex', kimi: 'Kimi' }
/** The catalog's models by family, for the "reaches" line under each key. */
const MODEL_FAMILIES = [
  ['DeepSeek', ['deepseek-flash', 'deepseek-v4-pro']],
  ['GPT', GPT_MODEL_IDS],
  ['Grok', ['grok-4.7']],
  ['Hunyuan', ['hy4']],
  ['Gemini', Object.keys(ANTIGRAVITY_MODELS)],
  ['Claude', ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']],
  // Not in the picker: auto review's classifier.
  ['Jev', ['jev-1.14.0']],
]

// ── helpers ─────────────────────────────────────────────────────────────────

/**
 * Bind a DSH host channel. The transport drops an
 * `undefined` payload and the channel's envelope requires the field, so every
 * call carries an object.
 */
function channelCaller(rpc, channel) {
  return (endpoint, payload = {}, signal) => rpc.call(channel, endpoint, payload, signal).then(response => {
    if (!response?.ok) throw Object.assign(new Error(response?.error?.message ?? 'DSH RPC failed'), { code: response?.error?.code })
    return response.value
  })
}

const useCaller = (rpc, channel) => react.useMemo(() => channelCaller(rpc, channel), [rpc, channel])

function clearMessage(error) {
  const text = typeof error?.message === 'string' && error.message.length > 0 ? error.message : String(error)
  return text.length > 200 ? text.slice(0, 200) : text
}

const GPT_CONTEXT_PANE = 'packycode-gpt-context'

function notifyWindow(name) {
  if (typeof window.dispatchEvent !== 'function') return
  window.dispatchEvent(typeof Event === 'function' ? new Event(name) : { type: name })
}

/** Last host-confirmed GPT settings snapshot per RPC instance, avoiding flicker when reopening the model menu. */
const gptStateCache = new WeakMap()

function useGptSettings(rpc, enabled, reportFailure) {
  const call = useCaller(rpc, CHANNEL)
  const [state, setState] = react.useState(() => (enabled ? gptStateCache.get(rpc) : undefined))
  const [unavailable, setUnavailable] = react.useState(false)
  const [busy, setBusy] = react.useState(false)
  const [error, setError] = react.useState()
  const generation = react.useRef(0)

  react.useEffect(() => {
    if (!enabled) {
      generation.current += 1
      setState(undefined)
      setUnavailable(false)
      setError(undefined)
      return undefined
    }
    let live = true
    setState(gptStateCache.get(rpc))
    const read = () => {
      const current = ++generation.current
      call('gpt/status').then(value => {
        if (live && generation.current === current) {
          gptStateCache.set(rpc, value)
          setUnavailable(false)
          setState(value)
        }
      }).catch(() => {
        if (live && generation.current === current) {
          setState(undefined)
          setUnavailable(true)
        }
      })
    }
    read()
    window.addEventListener('packycode-gpt-updated', read)
    return () => {
      live = false
      generation.current += 1
      window.removeEventListener('packycode-gpt-updated', read)
    }
  }, [call, rpc, enabled])

  const update = (patch, failureLabel, onSaved) => {
    if (busy || state?.writable !== true) return
    const current = ++generation.current
    setBusy(true)
    setError(undefined)
    call('gpt/update', patch)
      .then(value => {
        gptStateCache.set(rpc, value)
        if (generation.current === current) {
          setState(value)
          onSaved?.()
        }
        notifyWindow('packycode-gpt-updated')
      })
      .catch(failure => {
        const message = `${failureLabel}: ${clearMessage(failure)}`
        if (generation.current === current) {
          if (typeof reportFailure === 'function') reportFailure(message)
          else setError(message)
        }
      })
      .finally(() => setBusy(false))
  }

  return { state, unavailable, busy, error, update }
}

/** Which catalog families a key reaches, from its per-model coverage. */
function reachOf(coverage) {
  return MODEL_FAMILIES.flatMap(([name, models]) => {
    const known = models.filter(id => typeof coverage?.[id] === 'boolean')
    if (known.length === 0) return []
    const reached = known.filter(id => coverage[id] === true)
    const state = reached.length === 0 ? 'no' : reached.length === known.length ? 'ok' : 'partial'
    return [{ name, state, reached, missing: known.filter(id => coverage[id] === false) }]
  })
}

// ── primitives ──────────────────────────────────────────────────────────────

function Card({ title, aside, children }) {
  return (
    <section className="pkc-card">
      <header className="pkc-head">
        <h3 className="pkc-title">{title}</h3>
        {aside}
      </header>
      {children}
    </section>
  )
}

function Button({ variant, size, children, ...rest }) {
  return <button type="button" className="pkc-btn" data-variant={variant} data-size={size} {...rest}>{children}</button>
}

function Toggle({ checked, disabled, className, onChange, ...rest }) {
  return (
    <button
      type="button"
      role="switch"
      className={className ? `pkc-switch ${className}` : 'pkc-switch'}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
      {...rest}
    >
      <span className="pkc-switch-thumb" />
    </button>
  )
}

function Segmented({ label, options, value, disabled, onChange }) {
  return (
    <div className="pkc-seg" role="radiogroup" aria-label={label}>
      {options.map(option => (
        <button
          type="button"
          role="radio"
          key={option.value}
          aria-checked={value === option.value}
          disabled={disabled}
          onClick={() => value !== option.value && onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

// ── accounts and keys ───────────────────────────────────────────────────────

/** A key's groups and what they reach. */
function KeyGroups({ group, descriptions, loading, t }) {
  if (group === undefined) {
    return loading ? <span className="pkc-meta">{t('groupsChecking')}</span> : null
  }
  if (group.rejected === true) return <span className="pkc-error">{t('groupsRejected')}</span>
  const reach = reachOf(group.coverage)
  const names = Array.isArray(group.groups) ? group.groups : []
  return (
    <>
      <div className="pkc-groups">
        <span className="pkc-label">{t('groupsTitle')}</span>
        {names.length === 0
          ? <span className="pkc-meta">{group.error === undefined ? '—' : `${t('groupsUnknown')}: ${group.error}`}</span>
          : names.map(name => <span className="pkc-tag" key={name} title={descriptions?.[name] ?? name}>{name}</span>)}
      </div>
      {reach.length > 0 && (
        <div className="pkc-reach">
          {reach.map(family => (
            <span
              key={family.name}
              data-state={family.state}
              title={[...family.reached.map(id => `✓ ${id}`), ...family.missing.map(id => `✗ ${id}`)].join('\n')}
            >
              {family.state === 'ok' ? '✓' : family.state === 'partial' ? '◐' : '✕'} {family.name}
              {family.state === 'partial' && ` (${t('groupsPartial')})`}
            </span>
          ))}
        </div>
      )}
      <ClaudeRoute group={group} t={t} />
      {names.length > 0 && (usesCodexCli(names) || reach.some(family => family.name === 'GPT' && family.reached.length > 0)) &&
        <div className="pkc-groups">
          <span className="pkc-chip" data-tone={usesCodexCli(names) ? 'info' : 'neutral'}
            title={t(usesCodexCli(names) ? 'keyCodexHint' : 'keyGptHttpHint')}>
            {t(usesCodexCli(names) ? 'keyCodexCli' : 'keyGptHttp')}
          </span>
        </div>}
      {names.includes(GEMINI_GROUP) && <p className="pkc-note">{t('keyAntigravityHint')}{' '}
        <a className="pkc-link" href="https://docs.packyapi.com/docs/cli/9-antigravity.html" target="_blank" rel="noopener noreferrer">{t('agyInstallGuide')}</a>
      </p>}
      {group.stale !== undefined && <span className="pkc-meta">{t('groupsStale')}</span>}
    </>
  )
}

/** Which transport this key's Claude requests take, when the key reaches Claude. */
function ClaudeRoute({ group, t }) {
  const route = group.claudeTransport
  if (route === undefined || !CLAUDE_MODELS.some(id => group.coverage?.[id] === true)) return null
  const hint = route.transport !== 'cli'
    ? t('keyClaudeHttpHint')
    : route.reason === 'unknown'
      ? t('keyClaudeCliUnreadHint')
      : fill(t('keyClaudeCliHint'), { groups: (route.groups ?? []).join(' / ') || 'cc' })
  return (
    <div className="pkc-groups">
      <span className="pkc-chip" data-tone={route.transport === 'cli' ? 'info' : 'neutral'} title={hint}>
        {route.transport === 'cli' ? t('keyClaudeCli') : t('keyClaudeHttp')}
      </span>
    </div>
  )
}

function KeyRow({ entry, row, group, descriptions, groupsLoading, busy, rename, onAction, t }) {
  const editing = rename.renaming?.id === entry.id

  return (
    <div className="pkc-row">
      <div className="pkc-row-top">
        <span className="pkc-row-name">
          {editing
            ? <KeyRenameForm rename={rename} busy={busy} t={t} />
            : <span className="pkc-name">{entry.label}</span>}
          {entry.active && <span className="pkc-chip" data-tone="success">{t('keyActive')}</span>}
          {entry.disabled && <span className="pkc-chip" data-tone="danger">{entry.disabledReason ? `${t('keyDisabled')} · ${entry.disabledReason}` : t('keyDisabled')}</span>}
        </span>
        {!editing && (
          <span className="pkc-actions">
            {!entry.active && !entry.disabled && <Button disabled={busy} onClick={() => onAction('keys/select', { id: entry.id })}>{t('keyUse')}</Button>}
            {entry.disabled && <Button disabled={busy} onClick={() => onAction('keys/enable', { id: entry.id })}>{t('keyEnable')}</Button>}
            <Button variant="ghost" disabled={busy} onClick={() => rename.start(entry)}>{t('keyRename')}</Button>
            <Button variant="danger" disabled={busy} onClick={() => onAction('keys/remove', { id: entry.id })}>{t('keyRemove')}</Button>
          </span>
        )}
      </div>
      <KeyBalance row={row} t={t} />
      <KeyGroups group={group} descriptions={descriptions} loading={groupsLoading} t={t} />
    </div>
  )
}

/**
 * Where to get a key, for a profile that has none. A new-window link: the
 * desktop shell hands http(s) window opens to the system browser, and a web
 * profile opens a new tab.
 */
function RegisterInvite({ t }) {
  return (
    <p className="pkc-note">
      {t('inviteLead')}{' '}
      <a className="pkc-link" href={INVITE_URL} target="_blank" rel="noopener noreferrer">{t('inviteLink')}</a>
    </p>
  )
}

function AccountsCard({ call, t, onAutoReadChange }) {
  const [status, setStatus] = react.useState()
  const { balance, loading: balanceLoading, error: balanceError, read: readBalance, clear: clearBalance } = useSettingsBalance(call, 'balance')
  const [groups, setGroups] = react.useState()
  const [groupsLoading, setGroupsLoading] = react.useState(false)
  const [busy, setBusy] = react.useState(true)
  const [error, setError] = react.useState()
  const [draft, setDraft] = react.useState({ key: '', label: '' })
  const generation = react.useRef(0)

  // Reads and mutations return the authoritative key list. Never await the
  // gateway to display it or to let a completed edit release its controls.
  const requestStatus = react.useCallback(async (endpoint, payload, manual = false) => {
    const current = ++generation.current
    const saving = endpoint !== 'status'
    setBusy(true)
    setError(undefined)
    setGroupsLoading(false)
    try {
      const next = await call(endpoint, payload)
      if (generation.current !== current) return false
      setStatus(next)
      const autoRead = next.composerBalance?.autoReadSettingsBalance !== false
      onAutoReadChange(next.composerBalance?.autoReadSettingsBalance)
      if (next.keys?.length) {
        setGroupsLoading(true)
        void call('groups', { force: manual })
          .then(value => { if (generation.current === current) setGroups(value) })
          .catch(() => undefined)
          .finally(() => { if (generation.current === current) setGroupsLoading(false) })
        if (manual || autoRead) void readBalance(manual || saving)
        else clearBalance()
      } else {
        setGroups(undefined)
        clearBalance()
      }
      return true
    } catch (failure) {
      if (generation.current === current) setError({ kind: saving ? 'save' : 'read', message: clearMessage(failure) })
      return false
    } finally {
      if (generation.current === current) setBusy(false)
    }
  }, [call, readBalance, clearBalance, onAutoReadChange])

  react.useEffect(() => {
    void requestStatus('status')
    return () => {
      generation.current += 1
    }
  }, [requestStatus])

  const addKey = event => {
    event.preventDefault()
    if (busy || draft.key.trim() === '') return
    void requestStatus('keys/add', draft).then(saved => { if (saved) setDraft({ key: '', label: '' }) })
  }

  const rename = useKeyRename(({ id, label }) => requestStatus('keys/rename', { id, label }))
  const composerBalanceLabelId = react.useId()
  const settingsBalanceLabelId = react.useId()
  const composerBalance = status?.composerBalance
  const showComposerBalance = composerBalance === undefined ? true : composerBalance.showComposerBalance !== false
  const composerWritable = status === undefined
    ? false
    : composerBalance === undefined
      ? status.writable === true
      : composerBalance.writable === true

  const updateBalanceSettings = patch => {
    if (busy || !composerWritable) return
    const current = generation.current
    setBusy(true)
    setError(undefined)
    return call('composer/update', patch)
      .then(
        value => {
          if (generation.current !== current) return
          setStatus(current => (current === undefined ? current : { ...current, composerBalance: value }))
          if (patch.autoReadSettingsBalance !== undefined) {
            onAutoReadChange(value.autoReadSettingsBalance)
            if (!value.autoReadSettingsBalance) clearBalance()
            else if (status.keys?.length) void readBalance()
          } else {
            window.dispatchEvent(new Event('packycode-composer-updated'))
            window.dispatchEvent(new Event('packycode-images-updated'))
          }
        },
        failure => { if (generation.current === current) setError({ kind: 'save', message: clearMessage(failure) }) },
      )
      .finally(() => { if (generation.current === current) setBusy(false) })
  }

  const keys = status?.keys ?? []
  const rows = balance?.keys ?? []
  return (
    <Card
      title={t('accountsTitle')}
      aside={(
        <span className="pkc-actions">
          <Button disabled={busy} onClick={() => requestStatus('status', {}, true)}>{busy ? t('refreshing') : t('refresh')}</Button>
          {keys.length > 0 && <Button variant="danger" disabled={busy} onClick={() => requestStatus('keys/remove-all', {})}>{t('removeAll')}</Button>}
        </span>
      )}
    >
      {status === undefined
        ? busy && <p className="pkc-note" role="status">{t('keysLoading')}</p>
        : keys.length === 0
        ? (
          <>
            <p className="pkc-note">{t('empty')}</p>
            <RegisterInvite t={t} />
          </>
        )
        : (
          <>
            {balanceLoading && <p className="pkc-note" role="status">{t('balanceLoading')}</p>}
            {!balanceLoading && !balance && !balanceError && composerBalance?.autoReadSettingsBalance === false &&
              <p className="pkc-note">{t('balanceManual')}</p>}
            {balanceError && <p className="pkc-error" role="alert">{t('balanceFailed')} · {balanceError}</p>}
            <div className="pkc-list">
              {keys.map(entry => (
                <KeyRow
                  key={entry.id}
                  entry={entry}
                  row={rows.find(row => row.id === entry.id)}
                  group={groups?.keys?.find(group => group.id === entry.id)}
                  descriptions={groups?.descriptions}
                  groupsLoading={groupsLoading}
                  busy={busy}
                  rename={rename}
                  onAction={requestStatus}
                  t={t}
                />
              ))}
            </div>
            <p className="pkc-note">{t('keysHint')}</p>
          </>
        )}
      <form className="pkc-add" onSubmit={addKey}>
        <span className="pkc-label">{t('addTitle')}</span>
        <div className="pkc-form">
          <input
            className="pkc-input"
            type="password"
            autoComplete="off"
            placeholder={t('addKeyPlaceholder')}
            value={draft.key}
            onChange={event => setDraft(current => ({ ...current, key: event.target.value }))}
          />
          <input
            className="pkc-input"
            type="text"
            placeholder={t('addLabelPlaceholder')}
            value={draft.label}
            onChange={event => setDraft(current => ({ ...current, label: event.target.value }))}
          />
          <Button type="submit" variant="primary" size="md" disabled={busy || draft.key.trim() === ''}>{t('add')}</Button>
        </div>
      </form>
      <div className="pkc-toggle-row">
        <div className="pkc-toggle-copy">
          <span className="pkc-label" id={composerBalanceLabelId}>{t('composerBalanceToggle')}</span>
          <p className="pkc-note">{t('composerBalanceHint')}</p>
        </div>
        <Toggle
          checked={showComposerBalance}
          disabled={busy || !composerWritable}
          aria-labelledby={composerBalanceLabelId}
          onChange={showComposerBalance => updateBalanceSettings({ showComposerBalance })}
        />
      </div>
      {typeof composerBalance?.autoReadSettingsBalance === 'boolean' && <div className="pkc-toggle-row">
        <div className="pkc-toggle-copy">
          <span className="pkc-label" id={settingsBalanceLabelId}>{t('settingsBalanceToggle')}</span>
          <p className="pkc-note">{t('settingsBalanceHint')}</p>
        </div>
        <Toggle checked={composerBalance.autoReadSettingsBalance} disabled={busy || !composerWritable}
          aria-labelledby={settingsBalanceLabelId}
          onChange={autoReadSettingsBalance => updateBalanceSettings({ autoReadSettingsBalance })} />
      </div>}
      {status !== undefined && status.writable !== true && <p className="pkc-note">{t('notWritable')}</p>}
      {error !== undefined && <p className="pkc-error" role="alert">{`${t(error.kind === 'save' ? 'saveError' : 'error')}: ${error.message}`}</p>}
      <details className="pkc-advanced">
        <summary>{t('advanced')}</summary>
        <label className="pkc-field">
          <span className="pkc-label">{t('apiHost')}</span>
          <input
            className="pkc-input"
            type="text"
            disabled={status?.writable !== true}
            defaultValue={status?.hosts?.apiHost ?? ''}
            onBlur={event => requestStatus('hosts/update', { apiHost: event.target.value, statusHost: status?.hosts?.statusHost })}
          />
        </label>
        <label className="pkc-field">
          <span className="pkc-label">{t('statusHost')}</span>
          <input
            className="pkc-input"
            type="text"
            disabled={status?.writable !== true}
            defaultValue={status?.hosts?.statusHost ?? ''}
            onBlur={event => requestStatus('hosts/update', { statusHost: event.target.value, apiHost: status?.hosts?.apiHost })}
          />
        </label>
      </details>
    </Card>
  )
}

// ── model visibility ────────────────────────────────────────────────────────

function ModelsCard({ call, t }) {
  const [state, setState] = react.useState()
  const [busy, setBusy] = react.useState(false)
  const [error, setError] = react.useState()

  react.useEffect(() => {
    let live = true
    call('models/status').then(value => {
      if (live) setState(value)
    }).catch(failure => {
      if (live) setError(clearMessage(failure))
    })
    return () => { live = false }
  }, [call])

  const models = state?.models ?? []
  const selectedIds = models.filter(model => model.selected).map(model => model.id)
  const disabled = busy || state?.writable !== true
  const update = ids => {
    if (disabled) return
    setBusy(true)
    setError(undefined)
    call('models/update', { selectedIds: ids })
      .then(setState)
      .catch(failure => setError(clearMessage(failure)))
      .finally(() => setBusy(false))
  }

  return (
    <Card title={t('modelsTitle')} aside={state !== undefined && <span className="pkc-meta">{fill(t('modelsCount'), { count: selectedIds.length, total: models.length })}</span>}>
      <p className="pkc-note">{t('modelsIntro')}</p>
      {state === undefined && error === undefined && <p className="pkc-note" role="status">{t('modelsChecking')}</p>}
      {state !== undefined && (
        <>
          <div className="pkc-actions">
            <Button disabled={disabled || selectedIds.length === models.length} onClick={() => update(models.map(model => model.id))}>{t('modelsAll')}</Button>
            <Button disabled={disabled || selectedIds.length === 0} onClick={() => update([])}>{t('modelsNone')}</Button>
          </div>
          <fieldset className="pkc-models" aria-label={t('modelsTitle')} disabled={disabled}>
            {models.map(model => (
              <label key={model.id} className="pkc-model">
                <input
                  type="checkbox"
                  checked={model.selected}
                  onChange={event => update(event.target.checked ? [...selectedIds, model.id] : selectedIds.filter(id => id !== model.id))}
                />
                <span><b>{model.name}</b><span className="pkc-meta pkc-mono">{model.id}</span></span>
              </label>
            ))}
          </fieldset>
          {selectedIds.length === 0 && <p className="pkc-note">{t('modelsEmpty')}</p>}
          {state.writable !== true && <p className="pkc-note">{t('searchNotWritable')}</p>}
        </>
      )}
      {error !== undefined && <p className="pkc-error" role="alert">{`${t('modelsFailed')}: ${error}`}</p>}
    </Card>
  )
}

// ── web search ──────────────────────────────────────────────────────────────

/** Web search routing and backend, written through the host. */
function SearchCard({ call, t }) {
  const [state, setState] = react.useState()
  const [busy, setBusy] = react.useState(false)
  const [error, setError] = react.useState()
  const generation = react.useRef(0)

  const read = react.useCallback(() => {
    const current = ++generation.current
    return call('search/status').then(value => {
      if (generation.current === current) setState(value)
    }).catch(failure => {
      if (generation.current === current) setError(clearMessage(failure))
    })
  }, [call])

  react.useEffect(() => {
    read()
    return () => {
      generation.current += 1
    }
  }, [read])

  const update = patch => {
    if (busy || state?.writable !== true) return
    setBusy(true)
    setError(undefined)
    call('search/update', patch)
      .then(value => {
        setState(value)
        // The patch hot-applies after the write; read what DSH settled on.
        window.setTimeout(() => {
          read()
        }, SEARCH_SETTLE_MS)
      })
      .catch(failure => setError(clearMessage(failure)))
      .finally(() => setBusy(false))
  }

  const mode = state?.searchProvider
  const backend = state?.searchBackend
  const models = state?.models ?? {}
  const base = state?.effective?.base
  const runtime = state?.effective?.runtime
  const foreign = Object.entries(state?.foreign ?? {}).filter(([, present]) => present).map(([name]) => FOREIGN_NAMES[name] ?? name)
  const expected = OWN_SEARCH_IDS[mode]
  const overridden = expected !== undefined && state?.applied?.state === 'applied' && base !== undefined && base !== expected
  const disabled = busy || state?.writable !== true
  const modeHint = { default: 'searchModeDefaultHint', auto: 'searchModeAutoHint', packycode: 'searchModePackycodeHint' }[mode]
  const backendHint = backend === 'gpt'
    ? fill(t('searchBackendGptHint'), { model: models.gpt ?? 'gpt-6.2-sol' })
    : fill(t('searchBackendDeepseekHint'), { model: models.deepseek ?? 'deepseek-flash' })

  return (
    <Card title={t('searchTitle')} aside={<span className="pkc-chip" data-tone="neutral">{t('searchScope')}</span>}>
      <p className="pkc-note">{t('searchIntro')}</p>
      {state === undefined && error === undefined && <p className="pkc-note" role="status">{t('searchChecking')}</p>}
      {state !== undefined && (
        <>
          <div className="pkc-setting">
            <span className="pkc-label">{t('searchModeTitle')}</span>
            <div>
              <Segmented
                label={t('searchModeTitle')}
                value={mode}
                disabled={disabled}
                onChange={value => update({ searchProvider: value })}
                options={[
                  { value: 'default', label: t('searchModeDefault') },
                  { value: 'auto', label: t('searchModeAuto') },
                  { value: 'packycode', label: t('searchModePackycode') },
                ]}
              />
              {modeHint !== undefined && <p className="pkc-note">{t(modeHint)}</p>}
            </div>
          </div>
          <div className="pkc-setting">
            <span className="pkc-label">{t('searchBackendTitle')}</span>
            <div>
              <Segmented
                label={t('searchBackendTitle')}
                value={backend}
                disabled={disabled}
                onChange={value => update({ searchBackend: value })}
                options={[
                  { value: 'deepseek', label: t('searchBackendDeepseek') },
                  { value: 'gpt', label: t('searchBackendGpt') },
                ]}
              />
              <p className="pkc-note">{backendHint}</p>
            </div>
          </div>
          {state.available === true && (base !== undefined || runtime !== undefined) && (
            <div className="pkc-status">
              <span className="pkc-dot" data-tone={overridden ? 'warn' : expected !== undefined && base === expected ? 'success' : undefined} />
              <span className="pkc-meta">{fill(t('searchEffective'), { base: base ?? t('searchUnknown'), runtime: runtime ?? base ?? t('searchUnknown') })}</span>
            </div>
          )}
          {overridden && <p className="pkc-warn">{fill(t('searchOverridden'), { base })}</p>}
          {foreign.length > 0 && <p className="pkc-note">{fill(t('searchForeign'), { names: foreign.join(' / ') })}</p>}
          {state.applied?.state === 'failed' && <p className="pkc-error" role="alert">{fill(t('searchApplyFailed'), { error: state.applied.error ?? '' })}</p>}
          {state.available !== true && <p className="pkc-note">{t('searchUnavailable')}</p>}
          {state.writable !== true && <p className="pkc-note">{t('searchNotWritable')}</p>}
          <p className="pkc-note">{t('searchPatchNote')}</p>
        </>
      )}
      {error !== undefined && <p className="pkc-error" role="alert">{`${t('searchLoadFailed')}: ${error}`}</p>}
    </Card>
  )
}

// ── auto review ─────────────────────────────────────────────────────────────

const REVIEW_OUTCOMES = { allowed: 'reviewOutcomeAllowed', denied: 'reviewOutcomeDenied', failed: 'reviewOutcomeFailed' }
const REVIEW_LABELS = { 'jev-1.14.0': 'reviewModelJev', 'deepseek-flash': 'reviewModelFlash', session: 'reviewModelSession' }
const REVIEW_HINTS = { 'jev-1.14.0': 'reviewModelJevHint', 'deepseek-flash': 'reviewModelFlashHint', session: 'reviewModelSessionHint' }

/** Which model DSH's official auto review uses; the official plugin owns the rest. */
function AutoReviewCard({ call, t }) {
  const [state, setState] = react.useState()
  const [groups, setGroups] = react.useState()
  const [busy, setBusy] = react.useState(false)
  const [error, setError] = react.useState()
  const generation = react.useRef(0)

  const read = react.useCallback(() => {
    const current = ++generation.current
    return call('auto-review/status').then(value => {
      if (generation.current === current) setState(value)
    }).catch(failure => {
      if (generation.current === current) setError(clearMessage(failure))
    })
  }, [call])

  react.useEffect(() => {
    let live = true
    read()
    // Which keys reach the reviewer: the host's cached group reading.
    call('groups').then(value => {
      if (live) setGroups(value)
    }).catch(() => undefined)
    const timer = window.setInterval(read, REVIEW_POLL_MS)
    return () => {
      live = false
      generation.current += 1
      window.clearInterval(timer)
    }
  }, [call, read])

  const update = patch => {
    if (busy || state?.writable !== true) return
    setBusy(true)
    setError(undefined)
    generation.current += 1
    call('auto-review/update', patch)
      .then(value => setState(value))
      .catch(failure => setError(clearMessage(failure)))
      .finally(() => setBusy(false))
  }

  const label = id => (REVIEW_LABELS[id] === undefined ? id : t(REVIEW_LABELS[id]))
  const model = state?.model
  const enabled = state?.official?.enabled === true
  const keys = groups?.keys ?? []
  const uncovered = model !== undefined && model !== 'session' && keys.length > 0 && keys.every(entry => entry.coverage?.[model] === false)
  const counts = state?.counts
  const last = state?.last
  const disabled = busy || state?.writable !== true

  return (
    <Card
      title={t('reviewTitle')}
      aside={state !== undefined && (
        <span className="pkc-chip" data-tone={enabled ? 'success' : 'neutral'}>{enabled ? t('reviewOfficialOn') : t('reviewOfficialOff')}</span>
      )}
    >
      <p className="pkc-note">{t('reviewIntro')}</p>
      {state === undefined && error === undefined && <p className="pkc-note" role="status">{t('reviewChecking')}</p>}
      {state !== undefined && (
        <>
          {!enabled && <p className="pkc-warn">{t('reviewEnableHint')}</p>}
          <div className="pkc-setting">
            <span className="pkc-label">{t('reviewModelTitle')}</span>
            <div>
              <Segmented
                label={t('reviewModelTitle')}
                value={model}
                disabled={disabled}
                onChange={value => update({ autoReviewModel: value })}
                options={(state.models ?? []).map(entry => ({ value: entry.id, label: label(entry.id) }))}
              />
              {REVIEW_HINTS[model] !== undefined && <p className="pkc-note">{t(REVIEW_HINTS[model])}</p>}
            </div>
          </div>
          {uncovered && <p className="pkc-warn">{fill(t('reviewUncovered'), { model: label(model) })}</p>}
          {counts !== undefined && counts.reviewed > 0 && (
            <div className="pkc-status">
              <span className="pkc-dot" data-tone={counts.failed > 0 ? 'warn' : 'success'} />
              <span className="pkc-meta">{fill(t('reviewCounts'), counts)}</span>
            </div>
          )}
          {last !== undefined && (
            <p className="pkc-meta">{fill(t('reviewLast'), {
              tool: last.tool ?? '',
              outcome: t(REVIEW_OUTCOMES[last.outcome] ?? 'reviewOutcomeFailed'),
              model: last.version ?? label(last.model),
              seconds: typeof last.ms === 'number' ? (last.ms / 1000).toFixed(1) : '?',
            })}</p>
          )}
          {state.writable !== true && <p className="pkc-note">{t('searchNotWritable')}</p>}
          <p className="pkc-note">{t('reviewMenuNote')}</p>
        </>
      )}
      {error !== undefined && <p className="pkc-error" role="alert">{`${t('reviewLoadFailed')}: ${error}`}</p>}
    </Card>
  )
}

// ── advanced route options ──────────────────────────────────────────────────

function parseWholeNumber(raw) {
  const trimmed = String(raw ?? '').trim()
  if (!/^-?\d+$/u.test(trimmed)) return undefined
  const value = Number(trimmed)
  return Number.isSafeInteger(value) ? value : undefined
}

/** Collapsible card for HTTP route retry count and stream-idle timeout. */
function AdvancedCard({ call, t }) {
  const [state, setState] = react.useState()
  const [draft, setDraft] = react.useState({ maxRetries: '', idleSeconds: '' })
  const [busy, setBusy] = react.useState(false)
  const [error, setError] = react.useState()
  const [saved, setSaved] = react.useState(false)

  const syncFrom = value => {
    setState(value)
    setDraft({
      maxRetries: String(value.maxRetries),
      idleSeconds: String(Math.round(value.streamIdleTimeoutMs / 1000)),
    })
  }

  react.useEffect(() => {
    let live = true
    call('route/status').then(value => {
      if (live) syncFrom(value)
    }).catch(failure => {
      if (live) setError(clearMessage(failure))
    })
    return () => { live = false }
  }, [call])

  const defaults = state?.defaults ?? { maxRetries: 20, streamIdleTimeoutMs: 600_000 }
  const limits = state?.limits ?? { maxRetries: { min: 0, max: 100 }, streamIdleTimeoutMs: { min: 30_000, max: 3_600_000 } }
  const defaultSeconds = Math.round(defaults.streamIdleTimeoutMs / 1000)
  const minSeconds = Math.round(limits.streamIdleTimeoutMs.min / 1000)
  const maxSeconds = Math.round(limits.streamIdleTimeoutMs.max / 1000)
  const savedSeconds = state === undefined ? undefined : Math.round(state.streamIdleTimeoutMs / 1000)
  const customized = state !== undefined && (state.maxRetries !== defaults.maxRetries || state.streamIdleTimeoutMs !== defaults.streamIdleTimeoutMs)
  const disabled = busy || state?.writable !== true
  const dirty = state !== undefined && (draft.maxRetries.trim() !== String(state.maxRetries) || draft.idleSeconds.trim() !== String(savedSeconds))
  const canReset = state !== undefined && !disabled && (customized || draft.maxRetries.trim() !== String(defaults.maxRetries) || draft.idleSeconds.trim() !== String(defaultSeconds))

  const submit = payload => {
    setBusy(true)
    setError(undefined)
    setSaved(false)
    return call('route/update', payload)
      .then(value => {
        syncFrom(value)
        setSaved(true)
      })
      .catch(failure => setError(clearMessage(failure)))
      .finally(() => setBusy(false))
  }

  const onSave = event => {
    event.preventDefault()
    if (disabled || state === undefined) return
    const retries = parseWholeNumber(draft.maxRetries)
    if (retries === undefined || retries < limits.maxRetries.min || retries > limits.maxRetries.max) {
      setSaved(false)
      setError(fill(t('routeRetriesRange'), limits.maxRetries))
      return
    }
    const seconds = parseWholeNumber(draft.idleSeconds)
    if (seconds === undefined || seconds < minSeconds || seconds > maxSeconds) {
      setSaved(false)
      setError(fill(t('routeTimeoutRange'), { min: minSeconds, max: maxSeconds }))
      return
    }
    void submit({ maxRetries: retries, streamIdleTimeoutMs: seconds * 1000 })
  }

  const onReset = () => {
    if (!canReset) return
    if (!customized) {
      setError(undefined)
      setSaved(false)
      setDraft({ maxRetries: String(defaults.maxRetries), idleSeconds: String(defaultSeconds) })
      return
    }
    void submit({ maxRetries: defaults.maxRetries, streamIdleTimeoutMs: defaults.streamIdleTimeoutMs })
  }

  return (
    <section className="pkc-card">
      <details className="pkc-advanced-card">
        <summary>
          <h3 className="pkc-title">{t('routeTitle')}</h3>
          {state !== undefined && (
            <span className="pkc-actions">
              {customized && <span className="pkc-chip" data-tone="info">{t('routeCustomized')}</span>}
              <span className="pkc-meta">{fill(t('routeSummary'), { retries: state.maxRetries, seconds: savedSeconds })}</span>
            </span>
          )}
        </summary>
        <div className="pkc-advanced-body">
          <p className="pkc-note">{t('routeIntro')}</p>
          {state === undefined && error === undefined && <p className="pkc-note" role="status">{t('routeChecking')}</p>}
          {state !== undefined && (
            <form className="pkc-advanced-form" onSubmit={onSave}>
              <div className="pkc-setting">
                <label className="pkc-label" htmlFor="pkc-route-retries">{t('routeRetriesLabel')}</label>
                <div>
                  <input
                    id="pkc-route-retries"
                    className="pkc-input pkc-number"
                    type="number"
                    inputMode="numeric"
                    min={limits.maxRetries.min}
                    max={limits.maxRetries.max}
                    step={1}
                    disabled={disabled}
                    value={draft.maxRetries}
                    onChange={event => { setSaved(false); setDraft(current => ({ ...current, maxRetries: event.target.value })) }}
                  />
                  <p className="pkc-note">{fill(t('routeRetriesHint'), { ...limits.maxRetries, defaultValue: defaults.maxRetries })}</p>
                </div>
              </div>
              <div className="pkc-setting">
                <label className="pkc-label" htmlFor="pkc-route-timeout">{t('routeTimeoutLabel')}</label>
                <div>
                  <input
                    id="pkc-route-timeout"
                    className="pkc-input pkc-number"
                    type="number"
                    inputMode="numeric"
                    min={minSeconds}
                    max={maxSeconds}
                    step={1}
                    disabled={disabled}
                    value={draft.idleSeconds}
                    onChange={event => { setSaved(false); setDraft(current => ({ ...current, idleSeconds: event.target.value })) }}
                  />
                  <p className="pkc-note">{fill(t('routeTimeoutHint'), { min: minSeconds, max: maxSeconds, defaultValue: defaultSeconds })}</p>
                </div>
              </div>
              <div className="pkc-actions">
                <Button type="submit" variant="primary" disabled={disabled || !dirty}>{busy ? t('routeSaving') : t('routeSave')}</Button>
                <Button disabled={!canReset} onClick={onReset}>{t('routeReset')}</Button>
              </div>
              {saved && <p className="pkc-note" role="status">{t('routeSaved')}</p>}
              {state.writable !== true && <p className="pkc-note">{t('searchNotWritable')}</p>}
            </form>
          )}
          {error !== undefined && <p className="pkc-error" role="alert">{`${t('routeLoadFailed')}: ${error}`}</p>}
        </div>
      </details>
    </section>
  )
}

// ── Claude Code CLI ─────────────────────────────────────────────────────────

const INSTALL_FAILURES = {
  'npm-missing': () => 'cliNpmMissing',
  permission: cli => (cli.platform === 'win32' ? 'cliPermissionWindows' : 'cliPermission'),
  network: () => 'cliNetwork',
  timeout: () => 'cliTimeout',
  'not-found-after-install': () => 'cliNotFoundAfterInstall',
  'not-installed': () => 'cliUpdateNotInstalled',
  'still-outdated': () => 'cliUpdateStillOutdated',
  'not-updated': () => 'cliUpdateNotUpdated',
  'broken-after-update': () => 'cliUpdateBroken',
}

/** The sentence explaining a failed install or update, by the code the host classified. */
function installFailure(cli, t) {
  const key = INSTALL_FAILURES[cli.install?.code]?.(cli)
  const command = cli.install?.action === 'update' ? cli.updateCommand : cli.command
  return key === undefined ? undefined : fill(t(key), {
    command: command ?? '',
    minVersion: cli.minVersion ?? '',
    version: cli.version ?? '',
    latest: cli.install?.latest ?? cli.latest ?? '',
  })
}

/** Shared local detection, one-click actions and polling while a host-side installation runs. */
function useCliControls(call) {
  const [cli, setCli] = react.useState()
  const [checking, setChecking] = react.useState(false)
  const [submitting, setSubmitting] = react.useState(false)
  const [error, setError] = react.useState()
  const revision = react.useRef(0)
  const read = react.useCallback(async (method, payload, reportFailure = true) => {
    const id = ++revision.current
    try {
      const value = await call(method, payload)
      if (id === revision.current) {
        setCli(value)
        return value
      }
    } catch (failure) {
      if (reportFailure && id === revision.current) setError(clearMessage(failure))
    }
  }, [call])
  const check = react.useCallback((force = false) => {
    setChecking(true)
    setError(undefined)
    return read('status', { force }).finally(() => setChecking(false))
  }, [read])
  react.useEffect(() => {
    void check()
    return () => { revision.current++ }
  }, [check])

  const installing = cli?.install?.state === 'running'
  react.useEffect(() => {
    if (!installing) return undefined
    let polling = false
    const timer = window.setInterval(async () => {
      if (polling) return
      polling = true
      try { await read('status', {}, false) } finally { polling = false }
    }, INSTALL_POLL_MS)
    return () => window.clearInterval(timer)
  }, [read, installing])
  const action = (name, payload = {}) => {
    setError(undefined)
    setSubmitting(true)
    return read(name, payload).finally(() => setSubmitting(false))
  }
  return { cli, checking, running: submitting || installing, error, check, install: () => action('install'), update: () => action('update'),
    savePath: path => action('path', { path }) }
}

function CodexCliCard({ call, t }) {
  const callCli = react.useCallback(async (method, payload) => {
    try { return await call('codex-cli/' + method, payload) } catch (error) {
      if (method !== 'path') throw error
      throw new Error(t(error?.message?.includes('save') ? 'codexPathSaveFailed' : 'codexInvalidPath'))
    }
  }, [call, t])
  const { cli, checking, running, error, check, install, update, savePath } = useCliControls(callCli)
  const [draft, setDraft] = react.useState()
  const [latest, setLatest] = react.useState()
  const [saved, setSaved] = react.useState(false)
  const revision = react.useRef(0)
  const readLatest = react.useCallback(async force => {
    const id = ++revision.current
    try {
      const value = await callCli('latest', { force })
      if (id === revision.current) setLatest(value?.version ?? null)
    } catch { if (id === revision.current) setLatest(null) }
  }, [callCli])
  react.useEffect(() => {
    void readLatest(false)
    return () => { revision.current++ }
  }, [readLatest])
  const configured = cli?.configuredPath ?? ''
  const busy = running || checking
  const issue = cli?.issue
  const ready = cli?.installed && cli.version && !issue
  const result = cli?.install
  const updating = result?.state === 'running' && result.action === 'update'
  const available = compareSemver(cli?.version, latest) === -1
  const message = {
    'npm-missing': 'cliNpmMissing', 'brew-missing': 'codexBrewMissing', network: 'cliNetwork',
    'different-prefix': 'codexPrefix', permission: 'codexPermission', timeout: 'cliTimeout',
    'not-installed': 'cliUpdateNotInstalled', 'not-updated': 'codexNotUpdated', unverified: 'codexUnverified',
  }[result?.code]
  const save = async path => {
    if (await savePath(path)) { setDraft(undefined); setSaved(true) }
  }
  return <Card title="Codex CLI" aside={<Button disabled={busy} onClick={() => {
    void readLatest(true)
    return check(true)
  }}>{checking ? t('refreshing') : t('cliRecheck')}</Button>}>
    <p className="pkc-note">{t('codexIntro')}</p>
    <p className="pkc-note">{t('keyCodexHint')} {t('codexHttpRoute')}{' '}
      <a className="pkc-link" href="https://www.packyapi.ai/pricing" target="_blank" rel="noopener noreferrer">{t('gptDirectory')}</a>
    </p>
    {!cli && !error && <p className="pkc-note" role="status">{t('codexChecking')}</p>}
    {cli && <>
      <div className="pkc-status" role="status">
        <span className="pkc-dot" data-tone={ready ? 'success' : 'warn'} />
        <b>{ready ? t('cliInstalled') : t(cli.installed ? 'codexBroken' : 'codexMissing')}</b>
        {cli.version && <span>{cli.version}</span>}
        {cli.source && <span className="pkc-chip" data-tone="neutral">{{ npm: 'npm', brew: 'Homebrew', native: t('codexNative') }[cli.source]}</span>}
        {latest && <span className="pkc-meta">{fill(t('codexLatest'), { version: latest })}</span>}
        {latest === null && <span className="pkc-meta">{t('codexLatestUnknown')}</span>}
      </div>
      {cli.path && <span className="pkc-meta">{t('cliPath')} <span className="pkc-mono">{cli.path}</span></span>}
      {cli.processes && <span className="pkc-meta">{fill(t('cliProcesses'), cli.processes)}</span>}
      {issue && <p className="pkc-error" role="alert">{t(issue === 'unsupported' ? 'codexUnsupported'
        : issue === 'missing-executable' ? 'codexMissingExe'
        : issue === 'broken' ? 'codexUnverified' : 'codexInvalidPath')}</p>}
      {!cli.installed && !configured && !issue && <div className="pkc-split">
        <Button variant="primary" disabled={busy} onClick={install}>{running ? t('cliInstalling') : t('codexInstall')}</Button>
        <span className="pkc-mono">{cli.command}</span>
      </div>}
      {(updating || (cli.installed && (available || issue))) && <div className="pkc-split">
        <Button disabled={busy} onClick={update}>{updating ? t('cliUpdating') : t('codexUpdate')}</Button>
        <span className="pkc-mono">{cli.updateCommand}</span>
      </div>}
      {result?.state === 'succeeded' && result.to === cli.version && <p className="pkc-note" role="status">
        {result.action === 'install' ? t('cliInstallSucceeded') : fill(t('cliUpdateSucceeded'), { version: result.to })}
      </p>}
      {result?.state === 'failed' && <p className="pkc-error" role="alert">
        {t(message ?? (result.action === 'install' ? 'cliInstallFailed' : 'codexUpdateFailed'))}
      </p>}
      <details className="pkc-codex-path" open={configured || issue === 'invalid-path' ? true : undefined}>
        <summary>{t('codexCustomPath')}</summary>
        <p className="pkc-note">{t('codexPathHint')}</p>
        <form className="pkc-form" onSubmit={event => { event.preventDefault(); void save((draft ?? configured).trim()) }}>
          <input className="pkc-input pkc-mono" aria-label={t('codexCustomPath')} spellCheck={false}
            disabled={!cli.writable || busy} placeholder={cli.path || t('codexAuto')} value={draft ?? configured}
            onChange={event => { setSaved(false); setDraft(event.target.value) }} />
          <Button type="submit" variant="primary" disabled={!cli.writable || busy || (draft ?? configured).trim() === configured}>{t('codexSavePath')}</Button>
          <Button disabled={!cli.writable || busy || (!configured && issue !== 'invalid-path')} onClick={() => save('')}>{t('codexAuto')}</Button>
        </form>
        {!cli.writable && <p className="pkc-note">{t('notWritable')}</p>}
      </details>
      {saved && !error && <p className="pkc-note" role="status">{t('codexPathSaved')}</p>}
    </>}
    {error && <p className="pkc-error" role="alert">{error}</p>}
  </Card>
}

function AntigravityCliCard({ rpc, t }) {
  const hostCall = useCaller(rpc, ANTIGRAVITY_CLI_CHANNEL)
  const call = react.useCallback(async (method, payload) => {
    try { return await hostCall(method, payload) } catch (failure) {
      throw new Error(t(failure?.code === 'antigravity-cli/request-failed' ? 'agyHostFailed' : 'agyHostUnavailable'))
    }
  }, [hostCall, t])
  const { cli, checking, running, error, check, install, update } = useCliControls(call)
  const [latest, setLatest] = react.useState()
  const revision = react.useRef(0)
  const readLatest = react.useCallback(async (force = false) => {
    const id = ++revision.current
    try {
      const value = await call('latest', { force })
      if (id === revision.current) setLatest(value.version)
    } catch {
      if (id === revision.current) setLatest(undefined)
    }
  }, [call])
  react.useEffect(() => {
    void readLatest()
    return () => { revision.current++ }
  }, [readLatest])
  const refresh = () => { void readLatest(true); return check(true) }
  const failures = {
    network: 'agyNetwork', manifest: 'agyInvalidRelease', integrity: 'agyInvalidRelease',
    archive: 'agyArchive', version: 'agyVersionFailed', existing: 'agyVersionUnread',
    permission: 'agyPermission', space: 'agySpace', unsupported: 'agyUnsupported',
    timeout: 'agyUpdateTimeout',
    'not-installed': 'cliUpdateNotInstalled', 'not-updated': 'agyNotUpdated', 'update-unverified': 'agyUpdateUnverified',
  }
  const result = cli?.install
  const isUpdate = result?.action === 'update'
  const updateRunning = isUpdate && result.state === 'running'
  const updateAvailable = cli?.installed && cli.supported !== false && compareSemver(cli.version, latest) === -1
  const failed = result?.state === 'failed'
  return (
    <Card title="Antigravity CLI" aside={<Button disabled={checking || running} onClick={refresh}>{checking ? t('refreshing') : t('cliRecheck')}</Button>}>
      <p className="pkc-note">{t('agyIntro')}</p>
      {cli === undefined && !error && <p className="pkc-note" role="status">{t('agyChecking')}</p>}
      {cli && <>
        <div className="pkc-status" role="status">
          <span className="pkc-dot" data-tone={cli.version ? 'success' : 'warn'} />
          <b>{cli.installed ? t('cliInstalled') : t('agyMissing')}</b>
          {cli.version && <span>{`${t('cliVersion')} ${cli.version}`}</span>}
          {latest && latest !== cli.version && <span className="pkc-meta">{fill(t('agyAvailableVersion'), { version: latest })}</span>}
        </div>
        {cli.path && <div className="pkc-meta">{t('cliPath')} <span className="pkc-mono">{cli.path}</span></div>}
        {cli.installed && !cli.version && !updateRunning && !failed && <p className="pkc-error" role="alert">{t('agyVersionUnread')}</p>}
        {!cli.installed && cli.supported !== false && !updateRunning && <div className="pkc-actions">
          <Button variant="primary" size="md" disabled={running || checking} onClick={install}>{running ? t('cliInstalling') : t('agyInstall')}</Button>
        </div>}
        {(updateAvailable || updateRunning) && <div className="pkc-actions">
          <Button size="md" disabled={running || checking} onClick={update}>{running ? t('cliUpdating') : t('agyUpdate')}</Button>
        </div>}
        {!cli.installed && cli.supported === false && <p className="pkc-note">{t('agyUnsupported')}</p>}
        {result?.state === 'succeeded' && !isUpdate && cli.version && <p className="pkc-note" role="status">{t('cliInstallSucceeded')}</p>}
        {result?.state === 'succeeded' && isUpdate && cli.version && result.to === cli.version && <p className="pkc-note" role="status">
          {fill(t(result.from === result.to ? 'agyAlreadyCurrent' : 'cliUpdateSucceeded'), { version: result.to })}
        </p>}
        {failed && (isUpdate || !cli.version) && <p className="pkc-error" role="alert">
          {t(failures[result.code] ?? (isUpdate ? 'agyUpdateFailed' : 'cliInstallFailed'))}
        </p>}
      </>}
      {error && <p className="pkc-error" role="alert">{error}</p>}
      <a className="pkc-link" href="https://antigravity.google/docs/cli/tutorial/" target="_blank" rel="noopener noreferrer">{t('agyInstallGuide')}</a>
    </Card>
  )
}

function ClaudeCliCard({ call, t }) {
  const callCli = react.useCallback((method, payload) => call(`claude-cli/${method}`, payload), [call])
  const { cli, checking, running, error, check, install, update } = useCliControls(callCli)

  const usable = cli?.installed === true && cli.version !== undefined
  const outdated = usable && cli.outdated === true
  const updateAvailable = usable && !outdated && cli.updateAvailable === true
  const action = cli?.install?.action ?? 'install'
  const failed = cli?.install?.state === 'failed'
  const failure = cli === undefined ? undefined : installFailure(cli, t)
  const processes = cli?.processes
  return (
    <Card
      title={t('cliTitle')}
      aside={<Button disabled={checking || running} onClick={() => check(true)}>{checking ? t('refreshing') : t('cliRecheck')}</Button>}
    >
      <p className="pkc-note">{t('cliIntro')}</p>
      {cli === undefined && error === undefined && <p className="pkc-note">{t('cliChecking')}</p>}
      {usable && !outdated && (
        <>
          <div className="pkc-status">
            <span className="pkc-dot" data-tone="success" />
            <span>{t('cliInstalled')}</span>
            <b>{`${t('cliVersion')} ${cli.version}`}</b>
          </div>
          <span className="pkc-meta">{t('cliPath')} <span className="pkc-mono">{cli.path}</span></span>
          {processes !== undefined && <span className="pkc-meta">{fill(t('cliProcesses'), processes)}</span>}
          {cli.install?.state === 'succeeded' && (
            <p className="pkc-note">{action === 'update'
              ? fill(t(cli.install.from !== undefined && cli.install.from === cli.install.to ? 'cliUpdateUnchanged' : 'cliUpdateSucceeded'), { version: cli.install.to ?? cli.version })
              : t('cliInstallSucceeded')}</p>
          )}
          {updateAvailable && (
            <>
              <p className="pkc-note">{fill(t('cliUpdateAvailable'), { latest: cli.latest ?? '' })}</p>
              <div className="pkc-split">
                <Button size="md" disabled={running || checking} onClick={update}>
                  {running && action === 'update' ? t('cliUpdating') : t('cliUpdate')}
                </Button>
              </div>
              {cli.updateCommand !== undefined && <p className="pkc-note">{fill(t('cliUpdateCommand'), { command: cli.updateCommand })}</p>}
            </>
          )}
        </>
      )}
      {outdated && (
        <div className="pkc-callout">
          <div className="pkc-status">
            <span className="pkc-dot" data-tone="warn" />
            <b>{t('cliOutdated')}</b>
            <span>{`${t('cliVersion')} ${cli.version}`}</span>
          </div>
          <span className="pkc-meta">{t('cliPath')} <span className="pkc-mono">{cli.path}</span></span>
          <p className="pkc-note">{fill(t('cliOutdatedHint'), { minVersion: cli.minVersion ?? '' })}</p>
          <div className="pkc-split">
            <Button variant="primary" size="md" disabled={running || checking} onClick={update}>
              {running && action === 'update' ? t('cliUpdating') : t('cliUpdate')}
            </Button>
          </div>
          {cli.updateCommand !== undefined && <p className="pkc-note">{fill(t('cliUpdateCommand'), { command: cli.updateCommand })}</p>}
        </div>
      )}
      {failed && action === 'update' && (
        <>
          <p className="pkc-error">{failure === undefined ? t('cliUpdateFailed') : `${t('cliUpdateFailed')} · ${failure}`}</p>
          {cli.install.detail !== undefined && cli.install.detail !== '' && <pre className="pkc-detail">{cli.install.detail}</pre>}
        </>
      )}
      {cli !== undefined && !usable && (
        <div className="pkc-callout">
          <div className="pkc-status">
            <span className="pkc-dot" data-tone={cli.installed ? 'danger' : 'warn'} />
            <b>{cli.installed ? t('cliBroken') : t('cliMissing')}</b>
          </div>
          {cli.installed && (
            <>
              <span className="pkc-meta">{t('cliPath')} <span className="pkc-mono">{cli.path}</span></span>
              {cli.error !== undefined && <pre className="pkc-detail">{cli.error}</pre>}
            </>
          )}
          {cli.configuredPath !== undefined && <p className="pkc-note">{fill(t('cliConfiguredMissing'), { path: cli.configuredPath })}</p>}
          <p className="pkc-note">{t('cliMissingHint')}</p>
          <div className="pkc-split">
            <Button variant="primary" size="md" disabled={running || checking} onClick={install}>
              {running && action === 'install' ? t('cliInstalling') : cli.installed ? t('cliReinstall') : t('cliInstall')}
            </Button>
          </div>
          <p className="pkc-note">
            {fill(t('cliInstallCommand'), { command: cli.command ?? '' })}
            {cli.platform === 'win32' && ` ${t('cliWindowsNote')}`}
          </p>
        </div>
      )}
      {failed && action === 'install' && !usable && (
        <>
          <p className="pkc-error">{failure === undefined ? t('cliInstallFailed') : `${t('cliInstallFailed')} · ${failure}`}</p>
          {cli.install.detail !== undefined && cli.install.detail !== '' && <pre className="pkc-detail">{cli.install.detail}</pre>}
        </>
      )}
      {error !== undefined && <p className="pkc-error" role="alert">{`${t('error')}: ${error}`}</p>}
    </Card>
  )
}

// ── plugin version ──────────────────────────────────────────────────────────

/** A release-age wait can end tomorrow, so the date is part of the time. */
function readDateTime(ms) {
  try { return new Date(ms).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) }
  catch { return new Date(ms).toISOString().slice(0, 16).replace('T', ' ') }
}

/** Copy for an update pnpm could not fetch: the source still syncing, or unreachable; with and without its host. */
const UPDATE_BLOCKED = {
  syncing: ['versionUpdateSyncing', 'versionUpdateSyncingFrom'],
  unreachable: ['versionUpdateUnreachable', 'versionUpdateUnreachableFrom'],
}

function VersionCard({ call, t }) {
  const [info, setInfo] = react.useState()
  const [loading, setLoading] = react.useState(true)
  const [error, setError] = react.useState(false)
  const [updating, setUpdating] = react.useState(false)
  const [updateFailed, setUpdateFailed] = react.useState(false)
  /** A version pnpm still holds back under the profile's release-age policy. */
  const [pending, setPending] = react.useState()
  /** A version pnpm could not fetch: its install source still syncing, or unreachable. */
  const [blocked, setBlocked] = react.useState()
  const [updated, setUpdated] = react.useState()
  const [restartHint, setRestartHint] = react.useState(false)
  const generation = react.useRef(0)

  const load = force => {
    const current = ++generation.current
    setLoading(true)
    setError(false)
    call('plugin/version', { force }).then(value => {
      if (generation.current === current) setInfo(value)
    }).catch(() => {
      if (generation.current === current) setError(true)
    }).finally(() => {
      if (generation.current === current) setLoading(false)
    })
  }

  react.useEffect(() => {
    load(false)
    return () => { generation.current += 1 }
  }, [])

  const update = () => {
    setUpdating(true)
    setUpdateFailed(false)
    setPending(undefined)
    setBlocked(undefined)
    call('plugin/update').then(value => {
      if (value?.pending === true) {
        setPending(value)
        return
      }
      if (UPDATE_BLOCKED[value?.failed] !== undefined) {
        setBlocked(value)
        return
      }
      setUpdated(value)
      setRestartHint(false)
    }).catch(() => setUpdateFailed(true)).finally(() => setUpdating(false))
  }

  const installKind = info?.install?.kind
  const showStatus = info !== undefined && updated === undefined
  const canUpdate = showStatus && info.updateAvailable && installKind === 'npm'
  return (
    <Card
      title={t('versionTitle')}
      aside={updated === undefined && (
        <span className="pkc-actions">
          {canUpdate && <Button variant="primary" disabled={updating} onClick={update}>{updating ? t('versionUpdating') : t('versionUpdate')}</Button>}
          <Button disabled={loading || updating} onClick={() => load(true)}>{loading ? t('versionChecking') : t('versionCheck')}</Button>
        </span>
      )}
    >
      {loading && info === undefined && <p className="pkc-note" role="status">{t('versionChecking')}</p>}
      {error && <p className="pkc-error" role="alert">{t('versionFailed')}</p>}
      {showStatus && (
        <div className="pkc-status" role="status">
          <span className="pkc-dot" data-tone={info.updateAvailable ? 'warn' : 'success'} />
          <b>{`v${info.current}`}</b>
          <span className="pkc-meta">
            {info.updateAvailable ? fill(t('versionAvailable'), { version: info.latest }) : t('versionUpToDate')}
            {info.updateAvailable && ` · ${t('versionLatest')} v${info.latest}`}
          </span>
        </div>
      )}
      {showStatus && installKind === 'link' && <p className="pkc-note">{t('versionLinked')}</p>}
      {showStatus && info.updateAvailable && installKind === 'unknown' && <p className="pkc-note">{t('versionManual')}</p>}
      {updateFailed && <p className="pkc-error" role="alert">{t('versionUpdateFailed')}</p>}
      {blocked !== undefined && (
        // Still syncing is a wait, like the release cooldown; an unreachable source is a failure.
        <p className={blocked.failed === 'syncing' ? 'pkc-note' : 'pkc-error'} role={blocked.failed === 'syncing' ? 'status' : 'alert'}>
          {fill(t(UPDATE_BLOCKED[blocked.failed][typeof blocked.registry === 'string' ? 1 : 0]), { version: blocked.version, registry: blocked.registry })}
        </p>
      )}
      {pending !== undefined && <p className="pkc-note" role="status">{typeof pending.availableAt === 'number'
        ? fill(t('versionCoolingUntil'), { version: pending.version, time: readDateTime(pending.availableAt) })
        : fill(t('versionCooling'), { version: pending.version })}</p>}
      {updated !== undefined && (
        <div className="pkc-callout" data-tone="info" role="status">
          <b className="pkc-title">{fill(t('versionUpdated'), { version: updated.version })}</b>
          <p className="pkc-note">{t('versionUpdatedHint')}</p>
          {restartHint && <p className="pkc-note">{t('versionRestartHint')}</p>}
          <div className="pkc-actions">
            <Button variant="primary" onClick={() => window.location.reload()}>{t('versionRefresh')}</Button>
            <Button onClick={() => setRestartHint(true)}>{t('versionRestart')}</Button>
            <Button variant="ghost" onClick={() => setUpdated(undefined)}>{t('versionLater')}</Button>
          </div>
        </div>
      )}
    </Card>
  )
}

// ── the page and the composer chip ──────────────────────────────────────────

function PackyCodeSection({ rpc, t }) {
  const call = useCaller(rpc, CHANNEL)
  const [autoReadBalances, setAutoReadBalances] = react.useState()
  return (
    <div className="pkc">
      <p className="pkc-intro">{t('intro')}</p>
      <AccountsCard call={call} t={t} onAutoReadChange={setAutoReadBalances} />
      <PackyCodeImagesCard call={call} t={t} autoReadBalances={autoReadBalances} />
      <ClaudeCliCard call={call} t={t} />
      <CodexCliCard call={call} t={t} />
      <AntigravityCliCard rpc={rpc} t={t} />
      <ModelsCard call={call} t={t} />
      <SearchCard call={call} t={t} />
      <AutoReviewCard call={call} t={t} />
      <AdvancedCard call={call} t={t} />
      <VersionCard call={call} t={t} />
      <DiagnosticsCard call={call} t={t} />
      <Card title={t('communityTitle')}>
        <p className="pkc-note">{t('communityIntro')}</p>
        <img className="pkc-community-qr" src={communityQr} alt={t('communityQrAlt')} width="1080" height="1920" loading="lazy" decoding="async" />
      </Card>
    </div>
  )
}

const COMPACTION_LABELS = { running: 'cliCompacting', completed: 'cliCompacted', interrupted: 'cliCompactInterrupted', failed: 'cliCompactFailed' }

function PackyCodeComposerQuota({ rpc, t, directory, sessionId, session }) {
  const call = useCaller(rpc, CHANNEL)
  const snapshot = react.useSyncExternalStore(
    listener => directory.subscribe(listener),
    () => directory.getSnapshot(),
  )
  const enabled = snapshot?.current?.provider === PROVIDER
  const model = snapshot?.current?.model
  const running = react.useSyncExternalStore(
    listener => session?.subscribe?.(listener) ?? (() => {}),
    () => session?.getSnapshot?.()?.running === true,
  )
  const [balance, setBalance] = react.useState()
  const [activity, setActivity] = react.useState()
  const refresh = react.useRef(() => {})

  react.useEffect(() => {
    if (!enabled) {
      setBalance(undefined)
      return undefined
    }
    let live = true
    let pending = false
    let generation = 0
    let timer
    const stopTimer = () => {
      if (timer !== undefined) {
        window.clearInterval(timer)
        timer = undefined
      }
    }
    const ensureTimer = () => {
      if (timer === undefined) {
        timer = window.setInterval(() => tick(false), REFRESH_MS)
      }
    }
    // Hovering the figure asks for the host's cached balance as well; one read at a time unless preference changed.
    const tick = (forceCheck = false) => {
      if (pending && !forceCheck) return
      const current = ++generation
      pending = true
      const payload = model === undefined ? { composer: true } : { model, composer: true }
      call('balance', payload).then(value => {
        if (!live || current !== generation) return
        if (value?.showComposerBalance === false) {
          stopTimer()
          setBalance(undefined)
          return
        }
        ensureTimer()
        setBalance({ ...value, model })
      }).catch(() => {
        if (live && current === generation) setBalance(undefined)
      }).finally(() => {
        if (current === generation) pending = false
      })
    }
    const onComposerUpdated = () => tick(true)
    refresh.current = () => tick(false)
    ensureTimer()
    tick(true)
    window.addEventListener('packycode-composer-updated', onComposerUpdated)
    return () => {
      live = false
      generation += 1
      refresh.current = () => {}
      stopTimer()
      window.removeEventListener('packycode-composer-updated', onComposerUpdated)
    }
  }, [call, enabled, model, running])

  react.useEffect(() => {
    setActivity(undefined)
    if (!enabled || !running || !sessionId) return undefined
    let live = true
    let pending = false
    const tick = async () => {
      if (pending) return
      pending = true
      try {
        const value = await call('conversation/activity', { sessionId, model })
        if (live) setActivity({ ...value, sessionId, model })
      } catch {
        if (live) setActivity(undefined)
      } finally { pending = false }
    }
    void tick()
    // This reads only process memory. Balance and group reads keep their own cadence.
    const timer = window.setInterval(tick, 2000)
    return () => { live = false; window.clearInterval(timer) }
  }, [call, enabled, running, sessionId, model])

  if (!enabled) return null
  const current = running && activity?.sessionId === sessionId && activity?.model === model ? activity : undefined
  const compactLabel = COMPACTION_LABELS[current?.compaction]
  const ready = balance !== undefined && balance.model === model
  const selected = current?.selection ?? balance?.selection
  const keyId = selected === undefined ? balance?.activeId ?? balance?.keys?.find(entry => !entry.disabled)?.id : selected.keyId
  const row = ready ? balance.keys?.find(entry => entry.id === keyId) : undefined
  const routeLabel = ({
    http: t('keyClaudeHttp'), cli: t(selected?.groupsKnown === false ? 'composerClaudeUnknown' : 'keyClaudeCli'),
    antigravity: 'Antigravity CLI',
    codex: t('keyCodexCli') + '\n' + t('keyCodexHint'), 'gpt-http': t('keyGptHttp'),
  })[selected?.transport]
  // A key whose balance read failed is still usable; say the read failed
  // instead of claiming there is no key.
  return <>
    {compactLabel && <span className="pkc-meta" role="status">{t(compactLabel)}</span>}
    {ready && !running && selected?.uncovered && <span className="pkc-warn" role="status">{t('gptUncovered')}</span>}
    {ready && <QuotaHover
      row={row}
      fetchedAt={balance.fetchedAt}
      empty={keyId === undefined ? t('composerNoKey') : t('composerUnread')}
      copy={{ title: t('composerLabel'), key: t(current?.selection ? 'composerRunningKey' : 'composerKey'), route: routeLabel, failed: t('composerUnread') }}
      align="end"
      onRefresh={() => refresh.current()}
      t={t}
    />}
  </>
}

function MenuInfoTip({ label, description }) {
  const buttonRef = react.useRef(null)
  const tipId = react.useId()
  const [hovered, setHovered] = react.useState(false)
  const [focused, setFocused] = react.useState(false)
  const [pinned, setPinned] = react.useState(false)
  const open = hovered || focused || pinned

  react.useEffect(() => {
    if (!pinned || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined
    const dismiss = event => {
      if (buttonRef.current?.contains(event.target) === true) return
      setPinned(false)
    }
    document.addEventListener('mousedown', dismiss)
    return () => document.removeEventListener('mousedown', dismiss)
  }, [pinned])

  react.useEffect(() => {
    if (!open) return undefined
    const trigger = buttonRef.current
    if (typeof document === 'undefined' || !document.body || typeof trigger?.getBoundingClientRect !== 'function') {
      return undefined
    }
    const tip = document.createElement('div')
    tip.id = tipId
    tip.className = 'pkc-menu-tooltip'
    tip.setAttribute('role', 'tooltip')
    tip.textContent = description
    tip.style.visibility = 'hidden'
    document.body.append(tip)

    const rect = trigger.getBoundingClientRect()
    const tipRect = tip.getBoundingClientRect()
    const margin = 12
    const gap = 8
    const vw = typeof window !== 'undefined' && typeof window.innerWidth === 'number' ? window.innerWidth : 1024
    const vh = typeof window !== 'undefined' && typeof window.innerHeight === 'number' ? window.innerHeight : 768
    const width = tipRect.width || 240
    const height = tipRect.height || 40
    const left = Math.max(margin, Math.min(vw - width - margin, rect.left + rect.width / 2 - width / 2))
    const top = rect.top - height - gap >= margin ? rect.top - height - gap : Math.min(vh - height - margin, rect.bottom + gap)
    tip.style.left = `${Math.round(left)}px`
    tip.style.top = `${Math.round(top)}px`
    tip.style.visibility = 'visible'
    return () => tip.remove()
  }, [open, tipId, description])

  return (
    <button
      ref={buttonRef}
      type="button"
      className="pkc-menu-info"
      aria-label={label}
      aria-describedby={open ? tipId : undefined}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => { setFocused(false); setPinned(false) }}
      onClick={event => {
        event?.stopPropagation?.()
        setPinned(value => !value)
      }}
    >
      <svg width="12" height="12" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <circle cx="7" cy="7" r="6" stroke="currentColor" strokeWidth="1.2" />
        <path d="M7 6.3v3.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
        <circle cx="7" cy="4.2" r="0.75" fill="currentColor" />
      </svg>
    </button>
  )
}

function GptContextChoices({ t, value, disabled, onSelect }) {
  const noteId = react.useId()
  return (
    <div role="menu" aria-label={t('gptContextLabel')} aria-describedby={noteId}>
      {GPT_CONTEXT_WINDOWS.map(id => (
        <button
          key={id}
          type="button"
          role="menuitemradio"
          className="pkc-menu-option pkc-menu-choice"
          aria-checked={id === value}
          autoFocus={id === value}
          disabled={disabled}
          onClick={() => onSelect(id)}
        >
          {id.toUpperCase()}
          {id === value && (
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="m2.5 7 3 3 6-6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </button>
      ))}
      <p className="pkc-note pkc-menu-note" id={noteId}>{t('gptContextNote')}</p>
    </div>
  )
}

function PackyCodeGptOptions({ rpc, t, directory, locked, reportFailure, openPane, dismiss, contextPane = false }) {
  const snapshot = react.useSyncExternalStore(
    listener => directory.subscribe(listener),
    () => directory.getSnapshot(),
  )
  const enabled = snapshot?.current?.provider === PROVIDER && isGptResponsesModel(snapshot.current.model)
  const { state, unavailable, busy, error, update } = useGptSettings(rpc, enabled, reportFailure)
  const [expanded, setExpanded] = react.useState(false)

  if (!enabled || unavailable) return null
  const fast = state?.gptFastMode === true
  const disabled = locked === true || busy || state?.writable !== true
  const label = t('gptFastMenuLabel')
  const selected = state?.gptContextWindow
  const title = t('gptContextLabel')
  const inline = typeof openPane !== 'function'
  const showChoices = () => {
    if (disabled) return
    if (inline) setExpanded(open => !open)
    else openPane({ key: GPT_CONTEXT_PANE, title })
  }
  const choose = next => {
    if (disabled) return
    const close = () => {
      setExpanded(false)
      dismiss?.()
    }
    if (next === selected) close()
    else update({ gptContextWindow: next }, t('gptContextFailed'), close)
  }
  const failure = error !== undefined && <p className="pkc-error pkc-menu-error" role="alert">{error}</p>
  const choices = <GptContextChoices t={t} value={selected} disabled={disabled} onSelect={choose} />
  if (contextPane) return <>{choices}{failure}</>
  return (
    <>
      <div className="pkc-menu-option">
        <span className="pkc-menu-option-label">
          <span>{label}</span>
          <MenuInfoTip label={t('gptFastMenuInfoLabel')} description={t('gptFastMenuDescription')} />
        </span>
        <Toggle
          className="pkc-menu-toggle"
          checked={fast}
          disabled={disabled}
          aria-label={label}
          onChange={next => update({ gptFastMode: next }, t('gptFastFailed'))}
        />
      </div>
      {GPT_CONTEXT_WINDOWS.includes(selected) && (
        <button
          type="button"
          role="menuitem"
          className="pkc-menu-option pkc-menu-choice"
          data-model-menu-pane={GPT_CONTEXT_PANE}
          aria-haspopup="menu"
          aria-expanded={inline ? expanded : undefined}
          disabled={disabled}
          onClick={showChoices}
        >
          <span>{title}</span>
          <span className="pkc-menu-value">{selected.toUpperCase()}</span>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="m4.5 2.5 3.5 3.5-3.5 3.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      )}
      {inline && expanded && choices}
      {failure}
    </>
  )
}

export const inject = ['slots', 'locale', 'connection']

export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'packycode-api: copy')
  ctx.effect(() => {
    const tag = document.createElement('style')
    tag.dataset.plugin = 'dsh-packycode-api'
    tag.textContent = STYLE
    document.head.append(tag)
    return () => tag.remove()
  }, 'packycode-api: style')
  const connection = ctx.get('connection')
  const t = ctx.locale.bind(NS)
  const call = channelCaller(connection.rpc, CHANNEL)
  installImagePresentation(ctx, t, call)
  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
    name: 'tool.call.toolview', key: 'claude_code', inject: () => ({ t }),
  }, ClaudeToolCard))
  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
    name: 'tool.call.toolview', key: 'codex_cli', inject: () => ({ t }),
  }, CodexToolCard))
  ctx.inject(['uiConversation'], scope => {
    const events = scope.get('uiConversation')?.events
    if (typeof events?.register !== 'function') return
    scope.effect(() => events.register(claudeTaskNode), 'packycode-api: Claude task list')
    scope.slots.inject('conversation.chat.node', () => scope.slots.register({
      name: 'conversation.chat.node', key: CLAUDE_TASKS, inject: () => ({ t }),
    }, ClaudeTaskList))
  })
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'packycode-api',
    order: 17,
    label: () => t('nav'),
    locale: NS,
    inject: () => ({ rpc: connection.rpc, t }),
  }, PackyCodeSection))
  ctx.inject(['modelDirectories'], scope => registerComposerSlots(scope, connection, call, t))
}

function registerComposerSlots(ctx, connection, call, t) {
  installGeminiTerminalReview(ctx, call, t)
  const gptMenuProps = sessionId => ({
    rpc: connection.rpc,
    t,
    directory: ctx.modelDirectories.directoryFor(sessionId).store,
  })
  ctx.slots.inject('conversation.input.model.options', () => ctx.slots.register({
    name: 'conversation.input.model.options',
    id: 'packycode-gpt-fast',
    order: 10,
    locale: NS,
    inject: gptMenuProps,
  }, PackyCodeGptOptions))
  ctx.slots.inject('conversation.input.model.pane', () => ctx.slots.register({
    name: 'conversation.input.model.pane',
    key: GPT_CONTEXT_PANE,
    locale: NS,
    inject: sessionId => ({ ...gptMenuProps(sessionId), contextPane: true }),
  }, PackyCodeGptOptions))
  ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
    name: 'conversation.input.right',
    id: 'packycode-api-balance',
    order: 17,
    locale: NS,
    inject: sessionId => ({
      rpc: connection.rpc,
      t,
      sessionId,
      session: ctx.get('sessions')?.binding?.(sessionId)?.session,
      directory: ctx.modelDirectories.directoryFor(sessionId).store,
    }),
  }, PackyCodeComposerQuota))
  ctx.inject(['sessions', 'conversation'], scope => {
    const sessions = scope.get('sessions')
    const conversation = scope.get('conversation')
    if (typeof sessions?.scope !== 'function' || typeof conversation?.input?.for !== 'function') return
    scope.slots.inject('conversation.input.left', () => scope.slots.register({
      name: 'conversation.input.left', id: 'packycode-image-create', order: 31,
      inject: sessionId => ({
        call, t, directory: ctx.modelDirectories.directoryFor(sessionId).store,
        prepare: text => {
          const session = sessions.scope(sessionId)
          if (session === undefined) throw new Error('Composer unavailable')
          const input = conversation.input.for(session)
          const draft = input.state.getSnapshot()
          if (draft.phase !== 'plain' || draft.occurrences?.length) throw new Error('Composer busy')
          input.setDraft([draft.draft, text].filter(Boolean).join('\n\n'))
        },
      }),
    }, PackyCodeImageShortcut))
  })
}
