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
const config = readFileSync(join(home, 'config.toml'), 'utf8')
const secret = process.env.DSH_CODEX_PROVIDER_TOKEN
const isolated = home === process.env.HOME && secret && !config.includes(secret)
  && !existsSync(join(home, 'auth.json')) && !process.argv.includes(secret)
  && !process.env.OPENAI_API_KEY && !process.env.PACKY_CODE_API_KEY
  && config.includes('env_key = "DSH_CODEX_PROVIDER_TOKEN"') && config.includes('inherit = "none"')
  && config.includes('model_catalog_url = "https://cf.api.fan/v1/models"') && config.includes('requires_openai_auth = true')
  && config.includes('base_url = "https://cf.api.fan/v1"') && config.includes('trust_level = "untrusted"')
  && process.argv.slice(2).join(' ') === 'app-server --listen stdio://'
const threadId = 'thread_' + process.pid
let spec, turns = 0, turnId, text
const event = (method, data) => send({ method, params: { threadId, turnId, ...data } })
function finish(answer, error) {
  if (answer) {
    event('item/agentMessage/delta', { itemId: 'reply', delta: answer.slice(0, 5) })
    event('item/agentMessage/delta', { itemId: 'reply', delta: answer.slice(5) })
    event('item/completed', { item: { type: 'agentMessage', id: 'reply', text: answer } })
  }
  event('thread/tokenUsage/updated', { tokenUsage: { total: { inputTokens: 10 * turns, cachedInputTokens: 3 * turns, outputTokens: 2 * turns, totalTokens: 12 * turns } } })
  event('turn/completed', { turn: { id: turnId, status: error ? 'failed' : 'completed', ...(error ? { error: { message: error } } : {}) } })
}
function command(status) {
  return { id: 'cmd', type: 'commandExecution', command: 'cat measurement.txt', status, exitCode: 0, aggregatedOutput: 'fixture result' }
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
  } else if (method === 'turn/start') {
    if (params.threadId !== threadId) throw Error('Wrong thread')
    turnId = 'turn_' + ++turns
    text = params.input.at(-1).text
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
    else if (text === 'unfinished') {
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
      limited: config.includes('model_context_window = 272000'),
    }))
  }
}
