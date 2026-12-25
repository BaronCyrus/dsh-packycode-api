/**
 * The loopback RPC surface behind the settings panel and the composer chip.
 *
 * Every reply carries only what this plugin owns: key labels and state, the
 * balance and group projections the host built, host overrides, whether this
 * device has the Claude Code CLI and which transport Claude requests take, the
 * plugin version, web search, auto review and model visibility preferences
 * with the auto review counts, bounded
 * session-authorized original PNG chunks, or a numbers-only session
 * diagnosis. Key material never crosses this boundary.
 *
 * @module dsh-packycode-api/rpc
 */

import { DEFAULT_API_HOST, DEFAULT_STATUS_HOST } from './constants.js'
import { normalizeHost, normalizeStatusHost } from './hosts.js'
import { claudeTransportFor, isClaudeModel } from './claude-transport.js'
import { isGptResponsesModel, usesCodexCli } from './gpt-fast-mode.js'
import { isAntigravityModel } from './antigravity-models.js'
import { pickKeyForModel } from './groups.js'
import { firstUsableKey } from './key-ring.js'
import { DEFAULT_GROUP_WAIT_MS } from './key-chooser.js'

export { normalizeHost } from './hosts.js'
export { createAntigravityCliRpc } from './antigravity-cli-rpc.js'

const ok = value => ({ ok: true, value })
// Connection 0.2 validates all three error fields, even on plugin channels.
const failed = message => ({ ok: false, error: { code: 'packycode/request-failed', message, details: {} } })

