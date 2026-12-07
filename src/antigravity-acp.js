/** One isolated instance of Google's official ACP v1 stdio server. */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { devNull, homedir, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import manifest from '../package.json' with { type: 'json' }

import { ANTIGRAVITY_MODELS, GEMINI_TITLE } from './antigravity-models.js'
import { DEFAULT_API_HOST } from './constants.js'
import { pathFor, searchPath } from './locate.js'
import { redactSecrets } from './secret-redactor.js'

/** Google's default per-user binary location, also used by the settings installer. */
export function antigravityInstallPath({ platform = process.platform, home = homedir(), env = process.env } = {}) {
  const path = pathFor(platform)
  return platform === 'win32'
    ? path.join(env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'agy', 'bin', 'agy.exe')
    : path.join(home, '.local', 'bin', 'agy')
}

/** The native install locations also work when DSH starts outside a login shell. */
export function locateAntigravity({ platform = process.platform, home = homedir(), env = process.env, exists = existsSync } = {}) {
  const path = pathFor(platform)
  const name = platform === 'win32' ? 'agy.exe' : 'agy'
  const installed = antigravityInstallPath({ platform, home, env })
  if (exists(installed)) return installed
  const found = searchPath([name], { platform, env, exists })
  return found && path.isAbsolute(found) ? found : undefined
}

export function isolatedAntigravityEnvironment(directory) {
  const env = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (/^(path|systemroot|windir|comspec|pathext|lang|lc_all|https?_proxy|all_proxy|no_proxy)$/iu.test(name)) env[name] = value
  }
  return {
    ...env, HOME: directory, USERPROFILE: directory, AGY_CLI_DISABLE_AUTO_UPDATE: 'true', APPDATA: join(directory, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(directory, 'AppData', 'Local'), XDG_CONFIG_HOME: join(directory, '.config'),
    XDG_DATA_HOME: join(directory, '.local', 'share'), XDG_CACHE_HOME: join(directory, '.cache'),
    ...(process.platform === 'win32' ? {} : { SHELL: '/bin/sh' }),
  }
}

const allActions = ['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)']
const externalActions = ['read_url(*)', 'execute_url(*)', 'mcp(*)', 'unsandboxed(*)']
const cancelled = () => ({ outcome: { outcome: 'cancelled' } })

/** Only a DSH decision on this request can select a single-use permission. */
async function permission(params, turn) {
  if (!turn?.approve || !Array.isArray(params.options) || !params.toolCall) return cancelled()
  const allow = params.options.find(option => option.kind === 'allow_once')
  if (!allow || typeof allow.optionId !== 'string') return cancelled()
  const allowed = await turn.approve(params.toolCall, turn.signal)
  if (turn.signal.aborted) return cancelled()
  turn.permissionDecision?.(allowed === true)
  const choice = allowed === true ? allow : params.options.find(option => option.kind === 'reject_once')
  return typeof choice?.optionId === 'string'
    ? { outcome: { outcome: 'selected', optionId: choice.optionId } } : cancelled()
}

/** Starts in a private home. The gateway file is removed before the first prompt. */
export async function openAntigravitySession({ binary, apiKey, model, effort, purpose, maxOutputTokens, cwd, toolsEnabled, sandboxedTools, signal }) {
  if (!binary) throw new Error('未找到 Antigravity CLI。请在设置 → PackyCode → Antigravity CLI 安装后重试。 / Install Antigravity CLI under Settings → PackyCode.')
  if (!apiKey || !Object.hasOwn(ANTIGRAVITY_MODELS, model)) throw new Error('Antigravity requires a stored PackyCode key and a supported Gemini model.')
  const title = purpose === 'session-title'
  if (title && model !== GEMINI_TITLE.model) throw new Error('Unexpected Antigravity title model.')
  const efforts = title ? [GEMINI_TITLE.effort] : ANTIGRAVITY_MODELS[model].efforts
  if (!efforts.includes(effort)) throw new Error('Unsupported Antigravity thinking level.')
  // A title session offers only Hydrogen Low. agy translates the variant ID
  // to the base gateway model and its generationConfig.thinkingConfig.thinkingLevel.
  const variants = title || efforts.length > 1
  const modelIds = variants ? efforts.map(level => `${model}-${level}`) : [model]
  const selected = variants ? `${model}-${effort}` : model
  signal.throwIfAborted()
  const home = await mkdtemp(join(tmpdir(), 'dsh-packy-agy-'))
  const workspace = cwd && isAbsolute(cwd) && toolsEnabled ? cwd : join(home, 'workspace')
  const proceedInSandbox = sandboxedTools === true && toolsEnabled && !purpose && workspace === cwd
  const config = join(home, '.gemini', 'config')
  const cli = join(home, '.gemini', 'antigravity-cli')
  const gatewayFile = join(config, 'config.json')
  let child, sessionId, active, mode
  let nextId = 0, ended = false, cleanup, timeout
  let exited = Promise.resolve()
  const pending = new Map()
  const close = (reason = new Error('Antigravity CLI session closed.')) => {
    if (ended) return cleanup
    ended = true
    for (const { reject } of pending.values()) reject(reason)
    pending.clear()
    if (child && child.exitCode === null && child.signalCode === null) {
      child.stdin.end()
      if (process.platform !== 'win32' && child.pid) {
        try { process.kill(-child.pid, 'SIGKILL') } catch { /* already exited */ }
      } else child.kill()
    }
    cleanup = exited.then(() => rm(home, { recursive: true, force: true, maxRetries: 3 })).catch(() => {})
    return cleanup
  }
  const send = message => {
    if (!ended) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
  }
  const call = (method, params) => new Promise((resolve, reject) => {
    if (ended) { reject(new Error('Antigravity CLI has exited.')); return }
    const id = ++nextId
    pending.set(id, { resolve, reject })
    send({ id, method, params })
  })
  const onAbort = () => { void close(new Error('Antigravity request cancelled.')) }
  try {
    await mkdir(config, { recursive: true, mode: 0o700 })
    await mkdir(cli, { recursive: true, mode: 0o700 })
    if (workspace === join(home, 'workspace')) await mkdir(workspace, { mode: 0o700 })
    await writeFile(join(cli, 'settings.json'), JSON.stringify({
      toolPermission: proceedInSandbox ? 'proceed-in-sandbox' : 'strict',
      artifactReviewPolicy: 'asks-for-review', allowNonWorkspaceAccess: false,
      permissions: toolsEnabled ? { ask: proceedInSandbox ? externalActions : allActions } : { deny: allActions },
    }), { mode: 0o600 })
    await writeFile(gatewayFile, JSON.stringify({
      gateway: { enabled: true, url: DEFAULT_API_HOST, wireProtocol: 'genai', apiKey, customHeaders: { 'x-goog-api-key': apiKey } },
      models: { defaultModelId: selected, list: modelIds.map(modelId => ({ modelId, maxTokens: 1_048_576, maxOutputTokens, supportsImages: true })) },
    }), { mode: 0o600 })
    signal.throwIfAborted()
    child = spawn(binary, ['acp', '--sandbox', '--disable-telemetry', '--include-default-customizations=false', '--log-file', devNull], {
      env: isolatedAntigravityEnvironment(home), cwd: home, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, detached: process.platform !== 'win32',
    })
    exited = new Promise(resolve => child.once('close', resolve))
    signal.addEventListener('abort', onAbort, { once: true })
    timeout = setTimeout(() => close(new Error('Antigravity CLI did not finish the ACP handshake.')), 20_000)
    child.on('error', () => close(new Error('无法启动官方 Antigravity CLI，请确认 agy acp --help 可以运行。')))
    child.stdin.on('error', () => close(new Error('Antigravity CLI closed its ACP input.')))
    child.once('close', () => close(new Error('Antigravity CLI exited before completing the ACP request. Check agy acp --help.')))
    createInterface({ input: child.stdout }).on('line', line => {
      if (ended) return
      let message
      try { message = JSON.parse(line) } catch { void close(new Error('Invalid JSON from Antigravity ACP.')); return }
      if (message?.jsonrpc !== '2.0') { void close(new Error('Invalid Antigravity ACP response.')); return }
      if (!message.method) {
        const entry = pending.get(message.id)
        if (!entry) return
        pending.delete(message.id)
        if (message.error) entry.reject(new Error(redactSecrets(message.error.message ?? 'Antigravity ACP error', [apiKey])))
        else entry.resolve(message.result)
        return
      }
      const params = message.params
      const sameSession = typeof sessionId === 'string' && params?.sessionId === sessionId
      if (message.id !== undefined) {
        if (message.method !== 'session/request_permission') {
          send({ id: message.id, error: { code: -32601, message: 'Unsupported client method' } })
        } else {
          const turn = sameSession && toolsEnabled ? active : undefined
          // Sanitize the complete projection before it enters DSH's approval UI.
          void Promise.resolve().then(() => permission(JSON.parse(redactSecrets(JSON.stringify(params), [apiKey])), turn))
            .catch(cancelled).then(result => send({ id: message.id, result: turn === active ? result : cancelled() }))
        }
      } else if (sameSession && message.method === 'session/update') active?.update(params.update)
    })
    const hello = await call('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: manifest.name, version: manifest.version } })
    if (hello?.protocolVersion !== 1) throw new Error('Antigravity CLI requires ACP v1.')
    const session = await call('session/new', { cwd: workspace, mcpServers: [] })
    const available = session?.models?.availableModels
    if (!session?.sessionId || session.models?.currentModelId !== selected || !Array.isArray(available) || available.length !== modelIds.length
      || !modelIds.every(id => available.some(item => item.modelId === id))) {
      throw new Error('Antigravity CLI did not load the isolated PackyCode model configuration.')
    }
    const thinkingOption = session.configOptions?.find(option => option.id === 'thought_level' || option.id === 'thinking_level')
    if (thinkingOption && thinkingOption.currentValue !== effort) throw new Error('Antigravity CLI did not select the requested thinking level.')
    let currentEffort = effort
    sessionId = session.sessionId
    mode = session.modes?.currentModeId
    await unlink(gatewayFile)
    return {
      close, get ended() { return ended },
      async prompt(blocks, turn) {
        if (active) throw new Error('An Antigravity turn is already running in this session.')
        turn.signal.throwIfAborted()
        active = turn
        const cancel = () => {
          send({ method: 'session/cancel', params: { sessionId } })
          onAbort()
        }
        turn.signal.addEventListener('abort', cancel, { once: true })
        try {
          const nextMode = turn.plan ? 'plan' : proceedInSandbox ? 'accept-edits' : 'default'
          if (nextMode !== mode) {
            await call('session/set_mode', { sessionId, modeId: nextMode })
            mode = nextMode
          }
          if (turn.effort !== currentEffort) {
            if (!thinkingOption?.options?.some(item => item.value === turn.effort)) throw new Error('Antigravity CLI does not offer the requested thinking level.')
            const applied = await call('session/set_config_option', { sessionId, configId: thinkingOption.id, value: turn.effort })
            if (applied?.configOptions?.find(item => item.id === thinkingOption.id)?.currentValue !== turn.effort) {
              throw new Error('Antigravity CLI did not apply the requested thinking level.')
            }
            currentEffort = turn.effort
          }
          return await call('session/prompt', { sessionId, prompt: blocks })
        } finally {
          turn.signal.removeEventListener('abort', cancel)
          active = undefined
        }
      },
    }
  } catch (error) {
    await close()
    throw error
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', onAbort)
  }
}
