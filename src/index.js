/**
 * dsh-packycode-api — a self-contained PackyCode route for DeepSeek Harness.
 *
 * The plugin builds its own pi-ai provider, model catalog, key ring, balance
 * and group readers, then registers the route through the same public
 * `llm.registerAdapter` API the shipped adapters use. Nothing here reads the
 * profile's composition config, so installing the package is the whole setup:
 * the picker shows the models and the user only pastes API keys.
 *
 * This module only composes; each concern lives in its own module.
 *
 * @module dsh-packycode-api
 */

import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'

import z from '@deepseek-ai/schemastery'

import { AUTO_REVIEW_MODELS, createJevReviewer, DEFAULT_AUTO_REVIEW_MODEL, RETIRED_AUTO_REVIEW_MODELS } from './auto-review.js'
import { createAutoReviewController } from './auto-review-controller.js'
import { createBalanceReader } from './balance.js'
import { createClaudeAgentBridge } from './claude-agent-tools.js'
import { createAntigravityReviewBridge } from './antigravity-review.js'
import { antigravityAccess, createAntigravityTransport, createWindowsTerminalReview, revokesAntigravityAccess } from './antigravity-transport.js'
import { createAntigravityCliManager } from './antigravity-install.js'
import { ANTIGRAVITY_CLI_CHANNEL, createAntigravityCliRpc } from './antigravity-cli-rpc.js'
import { lookupTableFiles } from './gemini-table-files.js'
import { isAntigravityModel } from './antigravity-models.js'
import { sessionUuid } from './claude-api.js'
import { isClaudeCliOutdated } from './claude-binary.js'
import { createClaudeCliManager, createClaudeLatestReader } from './claude-install.js'
import { createClaudeCliTransport } from './claude-cli-transport.js'
import { claudeTransportFor, isClaudeModel } from './claude-transport.js'
import {
  CHANNEL,
  DEFAULT_API_HOST,
  DEFAULT_STATUS_HOST,
  DISPLAY_NAME,
  IMAGE_KEY_RECORD_ID,
  PLUGIN_ID,
  PROVIDER,
  SETTINGS_NAMESPACE,
} from './constants.js'
import { createDiagnostics } from './diagnostics.js'
import { createGroupReader } from './groups.js'
import { DEFAULT_IMAGE_MODEL, IMAGE_MODEL_IDS, IMAGE_QUALITIES, RETIRED_IMAGE_MODELS } from './image-models.js'
import { createImageController } from './image-settings.js'
import { createImageOriginalReader } from './image-originals.js'
import { createPackyCodeImageClient, createPackyCodeImageTool } from './images.js'
import { normalizeHost, statusHostOrder } from './hosts.js'
import { createKeyChooser } from './key-chooser.js'
import { PackyCodeKeyRing } from './key-ring.js'
import { createModelSelectionController } from './model-selection.js'
import { currentRequest } from './request-context.js'
import { createNetworkLog } from './network.js'
import { createPackyCodePluginManager } from './plugin-version.js'
import { createComposerSettingsController, DEFAULT_SHOW_COMPOSER_BALANCE } from './composer-settings.js'
import { DEFAULT_GPT_FAST_MODE, isGptResponsesModel, usesCodexCli } from './gpt-fast-mode.js'
import { createCodexBridge } from './codex-agent.js'
import { createCodexCliManager } from './codex-install.js'
import { createCodexTransport } from './codex-transport.js'
import { createGptSettingsController, DEFAULT_GPT_CONTEXT_WINDOW, GPT_CONTEXT_WINDOWS } from './gpt-settings.js'
import { connectSettings, fieldValue, live, unwritable } from './preferences.js'
import { createRouteAdapter } from './route.js'
import {
  createRouteSettingsController,
  DEFAULT_MAX_RETRIES,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  MAX_MAX_RETRIES,
  MAX_STREAM_IDLE_TIMEOUT_MS,
  MIN_MAX_RETRIES,
  MIN_STREAM_IDLE_TIMEOUT_MS,
} from './route-settings.js'
import { createPackyCodeRpc } from './rpc.js'
import { DEFAULT_SEARCH_BACKEND, SEARCH_BACKENDS, SEARCH_MODE_DEFAULT, SEARCH_MODES } from './search.js'
import { createProfileSearchComposition } from './search-composition.js'
import { createSearchController } from './search-controller.js'

export const name = PLUGIN_ID
/** Each feature acquires its own DSH services when they become available. */
export const inject = []

