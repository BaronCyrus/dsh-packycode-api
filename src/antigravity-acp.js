/** One isolated instance of Google's official ACP v1 stdio server. */
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { devNull, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import manifest from '../package.json' with { type: 'json' }

import { ANTIGRAVITY_MODELS, GEMINI_TITLE } from './antigravity-models.js'
import { DEFAULT_API_HOST } from './constants.js'
import { isolatedAntigravityEnvironment } from './antigravity-binary.js'
import { redactSecrets } from './secret-redactor.js'

const allActions = ['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)']
const externalActions = ['read_url(*)', 'execute_url(*)', 'mcp(*)', 'unsandboxed(*)']
const cancelled = () => ({ outcome: { outcome: 'cancelled' } })

const pupReason = 'Request is blocked due to the account restrictions for Prohibited Use Policy (PUP) violations.'
const pupWarning = '⚠ agent executor error: generating and executing: A response attempt was blocked by content safety filters: ' + pupReason
const exhaustedAttempts = /^[^\r\n]*\r?\nOutput retries exhausted after \d+ attempts?$/u

function pupFailure(purpose, usage) {
  const message = purpose === 'compaction' ? 'Gemini 因使用政策限制拒绝了本次压缩，未生成摘要。' : 'Gemini 因使用政策限制拒绝了本次请求。'
  const error = new Error(message + ' / Gemini blocked this request under its Prohibited Use Policy (PUP). [反馈 / Send feedback](https://aistudio.google.com/docs/troubleshooting).')
  error.usage = usage
  return error
}

/** agy can emit its own terminal PUP diagnostic as assistant text and then return end_turn. */
function promptUpdates(forward, purpose) {
  let pending = ''
  const flush = () => {
    if (pending) forward?.({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: pending } })
    pending = ''
  }
  return {
    update(event) {
      if (event?.sessionUpdate === 'agent_message_chunk' && event.content?.type === 'text' && typeof event.content.text === 'string') {
        const candidate = pending + event.content.text
        const start = candidate.trimStart()
        // Hold only a possible native warning. Ordinary replies keep streaming.
        if (candidate.length <= 2048 && (pupWarning.startsWith(start) || start.startsWith(pupWarning))) {
          pending = candidate
          return
        }
        flush()
      } else if (['agent_thought_chunk', 'tool_call', 'tool_call_update'].includes(event?.sessionUpdate)) flush()
      forward?.(event)
    },
    finish(result) {
      const text = pending.trim()
      if (result?.stopReason === 'end_turn' && text.startsWith(pupWarning) && exhaustedAttempts.test(text.slice(pupWarning.length))) {
        throw pupFailure(purpose, result.usage)
      }
      flush()
      return result
    },
  }
}

/** Only a DSH decision on this request can select a single-use permission. */
async function permission(params, turn, redacted) {
  if (!turn?.approve || !Array.isArray(params.options) || !params.toolCall) return cancelled()
  const allow = params.options.find(option => option.kind === 'allow_once')
  if (!allow || typeof allow.optionId !== 'string') return cancelled()
  const allowed = await turn.approve(params.toolCall, turn.signal, redacted)
  if (turn.signal.aborted) return cancelled()
  turn.permissionDecision?.(allowed === true, params.toolCall)
  const choice = allowed === true ? allow : params.options.find(option => option.kind === 'reject_once')
  return typeof choice?.optionId === 'string'
    ? { outcome: { outcome: 'selected', optionId: choice.optionId } } : cancelled()
}

/** Starts in a private home. The gateway file is removed before the first prompt. */
export async function openAntigravitySession({ binary, apiKey, model, effort, purpose, maxOutputTokens, cwd, toolsEnabled, sandboxedTools, skipPermissions, signal }) {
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
    const args = ['acp', '--sandbox', '--disable-telemetry', '--include-default-customizations=false', '--log-file', devNull]
    if (proceedInSandbox && skipPermissions === true) args.push('--dangerously-skip-permissions')
    child = spawn(binary, args, {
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
        if (message.error) {
          const detail = redactSecrets(message.error.message ?? 'Antigravity ACP error', [apiKey])
          entry.reject(detail.includes(pupReason) ? pupFailure(purpose) : new Error(detail))
        } else entry.resolve(message.result)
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
          void Promise.resolve().then(() => {
            const serialized = JSON.stringify(params)
            const safe = redactSecrets(serialized, [apiKey])
              .replace(/\bsk-[a-z0-9_-]{8,}/giu, '[redacted]')
              .replace(/\bBearer\s+[a-z0-9._~+/=-]{8,}/giu, 'Bearer [redacted]')
            return permission(JSON.parse(safe), turn, safe !== serialized)
          })
            .catch(cancelled).then(result => send({ id: message.id, result: turn === active ? result : cancelled() }))
        }
      } else if (sameSession && message.method === 'session/update') active?.update(params.update)
    })
    const hello = await call('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: manifest.name, version: manifest.version } })
    if (hello?.protocolVersion !== 1) throw new Error('Antigravity CLI requires ACP v1.')
    const session = await call('session/new', { cwd: workspace, mcpServers: [] })
    const available = session?.models?.availableModels
    // agy 1.5.32 also advertises its built-in gemini-pro-orchestrator model, so
    // the session only has to contain every isolated model, not exactly those.
    if (!session?.sessionId || session.models?.currentModelId !== selected || !Array.isArray(available)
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
        const output = promptUpdates(turn.update, purpose)
        active = { ...turn, update: output.update }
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
          return output.finish(await call('session/prompt', { sessionId, prompt: blocks }))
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
