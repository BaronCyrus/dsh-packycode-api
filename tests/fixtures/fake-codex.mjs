#!/usr/bin/env node
/** Test-only Codex app-server peer. No network, no command execution. */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const send = frame => process.stdout.write(JSON.stringify(frame) + '\n')
const reply = (id, result) => send({ id, result })
const home = process.env.CODEX_HOME
if (process.argv[2] === '--version') { console.log('codex-cli 0.178.0'); process.exit(0) }
if (process.argv[2] === 'app-server' && process.argv[3] === '--help') { console.log('app-server --listen stdio://'); process.exit(0) }
if (process.argv.slice(2).join(' ') === 'debug models --bundled') {
  if (process.env.DSH_CODEX_PROVIDER_TOKEN || existsSync(join(home, 'config.toml'))) process.exit(3)
  send({ models: ['gpt-6.2-sol', 'gpt-6.3-astra'].map(slug => ({
    slug, context_window: 272000, max_context_window: 872000, effective_context_window_percent: 95,
    model_messages: { instructions_template: 'Official fixture instructions for ' + slug },
    tool_mode: 'code_mode_only', use_responses_lite: true,
  })) })
  process.exit(0)
}
const config = readFileSync(join(home, 'config.toml'), 'utf8')
const secret = process.env.DSH_CODEX_PROVIDER_TOKEN
const contextWindow = Number(/^model_context_window = (\d+)/mu.exec(config)?.[1])
const catalogFile = /^model_catalog_json = (.*)$/mu.exec(config)?.[1]
const catalog = catalogFile && JSON.parse(readFileSync(JSON.parse(catalogFile), 'utf8')).models[0]
if (contextWindow > 272000 && (!catalog || catalog.context_window !== contextWindow || catalog.max_context_window < contextWindow
  || catalog.tool_mode !== 'direct' || catalog.model_messages?.instructions_template !== 'Official fixture instructions for ' + catalog.slug
  || JSON.stringify(catalog).includes(secret))) throw Error('Invalid model catalog')
const isolated = home === process.env.HOME && secret && !config.includes(secret)
  && !existsSync(join(home, 'auth.json')) && !process.argv.includes(secret)
  && !process.env.OPENAI_API_KEY && !process.env.PACKY_CODE_API_KEY
  && config.includes('env_key = "DSH_CODEX_PROVIDER_TOKEN"') && config.includes('inherit = "none"')
  && config.includes('model_catalog_url = "https://cf.api.fan/v1/models"') && config.includes('requires_openai_auth = true')
  && config.includes('base_url = "https://cf.api.fan/v1"') && config.includes('trust_level = "untrusted"')
  && process.argv.slice(2).join(' ') === 'app-server --listen stdio://'
