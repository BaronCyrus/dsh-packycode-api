import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { completedClaudeReply } from '../src/claude-completed-reply.js'
import { buildTranscript } from '../src/claude-transcript.js'

async function fixture(t) {
  const store = await mkdtemp(join(tmpdir(), 'claude-reply-'))
  t.after(() => rm(store, { recursive: true, force: true }))
  const sessionId = randomUUID()
  const cwd = join(store, 'project')
  const model = 'claude-sonnet-5-6'
  const apiKey = 'private-fixture-' + randomUUID()
  const calls = ['a', 'b'].map(id => ({ type: 'tool_use', id, name: 'Write', input: { file_path: id, content: id } }))
  const results = new Map(calls.map(({ id }) => [id, { type: 'tool_result', tool_use_id: id, content: 'Saved ' + id }]))
  const answer = { role: 'assistant', content: calls.map(call => ({
    type: call.type, id: call.id, name: 'claude_code', input: { tool: call.name, input: call.input },
  })) }
  const options = { store, sessionId, cwd, model, answer, results, apiKey }
  const items = [
    { role: 'user', content: 'write both' }, { role: 'assistant', content: calls },
    { role: 'user', content: [...results.values()] }, { role: 'assistant', content: 'Done' },
  ]
  const rows = buildTranscript(items, options).trim().split('\n').map(line => JSON.parse(line))
  async function check(entries, overrides = {}, trailing = '\n') {
    await writeFile(join(store, sessionId + '.jsonl'), entries.map(row => JSON.stringify(row)).join('\n') + trailing)
    return completedClaudeReply({ ...options, ...overrides })
  }
  return { rows, check, apiKey, store }
}

test('recovery follows receipt ancestry and returns only the final public text, even when split across records', async t => {
  const { rows, check, apiKey } = await fixture(t)
  const [user, tool, result, end] = rows
  const attachment = { ...result, uuid: randomUUID(), type: 'attachment', parentUuid: result.uuid, message: undefined }
  const first = { ...end, uuid: randomUUID(), parentUuid: attachment.uuid,
    message: { ...end.message, stop_reason: null, content: [{ type: 'thinking', thinking: 'private reasoning' }, { type: 'text', text: 'Done ' }] } }
  end.parentUuid = first.uuid
  end.message.content = [{ type: 'text', text: apiKey.slice(0, 7) }, { type: 'text', text: apiKey.slice(7) }]
  result.sourceToolAssistantUUID = tool.uuid
  const metadata = { type: 'api-request-blob', message: { role: 'assistant', content: 'hidden' } }
  assert.equal(await check([user, tool, result, attachment, metadata, first, end, { type: 'last-prompt' }]), 'Done [redacted]')
})

test('recovery rejects unrelated, failed or incomplete turns and mismatched tool receipts', async t => {
  const { rows, check, store } = await fixture(t)
  assert.equal(await check(rows), 'Done')
  for (const change of [
    list => { list[3].sessionId = randomUUID() },
    list => { list[3].message.model = 'different' },
    list => { list[3].cwd = join(store, 'other') },
    list => { list[3].parentUuid = list[3].uuid },
    list => { list[3].isSidechain = true },
    list => { list[3].isApiErrorMessage = true },
    list => { list[3].message.stop_reason = 'max_tokens' },
    list => { list[3].message.content.push(list[1].message.content[0]) },
    list => { list[2].sourceToolAssistantUUID = randomUUID() },
    list => { list[2].message.content.pop() },
    list => { list[2].message.content[0].is_error = true },
    list => { list[2].message.content[0].content = 'different' },
    list => { list[2].message.content[1].tool_use_id = 'a' },
    list => { list[1].message.content[0].input.content = 'other' },
    list => { list[1].message.content[0].name = 'Read' },
    list => { list[1].message.content[1].id = 'other' },
    list => { list.push({ ...list[0], uuid: randomUUID() }) },
    list => { list.pop() },
  ]) {
    const changed = structuredClone(rows)
    change(changed)
    assert.equal(await check(changed), undefined, change.toString())
  }
  assert.equal(await check(rows, {}, '\n{"bad"'), undefined)
  assert.equal(await check(rows, { sessionId: '../other' }), undefined)
  assert.equal(await check(rows, { results: new Map() }), undefined)
})
