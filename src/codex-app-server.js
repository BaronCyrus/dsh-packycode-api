/** A private instance of the official Codex CLI, speaking its stdio app-server protocol. */
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import manifest from '../package.json' with { type: 'json' }

import { DEFAULT_API_HOST } from './constants.js'
import { classifyClientPolicy, classifyGatewayFailure, classifyTestMessagePolicy } from './failures.js'
import { pathKey } from './locate.js'
import { redactSecrets } from './secret-redactor.js'
import { CODEX_TOKEN_VARIABLE as TOKEN, codexEnvironment, codexExecutable } from './codex-binary.js'
import { codexCatalogPath, writeCodexCatalog } from './codex-catalog.js'
export { codexEnvironment, locateCodex } from './codex-binary.js'
const BOX = { 'read-only': 'readOnly', 'workspace-write': 'workspaceWrite', 'danger-full-access': 'dangerFullAccess' }
const NO_ACTIVE_TURN = Symbol('no active turn')
const MISSING = '找不到官方 Codex CLI。请在设置 → PackyCode → Codex CLI 安装或更新 @openai/codex。 / Install or update @openai/codex in PackyCode settings.'

/** The key lives only in the provider process. In particular it is absent from shell tools and config.toml. */
export function codexConfiguration({ model, contextWindow, tools }, cwd, env) {
  const literal = JSON.stringify
  const catalog = codexCatalogPath({ model, contextWindow }, env.CODEX_HOME)
  const shell = { HOME: env.HOME, PATH: env[pathKey(env)] ?? '' }
  if (process.platform === 'win32') Object.assign(shell, { USERPROFILE: env.HOME, SystemRoot: env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows' })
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
    'request_max_retries = 0', 'stream_max_retries = 0',
    '[projects.' + literal(cwd) + ']', 'trust_level = "untrusted"',
    '[sandbox_workspace_write]', 'network_access = false', 'exclude_tmpdir_env_var = true', 'exclude_slash_tmp = true',
    '[history]', 'persistence = "none"', '[analytics]', 'enabled = false',
    '[features]', 'apps = false', 'plugins = false', 'hooks = false', 'multi_agent = false',
    ...(tools ? ['default_mode_request_user_input = true'] : []),
    'shell_snapshot = false', 'browser_use = false', 'computer_use = false', 'image_generation = false',
    ...(!tools ? ['shell_tool = false', 'unified_exec = false', 'view_image = false'] : []),
    '[shell_environment_policy]', 'inherit = "none"', 'exclude = ["' + TOKEN + '"]',
    '[shell_environment_policy.set]', ...Object.entries(shell).map(([name, value]) => name + ' = ' + literal(value)),
  ].join('\n') + '\n'
}

/** Keep only bounded facts from the two app-server error envelopes. Some releases
 * put the status in turn/completed and the gateway explanation in the error event. */
export function codexFailureFacts(error, key, previous) {
  const detail = redactSecrets([error?.message, error?.additionalDetails, previous?.message, previous?.additionalDetails]
    .filter(value => typeof value === 'string').join('\n'), [key])
  const native = error?.codexErrorInfo ?? previous?.codexErrorInfo
  const status = native?.httpConnectionFailed?.httpStatusCode ?? native?.responseStreamDisconnected?.httpStatusCode
    ?? Number(/(?:^|\b(?:status|http)(?:\s+code)?[\s:=]+)([45]\d\d)\b/imu.exec(detail)?.[1])
  // Only the gateway's ULID is useful to support. Never forward arbitrary error text as an ID.
  const requestId = /\b[Rr]equest[ _-]*[Ii][Dd][\s:=]+([0-7][0-9A-HJKMNP-TV-Z]{25})\b/u.exec(detail)?.[1]
  return {
    policy: classifyClientPolicy(detail),
    ...(classifyTestMessagePolicy(detail) ? { testMessage: true } : {}),
    ...(/usage_not_included|usage not included in your plan/iu.test(detail) ? { planAccess: true } : {}),
    ...(Number.isInteger(status) && status >= 400 && status < 600 ? { status } : {}),
    ...(requestId && !key?.includes(requestId) ? { requestId } : {}),
  }
}

function cliError(error, key, observe, previous) {
  const detail = redactSecrets(error?.message ?? 'Codex CLI failed.', [key])
  const facts = codexFailureFacts(error, key, previous)
  observe?.({ ...facts })
  if (facts.policy || (facts.status === 403 && !facts.testMessage && !classifyGatewayFailure(detail))) {
    const reference = facts.requestId ? ' Request ID ' + facts.requestId + '。' : ''
    // A bare HTTP status in the error text would cause older DSH versions to invalidate the key.
    const reason = facts.policy ? 'PackyCode 的客户端策略拒绝了官方 Codex CLI 的 app-server 请求。'
      : facts.planAccess ? 'Codex 上游报告当前套餐不包含此用量。' : '网关拒绝了 Codex CLI 请求，未提供明确的客户端策略原因。'
    const advice = facts.planAccess ? 'The upstream plan does not cover this usage.' : facts.policy
      ? 'Ask PackyCode whether this model supports Codex app-server integrations.' : 'The gateway denied the Codex request.'
    const next = facts.policy ? '请向网关确认当前分组是否允许此模型通过 app-server 接入。' : '请在 PackyCode 的「诊断信息」中查看详情。'
    return Object.assign(new Error(reason + reference + next + ' / ' + advice), { codexRefusal: true })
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
    for (const request of pending.values()) request.reject(reason)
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
    pending.set(id, { ...wait, method })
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
      pending.delete(id)
      if (error && wait.method === 'turn/steer' && /^no active turn\b/iu.test(error.message ?? '')) {
        // The server can close its input window before turn/completed reaches stdio.
        wait.resolve(NO_ACTIVE_TURN)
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
    const matches = turn && params?.threadId === threadId && target && target === turn.id
    if (id !== undefined) {
      const decline = () => send({ id, error: { code: -32601, message: 'Unsupported or inactive Codex request.' } })
      if (!tools || !matches) return decline()
      const data = JSON.stringify(params)
      const clean = redactSecrets(data, [apiKey])
      if (data !== clean) return decline()
      void Promise.resolve().then(() => turn.respond(method, params)).then(answer => {
        if (active !== turn || turn.signal.aborted || answer === undefined) return decline()
        send({ id, result: answer })
      }).catch(decline)
      return
    }
    if (!matches) return
    if (method === 'turn/completed') {
      turn.finished = true
      if (params.turn.status === 'completed') turn.resolve()
      else {
        const error = cliError(params.turn.error ?? turn.failure ?? { message: 'Turn did not complete.' }, apiKey, spec.observeFailure, turn.failure)
        if (params.turn.status === 'failed') error.codexTurnFailed = true
        turn.reject(error)
      }
    } else if (method === 'error') {
      if (params.willRetry) spec.observeRetry?.(codexFailureFacts(params.error, apiKey))
      else turn.failure = params.error
    }
    else turn.notify(method, params)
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
      close,
      /** False only when the turn has already closed. Never replay an unconfirmed submission. */
      async steer(blocks) {
        const turn = active
        if (!turn || turn.finished) return false
        await turn.started
        if (active !== turn || turn.finished) return false
        turn.signal.throwIfAborted()
        const result = await request('turn/steer', {
          threadId, expectedTurnId: turn.id, input: blocks.map(userInput),
        })
        if (result === NO_ACTIVE_TURN) return false
        if (result?.turnId !== turn.id) throw new Error('Codex CLI did not confirm the steered turn.')
        return true
      },
      async prompt(blocks, turn) {
        turn.signal.throwIfAborted()
        if (active) throw new Error('A Codex turn is already running.')
        const wait = Promise.withResolvers()
        active = { ...turn, ...wait }
        turn.signal.addEventListener('abort', abort, { once: true })
        active.started = request('turn/start', {
          threadId, input: blocks.map(userInput), effort: turn.effort, serviceTier: turn.serviceTier,
          ...(turn.plan ? { collaborationMode: { mode: 'plan', settings: { model, reasoning_effort: turn.effort, developer_instructions: null } } } : {}),
        }).then(value => {
          if (!value?.turn?.id) throw new Error('Missing Codex turn ID.')
        })
        try { await Promise.all([active.started, wait.promise]) } finally {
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