/** Only sentences this plugin authored may reach the browser. */
const SAFE_MESSAGE = /^(?:PackyCode|That |Unknown |PackyCode's |add |the )[\s\S]{0,180}$/u

const keyId = payload => String(payload?.id ?? '')

/**
 * Build the RPC handler.
 * @param options - the key ring, the balance and group readers, the host
 *   preference, and the optional Claude Code CLI support, plugin manager and
 *   web search controller (without one, its endpoints refuse).
 * @returns a handler for `connection.rpc.handle(CHANNEL, handler)`.
 */
export function createPackyCodeRpc({ ring, balance, groups, hosts, preference, claude, codex, conversationActivity, geminiTerminalReview, pluginManager, search, autoReview, modelSelection, routeSettings, composerSettings, gptSettings, images, imageOriginals, diagnostics }) {
  const need = (service, message) => {
    if (service === undefined) throw new Error(message)
    return service
  }
  const cli = () => need(claude, 'PackyCode Claude Code CLI support is unavailable in this runtime')
  const codexCli = () => need(codex, 'PackyCode Codex CLI management is unavailable in this runtime')
  const manager = () => need(pluginManager, 'PackyCode plugin version is unavailable')
  const webSearch = () => need(search, 'PackyCode web search is unavailable in this runtime')
  const review = () => need(autoReview, 'PackyCode auto review is unavailable in this runtime')
  const groupReader = () => need(groups, 'PackyCode key groups are unavailable in this runtime')
  const models = () => need(modelSelection, 'PackyCode model selection is unavailable in this runtime')
  const route = () => need(routeSettings, 'PackyCode route settings are unavailable in this runtime')
  const composer = () => need(composerSettings, 'PackyCode composer settings are unavailable in this runtime')
  const gpt = () => need(gptSettings, 'PackyCode GPT settings are unavailable in this runtime')
  const imageSupport = () => need(images, 'PackyCode images are unavailable in this runtime')
  const originals = () => need(imageOriginals, 'PackyCode original images are unavailable in this runtime')
  const diagnosis = () => need(diagnostics, 'PackyCode diagnostics are unavailable in this runtime')

  const status = async () => ({
    ...(await ring.list()),
    hosts: hosts(),
    writable: preference.writable === true,
    defaults: { apiHost: DEFAULT_API_HOST, statusHost: DEFAULT_STATUS_HOST },
    ...(composerSettings === undefined ? {} : { composerBalance: composerSettings.status() }),
  })

  /** The composer's estimate uses only public key records and the request chooser's coverage rule. */
  const previewSelection = async (state, model, signal) => {
    const usable = state.keys.filter(entry => !entry.disabled)
    if (groups && (usable.length > 1 || (usable.length > 0 && (isClaudeModel(model) || isAntigravityModel(model) || isGptResponsesModel(model))))) {
      const timeout = AbortSignal.timeout(DEFAULT_GROUP_WAIT_MS)
      const read = groups.read({ signal: signal ? AbortSignal.any([signal, timeout]) : timeout }).catch(() => undefined)
      if (!groups.hasReading?.()) await read
    }
    const chosen = pickKeyForModel(model, firstUsableKey(state), usable, (id, name) => groups?.covers?.(id, name))
    if (!chosen) return {}
    if (isAntigravityModel(model)) return { keyId: chosen.id, transport: 'antigravity' }
    if (isGptResponsesModel(model)) {
      const names = groups?.groupsOf?.(chosen.id)
      // Model coverage and a gateway decision on an individual CLI request
      // are independent. Only show missing coverage when the chooser knows it.
      return {
        keyId: chosen.id,
        ...(names?.length ? { transport: usesCodexCli(names) ? 'codex' : 'gpt-http' } : {}),
        ...(chosen.uncovered ? { uncovered: true } : {}),
      }
    }
    if (!isClaudeModel(model)) return { keyId: chosen.id }
    const route = claudeTransportFor({ groups: groups?.groupsOf?.(chosen.id) })
    return { keyId: chosen.id, transport: route.transport, groupsKnown: route.reason === 'group' }
  }

  /**
   * Key mutations, each answered with the new status. Every one drops the
   * cached balance; one that changes which keys exist also drops the groups.
   */
  const keyMutations = {
    'keys/add': { run: payload => ring.add(payload?.key, payload?.label), changesKeys: true },
    'keys/rename': { run: payload => ring.rename(keyId(payload), payload?.label) },
    'keys/remove': { run: payload => ring.remove(keyId(payload)), changesKeys: true },
    'keys/remove-all': { run: () => ring.removeAll(), changesKeys: true },
    'keys/select': { run: payload => ring.select(keyId(payload)) },
    'keys/enable': { run: payload => ring.enable(keyId(payload)) },
  }

  const endpoints = {
    status: () => status(),
    balance: async (payload, signal) => {
      const showComposerBalance = composerSettings?.read?.()?.showComposerBalance !== false
      if (payload?.composer === true && !showComposerBalance) {
        return { showComposerBalance: false }
      }
      const model = payload?.model
      const [value, selection] = await Promise.all([
        balance.read({ force: payload?.force === true, signal }),
        ring.list().then(async state => ({
          activeId: state.activeId,
          ...(typeof model === 'string' && model ? { selection: await previewSelection(state, model, signal) } : {}),
        })),
      ])
      return {
        ...value,
        ...selection,
        ...(composerSettings === undefined ? {} : { showComposerBalance }),
      }
    },
    'gemini/terminal-review': payload => ({
      available: typeof payload?.sessionId === 'string' && isAntigravityModel(payload.model) && geminiTerminalReview?.(payload.sessionId, payload.model) === true,
    }),
    'conversation/activity': payload => conversationActivity?.(payload?.sessionId, payload?.model) ?? {},
    groups: async payload => {
      const reading = await groupReader().read({ force: payload?.force === true })
      if (claude === undefined) return reading
      // Which transport each key's Claude requests take; group names only.
      return { ...reading, keys: reading.keys.map(entry => ({ ...entry, claudeTransport: claude.transportFor(entry.groups) })) }
    },
    'hosts/update': async payload => {
      if (preference.writable !== true) throw new Error('PackyCode host overrides are not writable in this profile')
      await preference.set({
        apiHost: normalizeHost(payload?.apiHost, hosts().apiHost),
        statusHost: normalizeStatusHost(payload?.statusHost, hosts().statusHost),
      })
      balance.invalidate()
      groups?.invalidate()
      images?.invalidateBalance?.()
      images?.invalidateGroups?.()
      return status()
    },
    'codex-cli/status': payload => codexCli().status({ force: payload?.force === true }),
    'codex-cli/latest': async payload => ({ version: await codexCli().latest({ force: payload?.force === true }) }),
    'codex-cli/path': async payload => {
      await codexCli().setPath(payload?.path)
      return codexCli().status({ force: true })
    },
    'codex-cli/install': () => { codexCli().install(); return codexCli().status() },
    'codex-cli/update': () => { codexCli().update(); return codexCli().status() },
    'claude-cli/status': payload => cli().status({ force: payload?.force === true }),
    // Starts the install and answers at once; the panel polls the status
    // instead of holding one request open for minutes.
    'claude-cli/install': () => {
      cli().install()
      return cli().status()
    },
    // Updates a CLI that is too old or behind npm's latest; like the install
    // it answers at once and the panel polls the status.
    'claude-cli/update': () => {
      cli().update()
      return cli().status()
    },
    'plugin/version': (payload, signal) => manager().read({ force: payload?.force === true, signal }),
    'plugin/update': (_payload, signal) => manager().update({ signal }),
    'search/status': () => webSearch().status(),
    'search/update': payload => webSearch().update({
      searchProvider: payload?.searchProvider,
      searchBackend: payload?.searchBackend,
    }),
    'auto-review/status': () => review().status(),
    'auto-review/update': payload => review().update({ autoReviewModel: payload?.autoReviewModel }),
    'models/status': () => models().status(),
    'models/update': payload => models().update({ selectedIds: payload?.selectedIds }),
    'route/status': () => route().status(),
    'route/update': payload => route().update({
      ...(payload?.maxRetries === undefined ? {} : { maxRetries: payload.maxRetries }),
      ...(payload?.streamIdleTimeoutMs === undefined ? {} : { streamIdleTimeoutMs: payload.streamIdleTimeoutMs }),
    }),
    'composer/status': () => composer().status(),
    'composer/update': payload => composer().update({
      showComposerBalance: payload?.showComposerBalance, autoReadSettingsBalance: payload?.autoReadSettingsBalance,
    }),
    'gpt/status': () => gpt().status(),
    'gpt/update': payload => gpt().update({
      gptFastMode: payload?.gptFastMode,
      gptContextWindow: payload?.gptContextWindow,
    }),
    'images/status': () => imageSupport().status(),
    'images/balance': (payload, signal) => imageSupport().readBalance({ force: payload?.force === true, signal }),
    'images/groups': (payload, signal) => imageSupport().readGroups({ force: payload?.force === true, signal }),
    'images/original': (payload, signal) => originals().info(payload, signal),
    'images/original/chunk': (payload, signal) => originals().chunk(payload, signal),
    'images/update': payload => imageSupport().update(payload),
    'images/keys/add': payload => imageSupport().mutate('add', { key: payload?.key, label: payload?.label }),
    'images/keys/rename': payload => imageSupport().mutate('rename', { id: payload?.id, label: payload?.label }),
    'images/keys/remove': payload => imageSupport().mutate('remove', { id: payload?.id }),
    'images/keys/select': payload => imageSupport().mutate('select', { id: payload?.id }),
    'images/keys/enable': payload => imageSupport().mutate('enable', { id: payload?.id }),
    'diagnostics/sessions': (_payload, signal) => diagnosis().list(signal),
    'diagnostics/session': (payload, signal) => diagnosis().read(payload, signal),
  }

  return async (endpoint, payload, signal) => {
    try {
      const mutation = Object.hasOwn(keyMutations, endpoint) ? keyMutations[endpoint] : undefined
      if (mutation !== undefined) {
        await mutation.run(payload)
        balance.invalidate()
        if (mutation.changesKeys) groups?.invalidate()
        return ok(await status())
      }
      const handle = Object.hasOwn(endpoints, endpoint) ? endpoints[endpoint] : undefined
      if (handle === undefined) return failed('Unknown PackyCode endpoint')
      return ok(await handle(payload, signal))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return failed(SAFE_MESSAGE.test(message) ? message : 'PackyCode request failed')
    }
  }
}
