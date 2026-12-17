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
const event = (method, data) => send({ method, params: { threadId, turnId, ...data } })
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
    const mode = { 'read-only': 'readOnly', 'workspace-write': 'workspaceWrite' }[spec.sandbox]
    reply(id, { ...spec, sandbox: { type: mode }, reasoningEffort: spec.config.model_reasoning_effort, thread: { id: threadId, ephemeral: spec.ephemeral } })
  } else if (method === 'turn/steer') {
    if (params.threadId !== threadId || params.expectedTurnId !== turnId
      || Object.keys(params).sort().join(',') !== 'expectedTurnId,input,threadId') throw Error('Invalid steering target')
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
    reply(id, { turnId })
    if (text === 'sequence' && notes.length < 10) action(notes.length + 1)
    else {
      if (text === 'wait') event('item/completed', { item: command('completed') })
      finish(JSON.stringify({ notes, turns, text }))
    }
  } else if (method === 'turn/start') {
    if (params.threadId !== threadId) throw Error('Wrong thread')
    turnId = 'turn_' + ++turns
    text = params.input.at(-1).text
    notes = []
    reply(id, { turn: { id: turnId } })
    event('item/agentMessage/delta', { threadId: 'unrelated', itemId: 'unrelated', delta: 'unrelated' })
    event('turn/completed', { turnId: 'old', turn: { id: 'old', status: 'failed' } })
    if (text === 'refusal') finish('', '403 请使用标准 Codex 客户端 (request id: 01M4Q6FJ05BX8Z4SWZ01RXSNSS) ' + secret)
    else if (text === 'split-refusal') {
      event('error', { willRetry: false, error: { message: 'Forbidden', additionalDetails: '请使用标准 Codex 客户端 (request id: 01M4Q6FJ05BX8Z4SWZ01RXSNSS) ' + secret } })
      finish('', 'unexpected status 403 Forbidden')
    }
    else if (text === 'plan-access') finish('', 'HTTP 403 usage_not_included ' + secret)
    else if (text === 'bare') finish('', 'HTTP 403 Forbidden ' + secret)
    else if (text.startsWith('Summarize the following conversation data')) finish('Previously inspected the project.')
    else if (text === 'oversize-final' || text === 'native-overflow') {
      action(1)
      const last = { inputTokens: 1_100_000, cachedInputTokens: 1_000_000, outputTokens: 30, totalTokens: 1_100_030 }
      if (text === 'native-overflow') finish('', 'context_length_exceeded', { total: last, last })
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
    } else if (text === 'unfinished') {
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
