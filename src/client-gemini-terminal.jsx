import * as react from 'react'
import { isAntigravityModel } from './antigravity-models.js'

const noop = () => () => {}

function GeminiTerminalReview({ call, t, directory, session, sessionId }) {
  const selection = () => {
    const current = directory.getSnapshot()?.current
    return current?.provider === 'packycode' && isAntigravityModel(current.model) ? current.model : undefined
  }
  const model = react.useSyncExternalStore(fn => directory.subscribe(fn), selection)
  const running = react.useSyncExternalStore(typeof session?.subscribe === 'function' ? fn => session.subscribe(fn) : noop, () => session?.getSnapshot?.()?.running === true)
  const permissions = session?.projections?.faceOf?.('permissions')
  const preset = react.useSyncExternalStore(permissions ? fn => permissions.subscribe(fn) : noop, () => permissions?.getSnapshot()?.currentValue)
  const [view, setView] = react.useState('hidden')
  const request = react.useRef()
  const eligible = !!model && !running && typeof session?.command === 'function' && (!permissions || preset === 'danger-full-access')

  react.useEffect(() => {
    setView('hidden')
    if (!eligible) return
    const token = { session, model, busy: false }
    request.current = token
    call('gemini/terminal-review', { sessionId, model }).then(result => {
      if (request.current === token && result?.available) setView('ready')
    }).catch(() => {})
    return () => { request.current = undefined }
  }, [call, eligible, model, session, sessionId])

  async function switchPreset() {
    const token = request.current
    const current = () => request.current === token && selection() === model && !session.getSnapshot?.()?.running
      && (!permissions || permissions.getSnapshot()?.currentValue === 'danger-full-access')
    if (!token || token.session !== session || token.model !== model || token.busy || !current()) return
    token.busy = true
    setView('pending')
    try {
      const check = await call('gemini/terminal-review', { sessionId, model })
      if (!current()) return
      if (!check?.available) { setView('hidden'); return }
      // Same session-scoped command as DSH's own permission picker. Leave the draft and any prior actions alone.
      const result = await session.command('/permission workspace-write')
      if (result?.ok !== true || result.value?.matched !== true) throw new Error('Permission preset unavailable')
      if (request.current === token) setView('hidden')
    } catch {
      if (request.current === token) setView('error')
    } finally { token.busy = false }
  }

  if (!eligible || request.current?.session !== session || request.current?.model !== model || view === 'hidden') return null
  return <div className="pkc-terminal-review">
    <span role={view === 'error' ? 'alert' : undefined}>{t(view === 'error' ? 'windowsTerminalSwitchFailed' : 'windowsTerminalHint')}</span>
    <button className="pkc-btn" type="button" disabled={view === 'pending'} onClick={switchPreset}>{t('windowsTerminalSwitch')}</button>
  </div>
}

export function installGeminiTerminalReview(ctx, call, t) {
  ctx.inject(['sessions'], scope => {
    const sessions = scope.get('sessions')
    if (typeof sessions?.binding !== 'function') return
    scope.slots.inject('conversation.input.dock', () => scope.slots.register({
      name: 'conversation.input.dock', id: 'packycode-gemini-terminal-review', order: 20,
      inject: sessionId => ({
        call, t, sessionId, session: sessions.binding(sessionId)?.session,
        directory: ctx.modelDirectories.directoryFor(sessionId).store,
      }),
    }, GeminiTerminalReview))
  })
}