const threadId = 'thread_' + process.pid
let spec, turns = 0, turnId, text, notes = []
const messages = new Set()
const event = (method, data) => send({ method, params: { threadId, turnId, ...data } })
function echo(params, method = 'item/completed', extra = {}) {
  event(method, { item: { type: 'userMessage', id: 'message', clientId: params.clientUserMessageId }, ...extra })
}
function finish(answer, error, usage) {
  if (answer) {
    event('item/agentMessage/delta', { itemId: 'reply', delta: answer.slice(0, 5) })
    event('item/agentMessage/delta', { itemId: 'reply', delta: answer.slice(5) })
    event('item/completed', { item: { type: 'agentMessage', id: 'reply', text: answer } })
  }
  event('thread/tokenUsage/updated', { tokenUsage: usage ?? { total: { inputTokens: 10 * turns, cachedInputTokens: 3 * turns, outputTokens: 2 * turns, totalTokens: 12 * turns } } })
  event('turn/completed', { turn: { id: turnId, status: error ? 'failed' : 'completed', ...(error ? { error: { message: error } } : {}) } })
}
function command(status) {
  return { id: 'cmd', type: 'commandExecution', command: 'cat measurement.txt', status, exitCode: 0, aggregatedOutput: 'fixture result' }
}
function action(index) {
  for (const status of ['inProgress', 'completed']) {
    event(status === 'completed' ? 'item/completed' : 'item/started', {
      item: { ...command(status), id: 'cmd-' + index, command: 'echo ' + index },
    })
  }
}
function failed(status, type = 'responseStreamConnectionFailed') {
  const error = { message: 'Connection failed', codexErrorInfo: { [type]: { httpStatusCode: status } } }
  event('error', { willRetry: false, error })
  event('turn/completed', { turn: { id: turnId, status: 'failed', error: { message: 'Request failed', codexErrorInfo: 'other' } } })
}
for await (const line of createInterface({ input: process.stdin })) {
  const { method, id, params, result } = JSON.parse(line)
  if (!method) {
    if (id === 'wrong') continue
    finish(JSON.stringify(result))
  } else if (method === 'initialize') {
    if (!isolated || params.clientInfo.name !== 'dsh_packycode_api') throw Error('Not isolated')
    reply(id, {})
  } else if (method === 'thread/start') {
    spec = params
    // Windows CLI 0.179.0 falls back to readOnly without a configured sandbox.
    const downgrade = process.env.FAKE_CODEX_WINDOWS === '1' && spec.sandbox === 'workspace-write'
      && !config.includes('[windows]\nsandbox = "unelevated"\n')
    const mode = downgrade ? 'readOnly'
      : { 'read-only': 'readOnly', 'workspace-write': 'workspaceWrite', 'danger-full-access': 'dangerFullAccess' }[spec.sandbox]
    reply(id, { ...spec, sandbox: { type: mode }, reasoningEffort: spec.config.model_reasoning_effort, thread: { id: threadId, ephemeral: spec.ephemeral } })
  } else if (method === 'turn/steer') {
    if (params.threadId !== threadId || params.expectedTurnId !== turnId
      || !params.clientUserMessageId || Object.keys(params).sort().join(',') !== 'clientUserMessageId,expectedTurnId,input,threadId') throw Error('Invalid steering target')
    if (messages.has(params.clientUserMessageId)) throw Error('Reused client message ID')
    messages.add(params.clientUserMessageId)
    if (text === 'closing' || text === 'buffered') {
      send({ id, error: { code: -32600, message: 'no active turn to steer' } })
      if (text === 'closing') finish('original finished')
      continue
    }
    if (text === 'unconfirmed') {
      reply(id, { turnId: 'other' })
      continue
    }
    notes.push(params.input)
    if (text === 'cancelled-steer') {
      reply(id, { turnId })
      event('turn/completed', { turn: { id: turnId, status: 'interrupted' } })
      continue
    }
    if (text === 'echo-first') echo(params, 'item/started')
    if (text === 'lost-ack') {
      echo(params)
      finish('recorded before completion')
      continue
    }
    reply(id, { turnId })
    if (text === 'foreign-echo' || text === 'missing-echo' || text === 'missing-refused') {
      if (text === 'foreign-echo') {
        echo(params, 'item/completed', { threadId: 'elsewhere' })
        echo(params, 'item/started', { turnId: 'earlier' })
        echo({ clientUserMessageId: 'another-user' })
      }
      if (text === 'missing-refused') failed(403)
      else finish('original finished')
      continue
    }
    if (text === 'end-echo') {
      event('item/agentMessage/delta', { itemId: 'reply', delta: 'recorded at completion' })
      event('turn/completed', { turn: { id: turnId, status: 'completed',
        items: [{ type: 'userMessage', clientId: params.clientUserMessageId }] } })
      continue
    }
    echo(params)
    if (text === 'recover-steer') {
      failed(503)
      continue
    }
    if (text === 'sequence' && notes.length < 10) action(notes.length + 1)
    else {
      if (text === 'wait') event('item/completed', { item: command('completed') })
      finish(JSON.stringify({ notes, turns, text }))
    }
  } else if (method === 'turn/start') {
    if (params.threadId !== threadId) throw Error('Wrong thread')
    turnId = 'turn_' + ++turns
    if (!params.input.length) {
      if (params.clientUserMessageId || turns !== 2) throw Error('Unexpected continuation')
      reply(id, { turn: { id: turnId } })
      if (text === 'exhausted') failed(502)
      else if (text === 'then-forbidden') failed(403)
      else finish(JSON.stringify({ text, notes, turns, effort: params.effort, serviceTier: params.serviceTier }))
      continue
    }
    if (!params.clientUserMessageId || messages.has(params.clientUserMessageId)) throw Error('Missing or reused message ID')
    messages.add(params.clientUserMessageId)
    text = params.input.at(-1).text
    notes = []
    reply(id, { turn: { id: turnId } })
    if (text !== 'unrecorded') echo(params, 'item/started')
    event('item/agentMessage/delta', { threadId: 'unrelated', itemId: 'unrelated', delta: 'unrelated' })
    event('turn/completed', { turnId: 'old', turn: { id: 'old', status: 'failed' } })
    if (text.startsWith('stream-')) {
      const detail = {
        'stream-plan': 'usage_not_included',
        'stream-bare': 'Forbidden',
        'stream-group': 'Only accessible via the official client',
        'stream-redistribution': '禁止二次分发和 API 转接',
        'stream-abuse': '反滥用限制，请使用标准 Codex 客户端',
        'stream-quota': 'insufficient quota',
        'stream-auth': 'invalid api key',
      }[text] ?? '客户端存在异常，请使用标准 Codex 客户端。禁止二次分发和 API 转接'
      if (text === 'stream-after-tool') action(1)
      if (text === 'stream-partial') event('item/agentMessage/delta', { itemId: 'part', delta: 'partial' })
      const status = text === 'stream-auth' ? 401 : 403
      const retry = { message: 'Reconnecting... 1/5',
        additionalDetails: 'unexpected status ' + status + ' ' + detail + ' (request id: 01M4Q6FJ05BX8Z4SWZ01RXSNSS) ' + secret,
        codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: status } } }
      event('error', { willRetry: true, error: retry })
      if (text === 'stream-exhausted') failed(503)
      else finish('native success')
    } else if (text === 'exit-refusal') {
      event('error', { willRetry: false, error: {
        message: 'Forbidden ' + secret,
        additionalDetails: '请使用标准 Codex 客户端 (REQUEST ID: 01M4Q6FJ05BX8Z4SWZ01RXSNSS)',
        codexErrorInfo: { responseStreamConnectionFailed: { httpStatusCode: 403 } },
      } })
      process.stdout.write('', () => process.exit(0))
    } else if (text === 'structured-refusal') failed(403, 'responseTooManyFailedAttempts')
    else if (text === 'native-network-burst') {
      for (const status of [503, 502, 504]) {
        event('error', { willRetry: true, error: {
          message: 'Reconnecting', codexErrorInfo: { responseStreamConnectionFailed: { httpStatusCode: status } },
        } })
      }
      finish(JSON.stringify({ turns }))
    } else if (text === 'native-then-failed') {
      event('error', { willRetry: true, error: { message: 'HTTP 503 unavailable' } })
      failed(403)
    } else if (['transient', 'unrecorded', 'exhausted', 'then-forbidden'].includes(text)) failed(503)
    else if (text === 'partial') {
      event('item/agentMessage/delta', { itemId: 'reply', delta: 'partial' })
      failed(503)
    } else if (text === 'inflight') {
      event('item/started', { item: command('inProgress') })
      failed(502)
    } else if (text === 'after-read') {
      action(1)
      failed(504)
    } else if (text === 'post-tool-retry-notice') {
      action(1)
      event('error', { willRetry: true, error: {
        message: 'Reconnecting', additionalDetails: 'HTTP 503 ' + secret,
        codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 503 } },
      } })
      // An allowed stream retry could ask Codex to execute the command again.
      event('item/completed', { item: { ...command('completed'), id: 'repeat', command: 'echo 1' } })
      finish('wrongly retried')
    } else if (text === 'post-tool-unseen') {
      event('turn/completed', { turn: {
        id: turnId, status: 'failed', items: [command('completed')],
        error: { message: 'HTTP 503 ' + secret + ' private tool failure', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 503 } } },
      } })
    } else if (text.startsWith('post-tool-')) {
      action(1)
      const privateText = secret + ' Bearer unrelated-secret /private/project/report.md private-command-and-output'
      const error = {
        'post-tool-stream': { message: 'Upstream response stream was interrupted ' + privateText, codexErrorInfo: 'other' },
        'post-tool-timeout': { message: 'stream disconnected before completion: timed out ' + privateText,
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } } },
        'post-tool-retries': { message: 'Retry limit exceeded ' + privateText,
          data: { codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 503 } } } },
        'post-tool-auth': { message: 'invalid api key ' + privateText, codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } } },
        'post-tool-rate': { message: privateText, codexErrorInfo: 'rateLimitExceeded' },
        'post-tool-context': { message: 'context_length_exceeded ' + privateText, codexErrorInfo: 'contextWindowExceeded' },
        'post-tool-unknown': { message: privateText, codexErrorInfo: { [privateText]: { httpStatusCode: 503 } } },
        'post-tool-unfinished': { message: 'Unexpected HTTP status 502 ' + privateText, codexErrorInfo: 'other' },
      }[text]
      if (text === 'post-tool-unfinished') event('item/started', { item: command('inProgress') })
      if (text === 'post-tool-exit') { process.stdout.write('', () => process.exit(0)); continue }
      event('error', { willRetry: false, error: {
        ...error, additionalDetails: privateText + ' (request id: 01M4Q6FJ05BX8Z4SWZ01RXSNSS)',
      } })
      event('turn/completed', { turn: { id: turnId, status: 'failed', error: { message: 'Request failed', codexErrorInfo: 'other' } } })
    } else if (text === 'recovered-before-refusal') {
      event('error', { willRetry: true, error: { message: 'HTTP 503 temporary' } })
      action(1)
      event('item/completed', { item: { ...command('completed'), id: 'cmd-1' } })
      failed(403)
    } else if (text === 'retry-running') {
      event('error', { willRetry: true, error: { message: 'HTTP 503 temporary' } })
    } else if (text === 'cancelled-steer') {
      action(1)
    } else if (['missing-echo', 'foreign-echo', 'echo-first', 'end-echo', 'lost-ack', 'missing-refused', 'recover-steer'].includes(text)) action(1)
    else if (text === 'refusal') finish('', '403 请使用标准 Codex 客户端 (request id: 01M4Q6FJ05BX8Z4SWZ01RXSNSS) ' + secret)
    else if (text === 'split-refusal') {
      event('error', { willRetry: false, error: { message: 'Forbidden', additionalDetails: '请使用标准 Codex 客户端 (request id: 01M4Q6FJ05BX8Z4SWZ01RXSNSS) ' + secret } })
      finish('', 'unexpected status 403 Forbidden')
    }
    else if (text === 'plan-access') finish('', 'HTTP 403 usage_not_included ' + secret)
    else if (text === 'bare') finish('', 'HTTP 403 Forbidden ' + secret)
    else if (text.startsWith('Summarize the following conversation data')) finish('Previously inspected the project.')
    else if (['oversize-final', 'oversize-silent', 'oversize-steer', 'native-overflow'].includes(text)) {
      action(1)
      const last = { inputTokens: 1_100_000, cachedInputTokens: 1_000_000, outputTokens: 30, totalTokens: 1_100_030 }
      if (text === 'oversize-steer') {
        event('thread/tokenUsage/updated', { tokenUsage: { total: last, last } })
        event('item/completed', { item: { type: 'agentMessage', id: 'progress', phase: 'commentary', text: 'Waiting for input' } })
      } else if (text === 'oversize-silent') finish('', undefined, { total: last, last })
      else if (text === 'native-overflow') finish('', 'context_length_exceeded', { total: last, last })
      else finish('Saved [result](result.txt) ' + secret, undefined, { total: last, last })
    } else if (text === 'policy-after-commands') {
      action(1)
      event('item/completed', { item: { ...command('failed'), id: 'failed', exitCode: 1 } })
      action(3)
      action(4)
      finish('', 'HTTP 403 请使用标准 Codex 客户端 (request id: 01M4Q6FJ05BX8Z4SWZ01RXSNSS)')
    } else if (text === 'image-series') {
      action(1)
      const image = { type: 'imageView', id: 'preview', path: 'sample.png' }
      event('item/started', { item: image })
      event('item/completed', { item: image })
      action(3)
      finish('series complete')
    } else if (text === 'unfinished' || text === 'partial-refusal') {
      if (text === 'partial-refusal') action(1)
      event('item/started', { item: command('inProgress') })
      finish('', '403 请使用标准 Codex 客户端')
    }
    else if (text === 'reflect') finish(secret + ' protected')
    else if (text === 'retry') {
      event('error', { willRetry: true, error: { message: 'HTTP 503 temporary ' + secret } })
      finish('recovered')
    }
    else if (['action', 'interrupted', 'wait'].includes(text)) {
      event('item/started', { item: command('inProgress') })
      if (text === 'wait') continue
      event('item/completed', { item: command('completed') })
      if (text === 'interrupted') finish('', '403 请使用标准 Codex 客户端')
      else finish('command complete')
    } else if (['sequence', 'unconfirmed', 'closing', 'silent', 'buffered', 'disconnected'].includes(text)) {
      action(1)
      if (text === 'disconnected') finish('', 'HTTP 503 temporary response failure ' + secret)
      if (text === 'silent') finish('')
      if (text === 'buffered') {
        action(2)
        finish('buffered result')
      }
    } else if (text === 'choose') {
      if (!params.collaborationMode && !config.includes('default_mode_request_user_input = true')) throw Error('Choices unavailable')
      const questions = [{ header: 'Choice', id: 'color', question: 'Choose a color',
        options: [{ label: 'red', description: 'Warm' }, { label: 'blue', description: 'Cool' }] },
      { header: 'Details', id: 'note', question: 'Any other details?' }]
      send({ method: 'item/tool/requestUserInput', id: 'choice', params: { threadId, turnId, questions } })
    } else if (text === 'permission') {
      const params = { threadId, turnId, itemId: 'cmd', command: 'cat measurement.txt', cwd: spec.cwd }
      const method = 'item/commandExecution/requestApproval'
      send({ id: 'wrong', method, params: { ...params, threadId: 'unrelated' } })
      send({ id: 'prompt', method, params })
    } else if (text === 'plan') {
      event('item/completed', { item: { type: 'plan', text: '# Proposed changes' } })
      finish()
    } else finish(JSON.stringify({
      turns, input: params.input, keys: Object.keys(params), ephemeral: spec.ephemeral, model: spec.model, cwd: spec.cwd,
      effort: params.effort, tier: params.serviceTier, sandbox: spec.sandbox, noShell: config.includes('shell_tool = false'),
      limited: config.includes('model_context_window = 272000'), contextWindow,
    }))
  }
}