/** Host overrides and preferences; a profile that never sets them keeps the defaults. */
export const Config = z.object({
  apiHost: z.string().default(DEFAULT_API_HOST),
  statusHost: z.string().default(DEFAULT_STATUS_HOST),
  /**
   * Web search routing: `default` leaves DSH's search alone, `auto` searches
   * through PackyCode for PackyCode sessions only, `packycode` for every
   * request DSH's own search would have served.
   */
  searchProvider: live(z.union([...SEARCH_MODES]).default(SEARCH_MODE_DEFAULT)),
  /** Which PackyCode model runs a search: `deepseek` or `gpt`. */
  searchBackend: live(z.union([...SEARCH_BACKENDS]).default(DEFAULT_SEARCH_BACKEND)),
  /** Only the picker is filtered; an existing session can keep its model. */
  hiddenModels: live(z.array(z.string()).default([])),
  imageEnabled: live(z.boolean().default(true)),
  /** A retired engine still parses, hidden, and is read as its successor. */
  imageModel: live(z.union([...IMAGE_MODEL_IDS, ...Object.keys(RETIRED_IMAGE_MODELS).map(id => z.const(id).hidden())]).default(DEFAULT_IMAGE_MODEL)),
  imageQuality: live(z.union([...IMAGE_QUALITIES]).default('auto')),
  /** Path to the Claude Code CLI; empty means "the usual install places, then PATH". */
  claudeCliPath: live(z.string().default('')),
  /** A host executable, never a command line. Empty means automatic discovery. */
  codexCliPath: live(z.string().default('')),
  /**
   * Which model DSH's official 自动审查 reviews with: `jev-1.14.0` or
   * `deepseek-flash` through PackyCode, or `session` for its own default. A
   * retired reviewer value still parses as a hidden choice and reads as its
   * successor, like a retired image engine.
   */
  autoReviewModel: live(z.union([
    ...AUTO_REVIEW_MODELS,
    ...Object.keys(RETIRED_AUTO_REVIEW_MODELS).map(id => z.const(id).hidden()),
  ]).default(DEFAULT_AUTO_REVIEW_MODEL)),
  /** Step-level retries on transient, rate-limit or key-rotation failures across the PackyCode route. */
  maxRetries: live(z.number().step(1).min(MIN_MAX_RETRIES).max(MAX_MAX_RETRIES).default(DEFAULT_MAX_RETRIES)),
  /** Idle watchdog bound (ms) between streamed events on the HTTP route. */
  streamIdleTimeoutMs: live(z.number().step(1).min(MIN_STREAM_IDLE_TIMEOUT_MS).max(MAX_STREAM_IDLE_TIMEOUT_MS).default(DEFAULT_STREAM_IDLE_TIMEOUT_MS)),
  /** Whether the chat composer displays PackyCode remaining balances; on by default. */
  showComposerBalance: live(z.boolean().default(DEFAULT_SHOW_COMPOSER_BALANCE)),
  /** Fetch balances automatically in the two key management cards. */
  autoReadSettingsBalance: live(z.boolean().default(true)),
  /** Whether PackyCode GPT Responses requests enable Fast mode (`service_tier: "priority"`); off by default. */
  gptFastMode: live(z.boolean().default(DEFAULT_GPT_FAST_MODE)),
  /** GPT conversation budget used by DSH's automatic pre-step compaction. */
  gptContextWindow: live(z.union([...GPT_CONTEXT_WINDOWS]).default(DEFAULT_GPT_CONTEXT_WINDOW)),
})

/** Mount each channel through the authenticated DSH Connection owned by its webServer scope. */
function registerHostChannel(ctx, channel, handler) {
  ctx.inject(['connection', 'webServer'], scope => {
    const service = scope.connection
    scope.effect(
      () => typeof service.register === 'function'
        ? service.register(scope, channel, handler)
        : service.rpc.handle(channel, handler),
      `${channel}: loopback RPC`,
    )
  })
}

export function apply(ctx, config) {
  const cli = createAntigravityCliManager()
  ctx.effect(() => () => cli.close(), 'Antigravity CLI installer')
  registerHostChannel(ctx, ANTIGRAVITY_CLI_CHANNEL, createAntigravityCliRpc(cli))
  ctx.inject(['llm', 'credentials'], scope => mountPackyCode(scope, config, ctx.fiber))
}

