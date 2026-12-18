/** Claude can finish its next response while DSH is still displaying the
 * previous tool result. Resuming a completed transcript without input leaves
 * the new CLI waiting for the next user message. Only recover verified text. */
import { lstat, open } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { contentBlocks, withoutCacheControl } from './claude-transcript.js'
import { toolResultText } from './claude-tool-presentation.js'
import { redactSecrets } from './secret-redactor.js'

const MAX_TAIL = 4 * 1024 * 1024

function receiptText(content) {
  const blocks = contentBlocks(content)
  // A projection such as "[image]" cannot establish that two attachments match.
  if (blocks.every(b => b?.type === 'text' && typeof b.text === 'string')) return toolResultText(blocks)
}

/** Read only complete records at the end of this plugin's own CLI transcript. */
async function tail(file) {
  if (!(await lstat(file)).isFile()) return
  const handle = await open(file, 'r')
  try {
    const { size } = await handle.stat()
    const offset = Math.max(0, size - MAX_TAIL)
    const buffer = Buffer.alloc(size - offset)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset)
    if (bytesRead !== buffer.length || buffer.at(-1) !== 10) return
    const lines = buffer.toString('utf8').split('\n')
    if (offset) lines.shift()
    return lines.filter(Boolean).map(line => JSON.parse(line))
  } finally {
    await handle.close()
  }
}

/** Match a contiguous chain of completed tools, their receipts and one
 * final assistant message. Never synthesize a tool, permission or plan. */
export async function completedClaudeReply({ store, sessionId, cwd, model, answer, results, apiKey }) {
  if (typeof sessionId !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(sessionId)) return
  const calls = contentBlocks(answer.content).filter(b => b?.type === 'tool_use')
  if (!calls.length || calls.length !== results.size || calls.some(b => b.name !== 'claude_code'
    || typeof b.id !== 'string' || !b.id || !b.input?.tool || !results.has(b.id))) return
  const pending = new Map(calls.map(call => [call.id, call.input]))
  if (pending.size !== calls.length) return
  try {
    const rows = await tail(join(store, sessionId + '.jsonl'))
    if (!rows) return
    const last = rows.findLast(row => row.type === 'user' || row.type === 'assistant')
    if (last?.type !== 'assistant' || last.message?.stop_reason !== 'end_turn' || !last.message.id) return
    const chain = new Map(rows.filter(row => row.uuid).map(row => [row.uuid, row]))
    const receipts = new Map()
    const parts = []
    let toolMessageId
    let row = last
    while (row) {
      if (row.sessionId !== sessionId || row.isSidechain !== false || row.isApiErrorMessage || row.isMeta
        || !row.uuid || !chain.delete(row.uuid) || !row.cwd || relative(cwd, row.cwd) !== '') return
      const { message } = row
      if (row.type === 'assistant') {
        if (message?.role !== 'assistant' || message.model !== model || !message.id || !Array.isArray(message.content)) return
        if (!receipts.size) {
          if (message.id !== last.message.id) return
          for (const block of [...message.content].reverse()) {
            if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
            else if (block.type !== 'thinking' && block.type !== 'redacted_thinking') return
          }
        } else {
          toolMessageId ??= message.id
          if (receipts.size !== results.size || message.id !== toolMessageId) return
          for (const block of message.content) {
            if (block.type !== 'tool_use') continue
            const expected = pending.get(block.id)
            const source = receipts.get(block.id)
            if (!expected || (source && source !== row.uuid) || block.name !== expected.tool
              || !isDeepStrictEqual(withoutCacheControl(block.input), withoutCacheControl(expected.input))) return
            pending.delete(block.id)
          }
          if (!pending.size) {
            const text = parts.reverse().join('')
            if (text.trim()) return redactSecrets(text, [apiKey])
              .replace(/\bsk-[\w-]{8,}|\bBearer\s+[\w.~/+=-]{8,}/giu, '[redacted]')
            return
          }
        }
      } else if (row.type === 'user') {
        if (toolMessageId || message?.role !== 'user' || !Array.isArray(message.content) || !message.content.length) return
        for (const block of message.content) {
          const id = block.tool_use_id
          const result = results.get(id)
          const actual = receiptText(block.content)
          if (block.type !== 'tool_result' || !result || receipts.has(id) || block.is_error || result.is_error
            || !actual || actual !== receiptText(result.content)) return
          receipts.set(id, row.sourceToolAssistantUUID)
        }
      } else if (row.type !== 'attachment') return
      row = chain.get(row.parentUuid)
    }
  } catch {
    // Truncated, legacy or missing transcript. Leave interrupted-turn handling to the CLI.
  }
}
