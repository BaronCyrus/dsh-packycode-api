/** Project DSH messages into the official CLI's conversation. */
import { FORWARDED_SOURCES } from './claude-user-text.js'

export const textOf = blocks => blocks.filter(block => block.type === 'text').map(block => block.text).join('\n')

export const isCliTurnSource = kind => kind === 'goal' || FORWARDED_SOURCES.includes(kind)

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

// DSH 0.2 flattens text-only users to strings. Both a real user and an
// injected system update can then look like a <system-reminder>. Only
// previews need pi-ai data. Match image-bearing rows before filtering out
// internal sources so their images cannot shift onto another user's turn.
function imageRows(messages) {
  const rows = []
  for (const message of messages) {
    if (message.role !== 'user' || !Array.isArray(message.content)) continue
    const images = message.content.filter(block => block.type === 'image' && !block.offloaded)
    if (images.length) rows.push({ message, images })
  }
  return rows
}

// Newer hosts identify the original attachment immediately before its
// resized preview. Reject a conflicting identity even when row sizes agree.
function previewId(content, image) {
  const hint = content[content.indexOf(image) - 1]
  if (hint?.type === 'text') return /^Image (?:".*" \()?(sha256:[a-f0-9]{64})\)?; request preview \d+x\d+px\./u.exec(hint.text)?.[1]
}

function preparedImages(messages, context, client) {
  const sources = imageRows(messages)
  const previews = imageRows(context.messages)
  const matched = new Map()
  for (let i = 0; i < Math.max(sources.length, previews.length); i++) {
    const source = sources[i], preview = previews[i]
    if (source?.images.length !== preview?.images.length) {
      throw new Error(`Could not match ${client} images in row ${i + 1} (DSH ${source?.images.length ?? 0}, pi-ai ${preview?.images.length ?? 0}).`)
    }
    for (const [index, image] of preview.images.entries()) {
      const id = previewId(preview.message.content, image)
      if (id && id !== source.images[index].attachment?.attachmentId) {
        throw new Error(`Could not match the ${client} image in row ${i + 1} to its DSH attachment.`)
      }
    }
    matched.set(source.message, preview.images)
  }
  return matched
}

/** Use DSH's source identities and pi-ai's prepared image bytes, never DSH's agent instructions or tools. */
export function conversationInput(context, request, client = 'Antigravity') {
  const messages = request?.messages
  if (!Array.isArray(messages)) throw new Error(`${client} requires the DSH conversation input.`)
  const previews = preparedImages(messages, context, client)
  const history = []
  for (const message of messages) {
    if (message.role === 'assistant') {
      const text = textOf(message.content)
      // A tool-only reply also ends the preceding request when rebuilding a session.
      if (text || message.content.some(block => block.type === 'tool-call')) history.push({ role: 'assistant', text })
      continue
    }
    if (message.role !== 'user') continue
    if (request.purpose !== 'session-title') {
      const source = message.source?.kind
      if (source === 'compact-checkpoint') {
        const text = textOf(message.content)
        history.push({ role: 'summary', text, checkpointId: message.source.compactionId ?? message.id ?? text })
        continue
      }
      if (!isCliTurnSource(source)) continue
      if (source === 'goal') {
        history.push({ role: 'user', id: message.id, blocks: goalBlocks(message) })
        continue
      }
    }
    const pictures = previews.get(message) ?? []
    let picture = 0
    const blocks = []
    for (const block of message.content) {
      if (block.type === 'text' && block.text) blocks.push({ type: 'text', text: block.text })
      if (block.type === 'image' && !block.offloaded) {
        const part = pictures[picture++]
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

/** Checkpoints that replaced portions of the DSH history already sent to the CLI. */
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

export function promptBlocks(history, purpose, answeredId, resumeAt, client = 'Antigravity') {
  // DSH summarizes a selected span. That span can consist entirely of a previous
  // checkpoint, assistant replies or metadata, independently of the live user turn.
  if (purpose === 'compaction') return [{
    type: 'text', text: 'Summarize the following conversation data for the next turn. If it is empty, say there is no conversation content to retain.\n' + JSON.stringify(quotedHistory(history)),
  }]
  const last = history.findLastIndex(message => message.role === 'user')
  if (last < 0) throw new Error(`当前会话需要一条新的用户消息才能继续。 / Send a new user message to continue this ${client} session.`)
  if (purpose === 'session-title') return [{
    type: 'text', text: 'Give this conversation a short title in its own language. Reply with only the title. Conversation data:\n' + JSON.stringify(textOf(history[last].blocks)),
  }]
  if (purpose) throw new Error(`${client} does not support this DSH background request.`)
  if (last !== history.length - 1) throw new Error(`${client} needs a new user message after the last assistant response.`)
  if (!history[last].blocks.length) throw new Error('DSH did not supply a readable goal for this round. Send the goal as a new message to continue.')
  if (answeredId !== undefined && history[last].id === answeredId) throw new Error(`${client} has already answered this user message.`)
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