function mountPackyCode(ctx, config, profileFiber) {
  const ring = new PackyCodeKeyRing(ctx.credentials)
  const imageRing = new PackyCodeKeyRing(ctx.credentials, { recordId: IMAGE_KEY_RECORD_ID })

  // Read through on every call: on DSH 0.2 the preferences are volatile
  // references that change without restarting the plugin, and on 0.1.5 the
  // installed section replaces this source with its own.
  let source = () => ({
    apiHost: normalizeHost(config?.apiHost, DEFAULT_API_HOST),
    statusHost: normalizeHost(config?.statusHost, DEFAULT_STATUS_HOST),
    searchProvider: fieldValue(config?.searchProvider),
    searchBackend: fieldValue(config?.searchBackend),
    hiddenModels: fieldValue(config?.hiddenModels),
    imageEnabled: fieldValue(config?.imageEnabled),
    imageModel: fieldValue(config?.imageModel),
    imageQuality: fieldValue(config?.imageQuality),
    claudeCliPath: fieldValue(config?.claudeCliPath),
    codexCliPath: fieldValue(config?.codexCliPath),
    autoReviewModel: fieldValue(config?.autoReviewModel),
    maxRetries: fieldValue(config?.maxRetries),
    streamIdleTimeoutMs: fieldValue(config?.streamIdleTimeoutMs),
    showComposerBalance: fieldValue(config?.showComposerBalance),
    autoReadSettingsBalance: fieldValue(config?.autoReadSettingsBalance),
    gptFastMode: fieldValue(config?.gptFastMode),
    gptContextWindow: fieldValue(config?.gptContextWindow),
  })
  const hosts = () => {
    const current = source() ?? {}
    return {
      apiHost: normalizeHost(current.apiHost, DEFAULT_API_HOST),
      statusHost: normalizeHost(current.statusHost, DEFAULT_STATUS_HOST),
    }
  }
  /**
   * How requests to PackyCode's own hosts end at the transport level, for
   * the diagnostics card. It listens from load, so the first group reading
   * is in it too.
   */
  const network = createNetworkLog({ hosts: () => [hosts().apiHost, DEFAULT_API_HOST, ...statusHostOrder(hosts())] })
  ctx.effect(() => network.start(), 'packycode-api: network diagnostics')

  const balance = createBalanceReader({ listKeys: () => ring.secrets(), getHosts: hosts })
  const imageBalance = createBalanceReader({ listKeys: () => imageRing.secrets(), getHosts: hosts })
  /**
   * Which token groups each key is in, and so which models it can reach.
   * Nothing reads it at boot: the settings panel asks for it, and a request
   * with a choice of keys waits briefly for the first reading.
   */
  const groups = createGroupReader({ listKeys: () => ring.secrets(), getHosts: hosts })
  // Only foreground turns have a composer. Record the chosen key's ring ID
  // at dispatch, including retries, without exposing a credential to the UI.
  const runningTurns = new Map()
  const dispatchedTurn = model => {
    const request = currentRequest()
    const turn = request?.purpose === undefined ? runningTurns.get(request?.sessionId) : undefined
    return turn?.model === model ? turn : undefined
  }
  const keys = createKeyChooser({ ring, groups, logger: ctx.logger, onRotated: () => balance.invalidate(),
    onSelected(model, keyId) {
      const turn = dispatchedTurn(model)
      if (turn !== undefined) {
        turn.keyId = keyId
        if (isAntigravityModel(model)) turn.transport = 'antigravity'
        if (isGptResponsesModel(model)) turn.transport = usesCodexCli(groups.groupsOf(keyId)) ? 'codex' : 'gpt-http'
      }
    },
  })

  /** The session of the agent this turn runs for, when one is in scope. */
  const currentSession = () => {
    try {
      return ctx.get?.('agents')?.currentInitiator?.()?.session
    } catch {
      return undefined
    }
  }
  /** One Loader entry by row id, or undefined outside a Loader composition. */
  const loaderEntry = id => {
    try {
      return [...(ctx.get?.('loader')?.entries?.() ?? [])].find(entry => entry?.options?.id === id)
    } catch {
      return undefined
    }
  }
  const fallbackSessionId = `${PLUGIN_ID}-${randomUUID()}`
  const attachments = () => ctx.get?.('attachments') ?? ctx.attachments
  const modelPreference = { writable: false, set: undefined }
  const routePreference = { writable: false, set: undefined }
  const composerPreference = { writable: false, set: undefined }
  const gptPreference = { writable: false, set: undefined }
  let refreshModels = () => {}
  const modelSelection = createModelSelectionController({
    readPreference: () => source() ?? {},
    writePreference: patch => modelPreference.set(patch),
    isWritable: () => modelPreference.writable === true && typeof modelPreference.set === 'function',
    onChange: () => refreshModels(),
  })
  const routeSettings = createRouteSettingsController({
    readPreference: () => source() ?? {},
    writePreference: patch => routePreference.set(patch),
    isWritable: () => routePreference.writable === true && typeof routePreference.set === 'function',
    onChange: () => refreshModels(),
  })
  const composerSettings = createComposerSettingsController({
    readPreference: () => source() ?? {},
    writePreference: patch => composerPreference.set(patch),
    isWritable: () => composerPreference.writable === true && typeof composerPreference.set === 'function',
  })
  const gptSettings = createGptSettingsController({
    readPreference: () => source() ?? {},
    writePreference: patch => gptPreference.set(patch),
    isWritable: () => gptPreference.writable === true && typeof gptPreference.set === 'function',
    onChange: () => refreshModels(),
  })

  // ── the Claude Code CLI transport ─────────────────────────────────────────

  /**
   * Keys in a group that only serves the official client have their Claude
   * sessions run by this device's Claude Code CLI as the agent. Its tool
   * calls appear in DSH as `claude_code` calls: DSH shows them, asks when
   * Claude Code asks for permission, and reviews its plans.
   */
  const claudeCli = createClaudeCliManager({
    explicitPath: () => fieldValue(source()?.claudeCliPath),
    latestReader: createClaudeLatestReader(),
  })
  let agentBridge
  const cliTransport = createClaudeCliTransport({
    binary: async () => {
      let found = await claudeCli.detect()
      // A CLI updated in a terminal since the last check is used at once.
      if (isClaudeCliOutdated(found.version)) found = await claudeCli.detect({ force: true })
      if (typeof found.path !== 'string' || found.path === '') {
        throw Object.assign(new Error('Claude Code CLI is not installed'), { code: 'CLAUDE_CLI_MISSING' })
      }
      return found.path
    },
    version: () => claudeCli.lastDetection()?.version,
    nestedPermission: (key, request) => agentBridge.nestedPermission(key, request),
    logger: ctx.logger,
  })
  ctx.effect(() => () => cliTransport.close(), 'packycode-api: Claude Code CLI processes')
  /**
   * A DSH service as an agent sees it. On the Web surface an agent's plan
   * mode, like every row its preset owns, lives in the preset's isolated
   * realm, which this plugin's own context cannot see; elsewhere the host's
   * service answers.
   */
  const serviceFor = (agent, name) => {
    try {
      const scoped = agent === undefined ? undefined : ctx.get?.('agentPresets')?.serviceFor?.(agent, name)
      if (scoped !== undefined) return scoped
    } catch { /* a profile without agent presets */ }
    try { return ctx.get?.(name) } catch { return undefined }
  }
  agentBridge = createClaudeAgentBridge({
    transport: cliTransport,
    services: agent => ({
      userQuestions: serviceFor(agent, 'userQuestions'),
      planMode: serviceFor(agent, 'planMode'),
      permissionPresets: serviceFor(agent, 'permissionPresets'),
      approval: serviceFor(agent, 'approval'),
    }),
    logger: ctx.logger,
  })
  const codexCli = createCodexCliManager({ explicitPath: () => fieldValue(source()?.codexCliPath) })
  ctx.effect(() => () => codexCli.close(), 'packycode-api: Codex CLI management')
  const codexBridge = createCodexBridge({ serviceFor })
  const codex = createCodexTransport({
    binary: codexCli.binary,
    revision: codexCli.revision,
    groupsFor: key => groups.groupsOf(keys.idOf(key)),
    access(request) {
      const agent = ctx.get?.('agents')?.currentInitiator?.()
      return codexBridge.access(agent, request)
    },
  })
  ctx.effect(() => () => { codexBridge.close(); return codex.close() }, 'packycode-api: Codex CLI processes')
  const geminiReview = createAntigravityReviewBridge({ serviceFor })
  ctx.effect(() => () => geminiReview.close(), 'packycode-api: Gemini Auto review tools')
  const terminalReview = createWindowsTerminalReview()
  const antigravity = createAntigravityTransport({
    tableFiles(request, queries, signal) {
      const agent = ctx.get?.('agents')?.currentInitiator?.()
      return lookupTableFiles(agent, request, serviceFor, queries, signal)
    },
    access(request) {
      let agent
      try { agent = ctx.get?.('agents')?.currentInitiator?.() } catch { return {} }
      const policy = antigravityAccess(agent, request.sessionId, serviceFor, terminalReview)
      const review = policy.approve && geminiReview.forAgent(agent)
      return review ? { ...policy, review } : policy
    },
  })
  ctx.effect(() => () => antigravity.close(), 'packycode-api: Antigravity CLI processes')
  /** The agent a cc Claude request runs for, when the request is its own step. */
  const requestAgent = meta => {
    if (meta.purpose !== undefined) return undefined
    try {
      const agent = ctx.get?.('agents')?.currentInitiator?.()
      return agent !== undefined && sessionUuid(agent.id) === meta.sessionId ? agent : undefined
    } catch {
      return undefined
    }
  }
  /**
   * The provider and model an agent's next request runs on. The session's
   * own pick in the model picker overrides the agent's options in DSH's
   * request waterfall, so it is read first: a pending pick, else the last
   * request's model.
   */
  const nextModelOf = agent => {
    // The current host owns this session's pending/last-used selection and
    // deprecates looking up its projection by name.
    try {
      const next = agent.model?.current?.()
      if (typeof next?.provider === 'string' && typeof next?.model === 'string') return next
    } catch { /* older hosts expose only the projection */ }
    try {
      const state = ctx.get?.('sessionProjections')?.stateOf?.(agent.session, 'modelSelection')
      const next = state?.pending ?? state?.lastUsed
      if (typeof next?.provider === 'string' && typeof next?.model === 'string') return next
    } catch { /* a profile without the model-selection projection */ }
    try {
      const config = agent.session?.requestHeader?.()?.config
      if (typeof config?.provider === 'string' && typeof config?.model === 'string') return config
    } catch { /* no request yet */ }
    return { provider: agent?.options?.provider, model: agent?.options?.model }
  }
  /** The transport a Claude request on this key takes, by its last group reading. */
  const claudeTransportOf = keyId => claudeTransportFor({ groups: keyId === undefined ? undefined : groups.groupsOf(keyId) })
  /** Sessions whose running turn is Claude Code's; it may be waiting for DSH's tool results. */
  const cliTurns = new WeakSet()
  ctx.on?.('session/disposed', session => {
    runningTurns.delete(session.id)
    codexBridge.detach(session.id)
    void codex.closeSession(session.id, true)
    geminiReview.detach(session.id)
    void antigravity.closeSession(session.id)
  })
  /** Read the active key's groups in the background, for the routes still to come. */
  const readGroupsSoon = () => { void keys.active().then(key => (key === undefined ? undefined : keys.awaitGroups?.(key.id))).catch(() => undefined) }
  // A session that opens reads them before its first turn needs them.
  ctx.on?.('agent/created', readGroupsSoon)
  /**
   * DSH lists a step's tools before it calls the model, and Auto review only
   * reviews a call of a tool the step listed. So each turn decides its route
   * when it starts: a Claude turn for Claude Code gets the mirror tool before
   * its first step, any other turn loses it. A turn that starts on the CLI
   * stays there to its end, even if a group reading arrives during it.
   */
  ctx.on?.('session/event', (session, event) => {
    if (event?.type === 'agent/inbox/spliced' && event.data?.target === 'next-step'
      && event.data.inserted?.some(message => message.source?.kind === 'user')) {
      codex.wakeForSteering(session.id)
    }
    if (['permission/preset', 'sandbox/mode', 'approval/policy', 'plan/mode'].includes(event?.type)) void codex.closeSession(session.id)
    if (['permission/preset', 'sandbox/mode', 'approval/policy', 'plan/mode', 'turn/end'].includes(event?.type)) void antigravity.endReviewTurn(session.id)
    if (revokesAntigravityAccess(event)) {
      terminalReview.clear(session)
      void antigravity.permissionsChanged(session.id)
      return
    }
    if (event?.type === 'turn/end') {
      codexBridge.detach(session.id)
      void codex.endTurn(session.id)
      geminiReview.detach(session.id)
      cliTurns.delete(session)
      runningTurns.delete(session.id)
      return
    }
    if (event?.type !== 'turn/start') return
    let agent
    try { agent = ctx.get?.('agents')?.currentInitiator?.() } catch { return }
    if (agent === undefined || agent.session !== session) return
    const next = nextModelOf(agent)
    if (next.provider === PROVIDER && isGptResponsesModel(next.model)) {
      const keyId = keys.idFor(next.model)
      const names = keyId && groups.groupsOf(keyId)
      // DSH snapshots available tools before key resolution. Reserve the
      // inert receipt on a cold start, then strip it from all model inputs.
      if (!names?.length || usesCodexCli(names)) codexBridge.attach(agent)
      else codexBridge.detach(session.id)
    } else {
      codexBridge.detach(session.id)
      void codex.closeSession(session.id)
    }
    if (next.provider === PROVIDER && isAntigravityModel(next.model)) geminiReview.attach(agent)
    else {
      geminiReview.detach(session.id)
      void antigravity.closeSession(session.id, { keepInterrupted: true })
    }
    if (next.provider === PROVIDER) runningTurns.set(session.id, { model: next.model })
    else runningTurns.delete(session.id)
    const route = next.provider === PROVIDER && isClaudeModel(next.model) ? claudeTransportOf(keys.idFor(next.model)) : undefined
    if (route?.transport !== 'cli') {
      cliTurns.delete(session)
      agentBridge.detach(agent)
      return
    }
    cliTurns.add(session)
    agentBridge.attach(agent)
    if (route.reason === 'unknown') readGroupsSoon()
  })

  // ── the model route ───────────────────────────────────────────────────────

  // The official CLIs own their agent loops. DSH owns the native HTTP turns.
  const registration = ctx.llm.registerAdapter([PROVIDER], createRouteAdapter({
    ring, keys, fallbackSessionId, resolveAttachments: attachments,
    isModelVisible: modelSelection.isVisible,
    getRouteSettings: routeSettings.read,
    getGptFastMode: () => gptSettings.read().gptFastMode,
    getGptContextWindow: () => gptSettings.read().gptContextWindow,
    codex,
    antigravity,
    claudeCli: Object.freeze({
      followsGroups: () => true,
      choose: ({ apiKey, model }) => {
        if (!isClaudeModel(model)) return false
        const session = currentSession()
        const route = claudeTransportOf(keys.idOf(apiKey))
        const viaCli = (session !== undefined && cliTurns.has(session)) || route.transport === 'cli'
        const turn = dispatchedTurn(model)
        if (turn !== undefined) {
          turn.transport = viaCli ? 'cli' : 'http'
          turn.groupsKnown = route.reason === 'group'
        }
        return viaCli
      },
      fetch: (input, init, meta) => {
        const agent = requestAgent(meta)
        const route = { groupsKnown: claudeTransportOf(keys.idOf(meta.apiKey)).reason === 'group' }
        if (agent === undefined) return cliTransport.fetch(input, init, { ...meta, ...route })
        agentBridge.attach(agent)
        return cliTransport.fetch(input, init, { ...meta, ...route, ...agentBridge.permissionModes(agent) })
      },
    }),
    resolveWorkingDirectory: sessionId => {
      const session = currentSession()
      // A background/title call for another session must not inherit the
      // foreground workspace. Read fresh metadata on every model request.
      return session && (sessionId === undefined || session.id === sessionId) ? session.header?.cwd : undefined
    },
  }))
  refreshModels = () => {
    // Atomic replacement announces the changed catalog to DSH's model
    // directories without unmounting the route or interrupting a turn.
    if (typeof registration?.replace === 'function') registration.replace([PROVIDER])
    else ctx.emit?.('llm/adapters-updated')
  }
  ctx.llm.registerConfigurableProviders([{
    provider: PROVIDER,
    displayName: DISPLAY_NAME,
    settingsNs: SETTINGS_NAMESPACE,
    settingsPath: [],
  }])

  // ── preferences and web search ────────────────────────────────────────────

  const hostPreference = unwritable('PackyCode host overrides are not writable in this profile')
  const searchPreference = { writable: false, set: undefined }
  const imagePreference = { writable: false, set: undefined }
  const autoReviewPreference = { writable: false, set: undefined }
  const dshHome = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')
  /** The image keys' groups, read when the settings card asks: an engine may be listed in `image` and not in `image-sale`. */
  const imageGroups = createGroupReader({ listKeys: () => imageRing.secrets(), getHosts: hosts, modelIds: IMAGE_MODEL_IDS })
  const images = createImageController({
    ring: imageRing,
    balance: imageBalance,
    groups: imageGroups,
    readPreference: () => source() ?? {},
    writePreference: patch => imagePreference.set(patch),
    isWritable: () => imagePreference.writable === true && typeof imagePreference.set === 'function',
  })
  const imageClient = createPackyCodeImageClient({ resolveKey: () => imageRing.activeKey(), getHost: () => hosts().apiHost })
  const search = createSearchController({
    ring,
    hosts,
    onKeyFailure: keys.onKeyFailure,
    covers: keys.covers,
    readPreference: () => source() ?? {},
    writePreference: patch => searchPreference.set(patch),
    isWritable: () => searchPreference.writable === true && typeof searchPreference.set === 'function',
    resolveModelProvider: () => {
      try {
        return currentSession()?.requestContext?.()?.provider
      } catch {
        return undefined
      }
    },
    resolveSessionId: () => {
      const id = currentSession()?.id
      return typeof id === 'string' && id !== '' ? id : fallbackSessionId
    },
    webEntry: () => loaderEntry('web'),
    composition: createProfileSearchComposition({
      ctx,
      webEntry: () => loaderEntry('web'),
      dshHome,
      ownPackageJsonUrl: new URL('../package.json', import.meta.url),
    }),
    logger: ctx.logger,
  })

  /**
   * DSH's official 自动审查 reviews each tool call with one model request; the
   * `llm/stream` listener answers it with the reviewer picked here, using this
   * plugin's keys. The official plugin keeps the menu entry and the outcomes.
   */
  const autoReview = createAutoReviewController({
    observe: geminiReview.observe,
    jev: createJevReviewer({ ring, hosts, covers: keys.covers, onKeyFailure: keys.onKeyFailure }),
    stream: options => ctx.llm.stream(options),
    readPreference: () => source() ?? {},
    writePreference: patch => autoReviewPreference.set(patch),
    isWritable: () => autoReviewPreference.writable === true && typeof autoReviewPreference.set === 'function',
    loaderEntry,
    presetNames: () => ctx.get?.('permissionPresets')?.names ?? [],
    logger: ctx.logger,
  })
  ctx.on?.('llm/stream', autoReview.listener)

  ctx.inject(['settings'], settingsCtx => connectSettings(settingsCtx, {
    ctx, profileFiber,
    Config,
    namespace: SETTINGS_NAMESPACE,
    source: () => source(),
    setSource: next => { source = next },
    onChange: () => {
      balance.invalidate()
      imageBalance.invalidate()
      groups.invalidate()
      imageGroups.invalidate()
      modelSelection.reconcile()
      routeSettings.reconcile()
      gptSettings.reconcile()
      void images.reconcile().catch(() => undefined)
      void search.reconcile()
    },
    hostPreference,
    searchPreference,
    modelPreference,
    routePreference,
    composerPreference,
    gptPreference,
    imagePreference,
    autoReviewPreference,
  }))
  // A volatile field changed (the PackyCode panel, or a hand edit of the
  // profile patch): follow it without restarting the route.
  ctx.on?.('loader/volatile-update', () => {
    modelSelection.reconcile()
    routeSettings.reconcile()
    gptSettings.reconcile()
    void images.reconcile().catch(() => undefined)
    void search.reconcile()
  })

  /**
   * Both search providers register with the web service whenever one exists.
   * Registration alone changes nothing; the preference decides whether the
   * profile patch points DSH at them.
   */
  ctx.inject(['web'], webCtx => {
    if (typeof webCtx.web?.registerSearchProvider !== 'function') return
    const scope = typeof webCtx.effect === 'function' ? webCtx : ctx
    search.register(webCtx.web, (callback, label) => scope.effect(callback, label))
  })

  // ── browser surface and native image tool  ───────────────────────────────

  void keys.remember().catch(() => undefined)

  /** One session's events from DSH's session query service, without projections. */
  const readSessionEvents = async (sessionId, signal) => {
    const query = ctx.get?.('sessionQuery')
    if (typeof query?.observeSession === 'function') {
      const observation = await query.observeSession(sessionId, { signal, projectionMode: 'none' })
      try { return [...observation.events] } finally { observation[Symbol.dispose]() }
    }
    if (typeof query?.readSession === 'function') return (await query.readSession(sessionId)).events
    return []
  }

  const handler = createPackyCodeRpc({
    ring,
    balance,
    groups,
    hosts,
    preference: hostPreference,
    geminiTerminalReview(sessionId, model) {
      const agent = ctx.get?.('agents')?.get?.(sessionId)
      if (!agent || agent.session.id !== sessionId) return false
      const next = nextModelOf(agent)
      return next.provider === PROVIDER && next.model === model && terminalReview.offer(agent, serviceFor)
    },
    conversationActivity(sessionId, model) {
      const turn = runningTurns.get(sessionId)
      if (!turn?.keyId || turn.model !== model) return {}
      const { keyId, transport, groupsKnown } = turn
      const compaction = transport === 'cli' ? cliTransport.compactionOf(sessionUuid(sessionId)) : undefined
      return {
        selection: { keyId, ...(transport ? { transport } : {}), ...(groupsKnown === undefined ? {} : { groupsKnown }) },
        ...(compaction === undefined ? {} : { compaction }),
      }
    },
    pluginManager: createPackyCodePluginManager(),
    codex: {
      status: async options => ({
        ...await codexCli.status(options), processes: codex.stats(), writable: gptPreference.writable === true,
      }),
      latest: codexCli.latest,
      install: codexCli.install,
      update: codexCli.update,
      setPath: path => {
        if (!gptPreference.writable) throw new Error('PackyCode settings are not writable in this profile')
        return codexCli.setPath(path, patch => gptPreference.set(patch))
      },
    },
    claude: Object.freeze({
      async status({ force = false } = {}) {
        return { ...(await claudeCli.status({ force })), processes: cliTransport.stats() }
      },
      install: () => claudeCli.install(),
      update: () => claudeCli.update(),
      transportFor: names => claudeTransportFor({ groups: names }),
    }),
    search,
    autoReview,
    modelSelection,
    routeSettings,
    composerSettings,
    gptSettings,
    images,
    imageOriginals: createImageOriginalReader({
      imageDirectory: join(dshHome, 'packycode-api', 'images'),
      getSessionEvents: readSessionEvents,
    }),
    diagnostics: createDiagnostics({
      sessionQuery: () => ctx.get?.('sessionQuery'),
      readEvents: readSessionEvents,
      ring,
      groups,
      secrets: async () => (await Promise.all([ring.secrets(), imageRing.secrets()])).flat().map(entry => entry.key),
      ownPackageJsonUrl: new URL('../package.json', import.meta.url),
      codexEvents: codex.events,
      codexUsage: codex.usage,
      network,
    }),
  })
  registerHostChannel(ctx, CHANNEL, handler)

  ctx.inject(['tools', 'attachments'], imageCtx => {
    const store = imageCtx.attachments
    if (typeof store?.saveImage !== 'function' || typeof store?.readImage !== 'function') return
    const scope = typeof imageCtx.effect === 'function' ? imageCtx : ctx
    scope.effect(() => images.mount(() => imageCtx.tools.register(createPackyCodeImageTool({
      client: imageClient,
      attachments: store,
      getPreference: images.preference,
      onGenerated: () => imageBalance.invalidate(),
      getSessionMessages: id => ctx.get?.('sessions')?.get?.(id)?.deriveMessages?.() ?? [],
      imageDirectory: join(dshHome, 'packycode-api', 'images'),
    }))), 'packycode-api: image tool availability')
  })
}

