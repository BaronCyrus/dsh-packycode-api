/** A private instance of the official Codex CLI, speaking its stdio app-server protocol. */
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import manifest from '../package.json' with { type: 'json' }

import { DEFAULT_API_HOST } from './constants.js'
import { classifyGatewayFailure, explainTestMessagePolicyFailure, INVALID_KEY_FAILURE, QUOTA_FAILURE } from './failures.js'
import { allowNativeRetry, codexFailureFacts, codexFailureReason, codexProgress, transientCodexFailure } from './codex-recovery.js'
import { pathKey } from './locate.js'
import { redactSecrets } from './secret-redactor.js'
import { CODEX_TOKEN_VARIABLE as TOKEN, codexEnvironment, codexExecutable } from './codex-binary.js'
import { codexCatalogPath, writeCodexCatalog } from './codex-catalog.js'
import { isCodexAction } from './codex-tool-presentation.js'
export { codexFailureFacts } from './codex-recovery.js'
export { codexEnvironment, locateCodex } from './codex-binary.js'
const BOX = { 'read-only': 'readOnly', 'workspace-write': 'workspaceWrite', 'danger-full-access': 'dangerFullAccess' }
const NO_ACTIVE_TURN = Symbol('no active turn')
export const MAX_CODEX_STREAM_RETRIES = 5
const MISSING = '找不到官方 Codex CLI。请在设置 → PackyCode → Codex CLI 安装或更新 @openai/codex。 / Install or update @openai/codex in PackyCode settings.'

