#!/usr/bin/env node
// A local ACP peer for the isolated gateway and permission round-trip tests.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const fixtureKey = 'sk-fixture-agy-only'
const file = join(homedir(), '.gemini', 'config', 'config.json')
const config = JSON.parse(readFileSync(file, 'utf8'))
const settings = JSON.parse(readFileSync(join(homedir(), '.gemini', 'antigravity-cli', 'settings.json'), 'utf8'))
// Compare booleans: a failure should never dump the configuration.
assert.ok(config.gateway.apiKey === fixtureKey && config.gateway.customHeaders['x-goog-api-key'] === fixtureKey)
assert.equal(config.gateway.url, 'https://cf.api.fan')
assert.equal(config.gateway.wireProtocol, 'genai')
assert.equal(config.gateway.enabled, true)
assert.equal(process.env.GEMINI_API_KEY, undefined)
assert.equal(process.env.GOOGLE_APPLICATION_CREDENTIALS, undefined)
assert.ok(['strict', 'proceed-in-sandbox'].includes(settings.toolPermission))
assert.equal(settings.allowNonWorkspaceAccess, false)
assert.ok(process.argv.includes('--sandbox') && process.argv.includes('--include-default-customizations=false'))
const skipPermissions = process.argv.includes('--dangerously-skip-permissions')
if (settings.toolPermission === 'strict') assert.equal(skipPermissions, false)
if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
const selected = config.models.defaultModelId
const neon = /^gemini-4-neon-(low|medium|high|xhigh)$/u.exec(selected)
const title = selected === 'gemini-4-hydrogen-low'
if (title) {
  assert.equal(settings.toolPermission, 'strict')
  assert.ok(settings.permissions.deny.includes('command(*)'))
}
if (settings.toolPermission === 'proceed-in-sandbox') {
  for (const rule of ['read_url(*)', 'execute_url(*)', 'mcp(*)', 'unsandboxed(*)']) assert.ok(settings.permissions.ask.includes(rule))
}
const model = title ? 'gemini-4-hydrogen' : neon ? 'gemini-4-neon' : selected
let effort = title ? 'low' : neon?.[1] ?? 'medium'
const levels = ['low', 'medium', 'high', 'xhigh']
const ids = neon ? levels.map(level => model + '-' + level) : [selected]
assert.deepEqual(config.models.list.map(entry => entry.modelId), ids)
const configOptions = () => neon ? [{ id: 'thought_level', currentValue: effort, options: levels.map(value => ({ value })) }] : []
const sessionId = 'fixture-session'
let twice = false
let turns = 0, waiting, failAfterApproval = false, holdEffort = false, mode = 'default'
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
const result = (id, data) => send({ id, result: data })
const update = (sessionUpdate, text) => send({ method: 'session/update', params: { sessionId, update: { sessionUpdate, content: { type: 'text', text } } } })
const done = id => result(id, { stopReason: 'end_turn', usage: { inputTokens: 10, cachedReadTokens: 3, outputTokens: 4, totalTokens: 14 } })
// agy 1.5.25 reports this GenAI safety finish as a text update followed by end_turn.
const pupReason = 'Request is blocked due to the account restrictions for Prohibited Use Policy (PUP) violations.'
const pupWarning = '\n⚠ agent executor error: generating and executing: A response attempt was blocked by content safety filters: '
  + pupReason + ' If you think this was an error, [send feedback](https://aistudio.google.com/docs/troubleshooting).\nOutput retries exhausted after 4 attempts\n'

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result: response } = JSON.parse(line)
  if (method === 'initialize') result(id, { protocolVersion: 1 })
  if (method === 'session/new') {
    assert.deepEqual(params.mcpServers, [])
    // agy 1.5.32 advertises its own built-in orchestrator alongside the isolated models.
    const extra = [{ modelId: 'gemini-pro-orchestrator' }]
    result(id, { sessionId, modes: { currentModeId: 'default' }, models: { currentModelId: selected, availableModels: [...ids.map(modelId => ({ modelId })), ...extra] }, configOptions: configOptions() })
  }
  if (method === 'session/set_config_option') {
    assert.equal(params.configId, 'thought_level')
    assert.ok(neon && levels.includes(params.value))
    if (!holdEffort) effort = params.value
    result(id, { configOptions: configOptions() })
  }
  if (method === 'session/set_mode') { mode = params.modeId; result(id, {}) }
  if (method === 'session/prompt') {
    assert.ok(!existsSync(file))
    turns++
    const text = params.prompt.filter(block => block.type === 'text').map(b => b.text).join('\n')
    holdEffort = text === 'hold current fixture effort'
    if (text.startsWith('REVIEW_POLICY\n')) {
      assert.equal(turns, 1)
      assert.equal(settings.toolPermission, 'strict')
      assert.ok(settings.permissions.deny.includes('command(*)'))
      assert.ok(text.includes('antigravity_action'))
      update('agent_message_chunk', '{"risk":"low","decision":"allow"}')
      done(id)
    } else if (['list fixture files', 'sandboxed failure', 'sandboxed wait'].includes(text) && settings.toolPermission === 'proceed-in-sandbox' && !settings.permissions.ask.includes('command(*)')) {
      assert.equal(mode, 'accept-edits')
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'ls', kind: 'execute', title: 'ls', status: 'in_progress' } } })
      if (text === 'sandboxed failure') {
        send({ id, error: { code: -32603, message: '503 fixture interruption' } })
      } else if (text === 'sandboxed wait') {
        waiting = id
        send({ id: 'ask', method: 'session/request_permission', params: {
          sessionId, toolCall: { toolCallId: 'url', kind: 'fetch', title: 'External resource' },
          options: [{ kind: 'allow_once', optionId: 'once' }, { kind: 'reject_once', optionId: 'no' }],
        } })
      } else {
        update('agent_message_chunk', 'inventory.txt')
        done(id)
      }
    } else if (['permission', 'permission-error', 'cross-session', 'list fixture files', 'Windows terminal request', 'two-permissions', 'redacted-permission', 'incomplete-permission'].includes(text)) {
      waiting = id
      failAfterApproval = text === 'permission-error'
      twice = text === 'two-permissions'
      if (text === 'Windows terminal request') update('agent_message_chunk', 'Inspecting the project.')
      send({ id: 'ask', method: 'session/request_permission', params: {
        sessionId: text === 'cross-session' ? 'foreign' : sessionId,
        options: [{ kind: 'allow_always', optionId: 'always' }, { kind: 'allow_once', optionId: 'once' }, { kind: 'reject_once', optionId: 'no' }],
        toolCall: text === 'redacted-permission' ? {toolCallId:'secret',kind:'read',title:'Read note',rawInput:{Path:fixtureKey}}
          : text === 'incomplete-permission' ? {toolCallId:'partial',kind:'execute',title:'Unspecified native action'}
          : ['list fixture files', 'Windows terminal request'].includes(text)
          ? { toolCallId: 'ls', kind: 'execute', title: 'ls', rawInput: { CommandLine: 'ls -la' } }
          : { toolCallId: 'read', kind: 'read', title: 'Read inventory.txt', rawInput: { path: 'inventory.txt' } },
      } })
    } else if (text === 'quote the fixture refusal' || text === 'fixture PUP refusal' || (text.startsWith('Summarize ') && text.includes('fixture PUP refusal'))) {
      if (text === 'quote the fixture refusal') update('agent_message_chunk', 'The diagnostic was quoted below.\n```text')
      if (text.startsWith('Summarize ')) {
        update('agent_message_chunk', pupWarning)
      } else {
        update('agent_message_chunk', pupWarning.slice(0, 30))
        update('agent_message_chunk', pupWarning.slice(30))
      }
      if (text === 'quote the fixture refusal') update('agent_message_chunk', '```\nEnd of quotation.')
      done(id)
    } else if (text === 'fixture PUP RPC error') {
      send({ id, error: { code: -32603, message: '403: ' + pupReason + ' ' + fixtureKey } })
    } else if (text === 'fixture error') {
      send({ id, error: { code: -32603, message: 'fixture error with ' + fixtureKey } })
    } else {
      update('agent_thought_chunk', 'Thinking.')
      const images = params.prompt.filter(block => block.type === 'image').length
      update('agent_message_chunk', JSON.stringify({ model, effort, turns, text, images, mode, skipPermissions, tokens: config.models.list[0].maxOutputTokens }))
      done(id)
    }
  }
  if (id === 'ask') {
    assert.notEqual(response.outcome.optionId, 'always')
    if (failAfterApproval) {
      send({ id: waiting, error: { code: -32603, message: '503 fixture failure' } })
      continue
    }
    if (twice && response.outcome.optionId === 'once') {
      twice = false
      send({ id:'ask', method:'session/request_permission', params:{sessionId,
        options:[{kind:'allow_once',optionId:'once'},{kind:'reject_once',optionId:'no'}],
        toolCall:{toolCallId:'second',kind:'read',title:'Read second file',rawInput:{Path:'second.txt'}}} })
      continue
    }
    if (response.outcome.optionId !== 'no') update('agent_message_chunk', response.outcome.optionId ?? 'cancelled')
    done(waiting)
  }
}