export { CLAUDE_MIN_VERSION, CLAUDE_MISSING_MESSAGE, CLAUDE_NPM_PACKAGE, claudeBinaryCandidates, DEFAULT_CLAUDE_CONFIG_DIR, isClaudeCliOutdated, locateClaudeBinary, resolveSpawnCommand } from './claude-binary.js'
export { answersFor, approvalReason, createClaudeAgentBridge, presentClaudeCall, presentClaudeResult, questionsFor, refusalMessage } from './claude-agent-tools.js'
export { baseUrlOf, CLI_SESSION_IDLE_MS, compactionSummary, createClaudeCliTransport, describeRequest, dshSystemText, MAX_LIVE_CLI_SESSIONS, messageFingerprint, planAnswer, planContinuation, questionPrompt, splitAtLastAnswer, textResponse, titlePrompt } from './claude-cli-transport.js'
export { buildCliArgs, buildCliEnvironment, CLI_PROJECT_DIR_NAME, cliErrorMessage, MIRROR_TOOL, PLAN_TOOL, responseFingerprint, startClaudeCliSession, toolResultText } from './claude-cli-session.js'
export { CLAUDE_INSTALL_COMMAND, CLAUDE_NPM_LATEST_URL, CLAUDE_NPM_UPDATE_COMMAND, CLAUDE_SELF_UPDATE_COMMAND, createClaudeCliManager, createClaudeLatestReader, explainNpmFailure, isNpmClaudeInstall, locateNpm, parseClaudeVersion } from './claude-install.js'
export { claudePermissionMode, CLAUDE_PERMISSION_MODES } from './claude-permission-mode.js'
export { buildTranscript, toCliHistory } from './claude-transcript.js'
export { sessionUuid } from './claude-api.js'
export { createClaudeToolNames } from './claude-tools.js'
export { claudeTransportFor, CLI_ONLY_GROUPS, HTTP_CLAUDE_GROUPS } from './claude-transport.js'
export {
  answerChunks,
  AUTO_REVIEW_FLASH,
  AUTO_REVIEW_JEV,
  AUTO_REVIEW_MODEL_NAMES,
  AUTO_REVIEW_MODELS,
  AUTO_REVIEW_SESSION,
  AUTO_REVIEW_TIMEOUT_MS,
  createJevReviewer,
  decideFromJev,
  DEFAULT_AUTO_REVIEW_MODEL,
  failureChunk,
  isOfficialReviewRequest,
  JEV_ALLOW_THRESHOLD,
  JEV_HIGH_RISK_LIMIT,
  JEV_LIMITS,
  JEV_QUESTIONS,
  jevState,
  officialAnswer,
  readReviewSections,
  RETIRED_AUTO_REVIEW_MODELS,
} from './auto-review.js'
export { AUTO_PRESET, createAutoReviewController, DSH_AUTO_REVIEW_ROW, readAutoReviewChoice } from './auto-review-controller.js'
export { createBalanceReader, parseTokenUsage } from './balance.js'
export { normalizeHost, statusHostOrder } from './hosts.js'
export { PACKYCODE_CLASSIFIER_MODELS, PACKYCODE_COVERED_MODEL_IDS, PACKYCODE_MODELS, PACKYCODE_MODEL_IDS } from './catalog.js'
export {
  CHANNEL,
  DEFAULT_API_HOST,
  DEFAULT_STATUS_HOST,
  DISPLAY_NAME,
  LEGACY_STATUS_HOSTS,
  PLUGIN_ID,
  PROVIDER,
  SETTINGS_NAMESPACE,
} from './constants.js'
export {
  classifyAnthropicPolicy,
  explainAnthropicPolicyFailure,
  CONTENT_POLICY_CODE,
  classifyClientPolicy,
  classifyCliOutdated,
  classifyCliUnavailable,
  classifyGatewayFailure,
  classifyUpstreamServerError,
  classifyUpstreamStreamInterruption,
  classifyTestMessagePolicy,
  explainTestMessagePolicyFailure,
  TEST_MESSAGE_POLICY_CODE,
  explainClientPolicyFailure,
  explainCliClientPolicyFailure,
  explainCliOutdated,
  explainCliUnavailable,
  normalizeFailureMessage,
} from './failures.js'
export { createDiagnostics, DIAGNOSTICS_FORMAT, DIAGNOSTICS_LIMITS, summarizeSessionEvents } from './diagnostics.js'
export { catalogCoverage, createGroupReader, parsePricing, parseSelectedGroups, pickKeyForModel } from './groups.js'
export { createKeyChooser, orderKeysFor } from './key-chooser.js'
export { createModelSelectionController, readHiddenModels } from './model-selection.js'
export { DEFAULT_IMAGE_MODEL, IMAGE_MODELS, IMAGE_MODEL_IDS, IMAGE_QUALITIES, RETIRED_IMAGE_MODELS, validateImageOptions } from './image-models.js'
export { createImageController, readImagePreference } from './image-settings.js'
export { createPackyCodeImageClient, createPackyCodeImageTool, decodeImagePng, IMAGE_TOOL_NAME, IMAGE_TIMEOUT_MS, MAX_IMAGE_BYTES, pngDimensions } from './images.js'
export { assertApiKey, PackyCodeKeyRing } from './key-ring.js'
export { createPackyCodeProvider, guardKeyRotation } from './provider.js'
export { createAntigravityTransport } from './antigravity-transport.js'
export { createCodexTransport } from './codex-transport.js'
export { createCodexBridge, codexAccess, CODEX_TOOL } from './codex-agent.js'
export { isAntigravityModel } from './antigravity-models.js'
export { createPackyCodeProfile, createRouteAdapter, withoutReviewTemperature } from './route.js'
export {
  createRouteSettingsController,
  DEFAULT_MAX_RETRIES,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  MAX_MAX_RETRIES,
  MAX_STREAM_IDLE_TIMEOUT_MS,
  MIN_MAX_RETRIES,
  MIN_STREAM_IDLE_TIMEOUT_MS,
  readRouteSettings,
  ROUTE_SETTINGS_DEFAULTS,
  ROUTE_SETTINGS_LIMITS,
} from './route-settings.js'
export {
  createComposerSettingsController,
  DEFAULT_SHOW_COMPOSER_BALANCE,
  readComposerSettings,
} from './composer-settings.js'
export { createGptSettingsController, DEFAULT_GPT_CONTEXT_WINDOW, GPT_CONTEXT_WINDOWS, readGptSettings } from './gpt-settings.js'
export {
  DEFAULT_GPT_FAST_MODE,
  GPT_FAST_SERVICE_TIER,
  isGptResponsesModel,
  readGptFastMode,
  withGptFastMode,
  withGptFastModeOptions,
} from './gpt-fast-mode.js'
export { createPackyCodeRpc } from './rpc.js'
export {
  buildSearchRequest,
  createPackyCodeAutoSearchProvider,
  createPackyCodeSearchProvider,
  DEFAULT_SEARCH_BACKEND,
  PACKYCODE_AUTO_SEARCH_PROVIDER_ID,
  PACKYCODE_SEARCH_PROVIDER_ID,
  parseMessagesSearchResponse,
  parseResponsesSearchResponse,
  SEARCH_BACKEND_MODELS,
  SEARCH_BACKENDS,
  SEARCH_MODES,
} from './search.js'
export { createProfileSearchComposition, createSearchComposition } from './search-composition.js'
export { createSearchController, readSearchChoice } from './search-controller.js'