/** The key lives only in the provider process. In particular it is absent from shell tools and config.toml. */
export function codexConfiguration({
  model, contextWindow, tools, streamRetries = tools ? MAX_CODEX_STREAM_RETRIES : 0, platform = process.platform,
}, cwd, env) {
  if (!Number.isInteger(streamRetries) || streamRetries < 0 || streamRetries > MAX_CODEX_STREAM_RETRIES) throw new Error('Invalid Codex retry limit.')
  const literal = JSON.stringify
  const catalog = codexCatalogPath({ model, contextWindow }, env.CODEX_HOME)
  const windows = platform === 'win32'
  const shell = { HOME: env.HOME, PATH: env[pathKey(env, platform)] ?? '' }
  if (windows) Object.assign(shell, { USERPROFILE: env.HOME, SystemRoot: env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows' })
  return [
    'model_provider = "packycode"', 'model = ' + literal(model),
    'model_context_window = ' + contextWindow,
    ...(catalog ? ['model_catalog_json = ' + literal(catalog)] : []),
    'cli_auth_credentials_store = "ephemeral"', 'check_for_update_on_startup = false',
    'web_search = "disabled"', 'disable_response_storage = true',
    '[model_providers.packycode]', 'name = "PackyCode"', 'wire_api = "responses"',
    // PackyCode publishes its own model catalog. The isolated custom provider
    // gets the selected key via env_key, without writing a second auth.json.
    'base_url = ' + literal(DEFAULT_API_HOST + '/v1'), 'model_catalog_url = ' + literal(DEFAULT_API_HOST + '/v1/models'),
    'requires_openai_auth = true', 'env_key = ' + literal(TOKEN),
    // Normal chat inherits both retry policies from the installed CLI. With
    // a smaller user budget, keep only one layer so retries cannot multiply.
    ...(streamRetries < MAX_CODEX_STREAM_RETRIES
      ? ['request_max_retries = 0', 'stream_max_retries = ' + streamRetries] : []),
    '[projects.' + literal(cwd) + ']', 'trust_level = "untrusted"',
    '[sandbox_workspace_write]', 'network_access = false', 'exclude_tmpdir_env_var = true', 'exclude_slash_tmp = true',
    // Windows CLI 0.179 can downgrade workspace-write to readOnly without a
    // sandbox implementation. The DSH permission mode still comes from thread/start.
    ...(windows ? ['[windows]', 'sandbox = "unelevated"'] : []),
    '[history]', 'persistence = "none"', '[analytics]', 'enabled = false',
    '[features]', 'apps = false', 'plugins = false', 'hooks = false', 'multi_agent = false',
    ...(tools ? ['default_mode_request_user_input = true'] : []),
    'shell_snapshot = false', 'browser_use = false', 'computer_use = false', 'image_generation = false',
    ...(!tools ? ['shell_tool = false', 'unified_exec = false', 'view_image = false'] : []),
    '[shell_environment_policy]', 'inherit = "none"', 'exclude = ["' + TOKEN + '"]',
    '[shell_environment_policy.set]', ...Object.entries(shell).map(([name, value]) => name + ' = ' + literal(value)),
  ].join('\n') + '\n'
}

function cliError(error, key, observe, previous, stopping = false) {
  const facts = codexFailureFacts(error, key, previous)
  const failure = describeFailure(error, key, previous, stopping, facts)
  // Bind the bounded diagnostic to this failure, not the last event in a
  // session. A tool receipt can still be queued when this error arrives.
  failure.codexIncident = observe?.({ ...facts }, codexFailureReason(error, key, previous, facts))
  return failure
}

function describeFailure(error, key, previous, stopping, facts) {
  const detail = redactSecrets(error?.message ?? 'Codex CLI failed.', [key])
  if (stopping) {
    // A retry notice carries the actual failure in additionalDetails. Never
    // copy those details into DSH or treat a generic 403 as a bad credential.
    if (facts.testMessage) return new Error(explainTestMessagePolicyFailure())
    if (!facts.policy && !facts.planAccess) {
      const kind = classifyGatewayFailure(redactSecrets(error?.additionalDetails ?? '', [key])) ?? classifyGatewayFailure(detail)
      if (kind === QUOTA_FAILURE) return new Error('Codex CLI: insufficient quota')
      if (kind === INVALID_KEY_FAILURE || facts.status === 401) return new Error('Codex CLI: invalid_authentication')
    }
  }
  if (facts.policy || (facts.status === 403 && !facts.testMessage && !classifyGatewayFailure(detail))) {
    const reference = facts.requestId ? ' Request ID ' + facts.requestId + '。' : ''
    // A bare HTTP status in the error text would cause older DSH versions to invalidate the key.
    const reason = facts.policy ? 'PackyCode 的客户端策略拒绝了官方 Codex CLI 的 app-server 请求。'
      : facts.planAccess ? 'Codex 上游报告当前套餐不包含此用量。' : '网关拒绝了 Codex CLI 请求，未提供明确的客户端策略原因。'
    const advice = facts.policy ? 'A listed model can still be denied. Check the group in PackyCode diagnostics and ask support about app-server access.'
      : facts.planAccess ? 'The upstream plan does not cover this usage.' : 'The gateway denied the Codex request.'
    const next = facts.policy ? '模型可选不代表网关允许接入。请在「设置 → PackyCode → 诊断信息」核对分组，向客服确认 app-server 权限。'
      : '请在 PackyCode 的「诊断信息」中查看详情。'
    return Object.assign(new Error(reason + reference + next + ' / ' + advice), {
      codexRefusal: true, codexClientPolicy: facts.policy && !facts.planAccess && !facts.testMessage,
    })
  }
  if (stopping || transientCodexFailure(error, previous, key)) {
    // Do not expose a retryable HTTP/SSE error to DSH after the native budget is exhausted.
    return new Error('Codex CLI 连接中断，已停止自动重试。请检查工作区后发送新消息。 / Codex connection interrupted. Check the workspace before continuing.')
  }
  return new Error('Codex CLI: ' + detail.slice(0, 600))
}

const userInput = block => block.type === 'image'
  ? { type: 'image', url: 'data:' + block.mimeType + ';base64,' + block.data }
  : { type: 'text', text: block.text }

/** A thread has one owner. Its approval and input handlers live only for the current turn. */
export async function openCodexSession(spec, launch = spawn) {
  const { apiKey, model, tools, sandbox, signal, effort, serviceTier } = spec
  const binary = codexExecutable(spec.binary)
  if (!binary || !isAbsolute(binary)) throw new Error(MISSING)
  if (!apiKey || !Object.hasOwn(BOX, sandbox) || !Number.isSafeInteger(spec.contextWindow)) throw new Error('Invalid Codex session settings.')
  signal.throwIfAborted()
  const home = await mkdtemp(join(tmpdir(), 'dsh-packy-codex-'))
  let child, threadId, active, cleanup, timer, serial = 0
  let exited = Promise.resolve()
  const pending = new Map()
  function close(reason = new Error('Codex CLI session ended.')) {
    if (cleanup) return cleanup
    clearTimeout(timer)
    // When stdout ends between an explicit error and turn/completed, the
    // notification is the last evidence. Never continue an exited process.
    if (active?.failure && !active.finished && !active.signal.aborted) {
      reason = cliError(active.failure, apiKey, spec.observeFailure)
    }
    for (const request of pending.values()) {
      clearTimeout(request.timer)
      request.reject(reason)
    }
    pending.clear()
    active?.reject(reason)
    if (child && child.exitCode === null && child.signalCode === null) {
      child.stdin.end()
      if (process.platform !== 'win32' && child.pid) {
        try { process.kill(-child.pid, 'SIGKILL') } catch { /* already exited */ }
      } else child.kill()
    }
    cleanup = exited.then(() => rm(home, { recursive: true, force: true, maxRetries: 3 })).catch(() => {})
    return cleanup
  }
  function send(frame) {
    if (!cleanup && child.stdin.writable) child.stdin.write(JSON.stringify(frame) + '\n')
  }
  function request(method, params) {
    if (cleanup) return Promise.reject(new Error('Codex CLI has exited.'))
    const id = ++serial
    const wait = Promise.withResolvers()
    pending.set(id, { ...wait, method, steerId: method === 'turn/steer' ? params.clientUserMessageId : undefined })
    send({ method, params, id })
    return wait.promise
  }
  function abort() {
    if (active?.id) send({ method: 'turn/interrupt', params: { threadId, turnId: active.id }, id: ++serial })
    void close(new Error('Codex CLI turn cancelled.'))
  }
  function receive(line) {
    if (cleanup) return
    const { id, method, params, result, error } = JSON.parse(line)
    if (!method) {
      const wait = pending.get(id)
      if (!wait) return
      clearTimeout(wait.timer)
      pending.delete(id)
      if (error && wait.method === 'turn/steer' && /^no active turn\b/iu.test(error.message ?? '')) {
        // The server can close its input window before turn/completed reaches stdio.
        if (active?.progress.declined(wait.steerId)) wait.resolve(NO_ACTIVE_TURN)
        else wait.reject(new Error('Conflicting Codex steering reply.'))
      } else if (error) wait.reject(cliError(error, apiKey, spec.observeFailure))
      else {
        // stdout can contain the response and the first notifications in one read.
        if (wait.method === 'turn/start' && active) active.id = result?.turn?.id
        wait.resolve(result)
      }
      return
    }
    const turn = active
    const target = method === 'turn/completed' ? params?.turn?.id : params?.turnId
    const matches = turn && !turn.finished && params?.threadId === threadId && target && target === turn.id
    if (id !== undefined) {
      const decline = () => send({ id, error: { code: -32601, message: 'Unsupported or inactive Codex request.' } })
      if (!tools || !matches) return decline()
      const confirmImage = turn.progress.beginRequest(method, params)
      const data = JSON.stringify(params)
      const clean = redactSecrets(data, [apiKey])
      if (data !== clean) return decline()
      if (confirmImage) spec.observeRecovery?.()
      void Promise.resolve().then(() => turn.respond(method, params)).then(answer => {
        if (active !== turn || turn.signal.aborted || answer === undefined) return decline()
        confirmImage?.(answer)
        send({ id, result: answer })
      }).catch(decline)
      return
    }
    if (!matches) return
    turn.progress.observe(method, params)
    if (turn.progress.sawTool) turn.onToolActivity?.()
    if (method === 'item/started' && isCodexAction(params.item?.type)) {
      spec.observeRecovery?.()
    }
    if (method === 'turn/completed') {
      turn.finished = true
      // An explicit "no active turn" may arrive just after completion. Only a matching
      // message echo can settle a lost RPC reply without waiting for that rejection.
      for (const [requestId, wait] of pending) {
        if (!wait.steerId) continue
        if (!turn.progress.unconfirmed) {
          pending.delete(requestId)
          wait.resolve({ turnId: turn.id })
        } else {
          wait.timer = setTimeout(() => {
            pending.delete(requestId)
            wait.reject(new Error('Missing Codex steering response.'))
          }, 2000)
        }
      }
      const { status, error } = params.turn
      if (status === 'completed') turn.resolve()
      else if (status === 'failed' && turn.canRetry && turn.progress.canContinue
        && transientCodexFailure(error, turn.failure, apiKey)) {
        turn.resolve({ error, previous: turn.failure })
      } else {
        const failure = cliError(error ?? turn.failure ?? { message: 'Turn did not complete.' }, apiKey, spec.observeFailure, turn.failure)
        if (status === 'failed') failure.codexTurnFailed = true
        if (status === 'interrupted') failure.codexInterrupted = true
        turn.reject(failure)
      }
    } else if (method === 'error') {
      if (params.willRetry) {
        const facts = codexFailureFacts(params.error, apiKey)
        if (turn.plan || spec.streamRetries === 0 || turn.mayContinue?.('cli') === false
          || !allowNativeRetry(params.error, apiKey, facts, turn.progress)) {
          turn.finished = true
          void close(cliError(params.error, apiKey, spec.observeFailure, undefined, true))
          return
        }
        turn.canRetry = false
        spec.observeRetry?.(facts, 'cli')
        turn.onRetry?.()
      } else turn.failure = params.error
    } else turn.notify(method, params)
  }
  try {
    const cwd = tools ? await realpath(spec.cwd) : join(home, 'work')
    if (!tools) await mkdir(cwd)
    await writeCodexCatalog({ binary, model, contextWindow: spec.contextWindow, tools, signal }, home)
    const env = codexEnvironment(home, binary, apiKey)
    await writeFile(join(home, 'config.toml'), codexConfiguration(spec, cwd, env), { mode: 0o600 })
    signal.throwIfAborted()
    const args = ['app-server', '--listen', 'stdio://']
    const wrapper = process.platform !== 'win32' && binary.endsWith('.js')
    if (wrapper) env.ELECTRON_RUN_AS_NODE = '1'
    child = launch(wrapper ? process.execPath : binary, wrapper ? [binary, ...args] : args, {
      cwd: home, env, windowsHide: true, shell: false, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'ignore'],
    })
    exited = new Promise(resolve => child.once('close', resolve))
    child.on('error', () => close(new Error(MISSING)))
    child.stdin.on('error', () => close(new Error('Codex CLI input closed.')))
    child.on('close', () => close(new Error('Codex CLI exited unexpectedly. Check codex app-server --help.')))
    createInterface({ input: child.stdout }).on('line', line => {
      try { receive(line) } catch { void close(new Error('Invalid Codex app-server message.')) }
    })
    signal.addEventListener('abort', abort, { once: true })
    timer = setTimeout(() => close(new Error('Codex app-server startup did not complete.')), 30_000)
    await request('initialize', { clientInfo: { name: 'dsh_packycode_api', title: 'DSH PackyCode', version: manifest.version }, capabilities: { experimentalApi: true } })
    send({ method: 'initialized', params: {} })
    const response = await request('thread/start', {
      model, modelProvider: 'packycode', allowProviderModelFallback: false, cwd, ephemeral: true,
      sandbox, approvalPolicy: 'on-request', approvalsReviewer: 'user', serviceTier,
      config: { model_reasoning_effort: effort },
      ...(tools && spec.imageTool ? { dynamicTools: [spec.imageTool] } : {}),
    })
    threadId = response.thread?.id
    if (!threadId || response.thread.ephemeral !== true || response.model !== model || response.modelProvider !== 'packycode'
      || response.sandbox?.type !== BOX[sandbox] || response.approvalPolicy !== 'on-request'
      || (response.approvalsReviewer && response.approvalsReviewer !== 'user')
      || (response.reasoningEffort && response.reasoningEffort !== effort)) {
      throw new Error('Codex CLI did not apply the requested model, provider, effort or permissions.')
    }
    clearTimeout(timer)
    return {
      get ended() { return !!cleanup },
      get steeringConfirmed() { return active?.progress.unconfirmed === false },
      close,
      /** False only when the turn has already closed. Never replay an unconfirmed submission. */
      async steer(blocks, count = 1) {
        const turn = active
        if (!turn || turn.finished) return false
        await turn.started
        if (active !== turn || turn.finished) return false
        turn.signal.throwIfAborted()
        turn.admission = request('turn/steer', {
          threadId, expectedTurnId: turn.id, input: blocks.map(userInput), clientUserMessageId: turn.progress.submit(count),
        })
        const result = await turn.admission
        if (result === NO_ACTIVE_TURN) return false
        if (result?.turnId !== turn.id) throw new Error('Codex CLI did not confirm the steered turn.')
        turn.progress.report()
        return true
      },
      async prompt(blocks, turn) {
        turn.signal.throwIfAborted()
        if (active) throw new Error('A Codex turn is already running.')
        const progress = codexProgress(spec, turn.lateCount)
        turn.signal.addEventListener('abort', abort, { once: true })
        let outcome = 'failed'
        try {
          for (let attempt = 0; ; attempt++) {
            const wait = Promise.withResolvers()
            const canRetry = attempt === 0 && !turn.plan && !!turn.mayContinue
            active = { ...turn, ...wait, progress, canRetry }
            // Continue the CLI's recorded context once. Reposting the prompt can replay actions.
            active.started = request('turn/start', {
              threadId, ...(attempt ? { input: [] } : { input: blocks.map(userInput), clientUserMessageId: progress.clientUserMessageId }),
              effort: turn.effort, serviceTier: turn.serviceTier,
              ...(turn.plan ? { collaborationMode: { mode: 'plan', settings: { model, reasoning_effort: turn.effort, developer_instructions: null } } } : {}),
            }).then(value => {
              if (!value?.turn?.id) throw new Error('Missing Codex turn ID.')
            })
            const [, retry] = await Promise.all([active.started, wait.promise])
            if (active.admission) await active.admission
            if (!retry) break
            await delay(500, undefined, { signal: turn.signal })
            if (cleanup || !turn.mayContinue('continuation')) {
              throw cliError(retry.error ?? retry.previous, apiKey, spec.observeFailure, retry.previous)
            }
            spec.observeRetry?.(codexFailureFacts(retry.error, apiKey, retry.previous), 'continuation')
          }
          if (progress.unconfirmed) throw new Error('Codex did not record the additional input.')
          outcome = 'recovered'
        } catch (error) {
          if (error.codexInterrupted) outcome = 'cancelled'
          if (progress.unconfirmed) error.codexSteerUnknown = true
          throw error
        } finally {
          progress.report(true)
          spec.finishPrompt?.(turn.signal.aborted ? 'cancelled' : outcome)
          turn.signal.removeEventListener('abort', abort)
          active = undefined
        }
      },
    }
  } catch (error) {
    await close()
    throw error
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
