/** Project DSH messages into the official Antigravity client's conversation. */
import { FORWARDED_SOURCES } from './claude-user-text.js'

export const textOf = blocks => blocks.filter(block => block.type === 'text').map(block => block.text).join('\n')

export const isAntigravityTurnSource = kind => kind === 'goal' || FORWARDED_SOURCES.includes(kind)

/** DSH embeds the user's JSON-encoded objective before its own goal-tool instructions. */
function goalBlocks(message) {
  let objective = textOf(message.content).trim()
  if (objective.startsWith('<goal_round>')) {
    const line = /^<goal_round>\r?\nObjective: ([^\r\n]+)\r?\nRound: /u.exec(objective)
    if (!line) return []
    try { objective = JSON.parse(line[1]) } catch { return [] }
  }
  if (typeof objective !== 'string' || !objective.trim() || !message.id) return []
  return [{ type: 'text', text: 'Continue working toward this user goal.\n' + objective }]
}

/** Use DSH's source identities and pi-ai's prepared image bytes, never DSH's agent instructions or tools. */
export function conversationInput(context, request) {
  const messages = request?.messages
  if (!Array.isArray(messages)) throw new Error('Antigravity requires the DSH conversation input.')
  const users = context.messages.filter(item => item.role === 'user')
  if (users.length !== messages.filter(item => item.role === 'user').length) throw new Error('Could not match the Antigravity input to its DSH source.')
  let index = 0
  const history = []
  for (const message of messages) {
    if (message.role === 'assistant') {
      const text = textOf(message.content)
      // A tool-only reply also ends the preceding request when rebuilding a session.
      if (text || message.content.some(block => block.type === 'tool-call')) history.push({ role: 'assistant', text })
      continue
    }
    if (message.role !== 'user') continue
    const prepared = users[index++].content
    if (request.purpose !== 'session-title') {
      const source = message.source?.kind
      if (source === 'compact-checkpoint') {
        const text = textOf(message.content)
        history.push({ role: 'summary', text, checkpointId: message.source.compactionId ?? message.id ?? text })
        continue
      }
      if (!isAntigravityTurnSource(source)) continue
      if (source === 'goal') {
        history.push({ role: 'user', id: message.id, blocks: goalBlocks(message) })
        continue
      }
    }
    const pictures = Array.isArray(prepared) ? prepared.filter(part => part.type === 'image') : []
    let picture = 0
    const blocks = []
    for (const block of message.content) {
      if (block.type === 'text' && block.text) blocks.push({ type: 'text', text: block.text })
      if (block.type === 'image' && !block.offloaded) {
        const part = pictures[picture++]
        if (!part) throw new Error('Antigravity could not resolve the attached image.')
        blocks.push({ type: 'image', data: part.data, mimeType: part.mimeType })
      }
    }
    if (blocks.length) history.push({ role: 'user', id: message.id, blocks })
  }
  return history
}

function quotedHistory(history) {
  return history.map(item => ({ role: item.role, text: item.text ?? textOf(item.blocks) }))
}

function priorContext(history) {
  return { type: 'text', text: 'Prior conversation for context:\n' + JSON.stringify(quotedHistory(history)) }
}

/** Checkpoints that replaced portions of the DSH history already sent to agy. */
export function checkpointKey(history, end = history.length) {
  const ids = []
  for (let index = 0; index < end; index++) {
    if (history[index].role === 'summary') ids.push(history[index].checkpointId)
  }
  return JSON.stringify(ids)
}

/** The last native turn can survive appended history, but not a replacement of its input or reply. */
export function resumeIndex(history, answeredId, checkpoints) {
  if (answeredId === undefined) return -1
  const index = history.findIndex(item => item.id === answeredId)
  if (index < 0 || history[index + 1]?.role === 'summary') return -1
  return checkpointKey(history, index) === checkpoints ? index : -1
}

export function promptBlocks(history, purpose, answeredId, resumeAt) {
  // DSH summarizes a selected span. That span can consist entirely of a previous
  // checkpoint, assistant replies or metadata, independently of the live user turn.
  if (purpose === 'compaction') return [{
    type: 'text', text: 'Summarize the following conversation data for the next turn. If it is empty, say there is no conversation content to retain.\n' + JSON.stringify(quotedHistory(history)),
  }]
  const last = history.findLastIndex(message => message.role === 'user')
  if (last < 0) throw new Error('当前会话需要一条新的用户消息才能继续。 / Send a new user message to continue this Antigravity session.')
  if (purpose === 'session-title') return [{
    type: 'text', text: 'Give this conversation a short title in its own language. Reply with only the title. Conversation data:\n' + JSON.stringify(textOf(history[last].blocks)),
  }]
  if (purpose) throw new Error('Antigravity does not support this DSH background request.')
  if (last !== history.length - 1) throw new Error('Antigravity needs a new user message after the last assistant response.')
  if (!history[last].blocks.length) throw new Error('DSH did not supply a readable goal for this round. Send the goal as a new message to continue.')
  if (answeredId !== undefined && history[last].id === answeredId) throw new Error('Antigravity has already answered this user message.')
  const tail = history.slice(resumeAt + 1)
  const boundary = tail.findLastIndex(item => item.role !== 'user') + 1
  // A live CLI already knows its own reply. Quote any other intervening history
  // through the last reply or checkpoint, so only outstanding requests become turns.
  const knownReply = resumeAt !== -1 && tail[0]?.role === 'assistant'
  const prior = tail.slice(knownReply ? 1 : 0, boundary)
  const blocks = prior.length ? [priorContext(prior)] : []
  for (const [index, item] of prior.entries()) {
    const images = item.blocks?.filter(block => block.type === 'image')
    if (images?.length) blocks.push({ type: 'text', text: `Earlier attachment(s) from message ${index + 1}:` }, ...images)
  }
  return [...blocks, ...tail.slice(boundary).flatMap(item => item.blocks)]
}
