/** Adapt an official Antigravity agent session to the pi-ai stream DSH consumes. */
import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai'

import { openAntigravitySession } from './antigravity-acp.js'
import { GEMINI_REVIEW_TOOL, geminiReviewContinuation } from './antigravity-review.js'
import { startReviewedTurn } from './antigravity-reviewed-turn.js'
import { readReviewSections } from './auto-review.js'
import { locateAntigravity } from './antigravity-binary.js'
import { ANTIGRAVITY_MODELS } from './antigravity-models.js'
import { geminiTableContext } from './gemini-table-files.js'
import { FORWARDED_SOURCES } from './claude-user-text.js'
import { currentRequest } from './request-context.js'
import { createDeltaRedactor, redactSecrets } from './secret-redactor.js'

const IDLE_MS = 5 * 60_000
const MAX_SESSIONS = 8
const textOf = blocks => blocks.filter(block => block.type === 'text').map(block => block.text).join('\n')

/** The session's effective Full Access preset is the grant for native permission skipping. */
function sessionToolPolicy(agent, approval, serviceFor) {
  const { session } = agent
  let plan = false, approvalPolicy
  try {
    const planMode = serviceFor(agent, 'planMode')
    const planning = planMode?.get?.(agent)
    plan = planning?.active === true
    approvalPolicy = approval.overrideOf?.(session) ?? approval.config?.policy
    const presets = serviceFor(agent, 'permissionPresets')
    const preset = presets?.current?.(session)
    if ((!planMode || planning?.active === false) && planning?.pending !== true && preset === 'danger-full-access') {
      const spec = presets.resolve?.(preset) ?? presets.presets?.[preset]
      const sandboxPolicy = serviceFor(agent, 'sandboxPolicy')
      const sandbox = sandboxPolicy ? sandboxPolicy.resolve?.({ session })?.mode : spec?.sandbox
      approvalPolicy ??= spec?.approval
      if (spec?.sandbox === 'danger-full-access' && spec.approval === 'never' && sandbox === spec.sandbox && approvalPolicy === 'never') {
        return { plan, approvalPolicy, sandboxedTools: true, skipPermissions: true }
      }
    }
  } catch { /* An unknown policy keeps the strict ACP approval path. */ }
  return { plan, approvalPolicy, sandboxedTools: false, skipPermissions: false }
}

const terminalCommand = call => call?.kind === 'execute' && typeof call.rawInput?.CommandLine === 'string'

/** Offer a manual retry only after this Windows session actually needed an ACP approval. */
export function createWindowsTerminalReview({ platform = process.platform } = {}) {
  const windows = platform === 'win32'
  const refused = new WeakSet()
  return {
    record(session, call, policy) {
      if (windows && policy.sandboxedTools && policy.approvalPolicy === 'never' && terminalCommand(call)) refused.add(session)
    },
    clear(session) { refused.delete(session) },
    offer(agent, serviceFor) {
      if (!windows || !refused.has(agent?.session)) return false
      try {
        const approval = serviceFor(agent, 'approval')
        if (typeof approval?.request !== 'function' || !sessionToolPolicy(agent, approval, serviceFor).sandboxedTools) return false
        const presets = serviceFor(agent, 'permissionPresets')
        const target = presets?.resolve?.('workspace-write') ?? presets?.presets?.['workspace-write']
        return target?.sandbox === 'workspace-write' && target.approval === 'ask'
      } catch { return false }
    },
  }
}

/** These committed DSH events revoke an already running workspace grant. */
export function revokesAntigravityAccess(event) {
  switch (event?.type) {
    case 'permission/preset': return event.data?.preset !== 'danger-full-access'
    case 'sandbox/mode': return event.data?.mode !== 'danger-full-access'
    case 'approval/policy': return event.data?.policy !== 'never'
    case 'plan/mode': return event.data?.active !== false
    default: return false
  }
}

/** Resolve plan mode and one-time approvals in the initiating agent's DSH preset. */
export function antigravityAccess(agent, sessionId, serviceFor, terminalReview) {
  if (!agent?.session || String(agent.session.id) !== sessionId) return {}
  const approval = serviceFor(agent, 'approval')
  if (typeof approval?.request !== 'function') return {}
  const policy = sessionToolPolicy(agent, approval, serviceFor)
  return {
    ...policy,
    async approve(call, signal) {
      if (signal.aborted) return false
      const description = [call.title, JSON.stringify(call.rawInput ?? call.content ?? call.locations ?? {})].filter(Boolean).join('\n')
      const result = await approval.request({
        agent, signal, toolName: 'antigravity', reason: description,
        displayReason: { zh: `Antigravity 请求执行\n${description}`, en: `Antigravity requests permission\n${description}` },
      })
      if (result === 'rejected' && !signal.aborted) terminalReview?.record(agent.session, call, policy)
      return result === 'allowed-once' && !signal.aborted
    },
  }
}

/** Use DSH's source identities and pi-ai's prepared image bytes, never DSH's agent instructions or tools. */
function conversationInput(context, request) {
  const messages = request?.messages
  if (!Array.isArray(messages)) throw new Error('Antigravity requires the DSH conversation input.')
  const users = context.messages.filter(item => item.role === 'user')
  if (users.length !== messages.filter(item => item.role === 'user').length) throw new Error('Could not match the Antigravity input to its DSH source.')
  let index = 0
  const history = []
  for (const message of messages) {
    if (message.role === 'assistant') {
      const text = textOf(message.content)
      if (text) history.push({ role: 'assistant', text })
      continue
    }
    if (message.role !== 'user') continue
    const prepared = users[index++].content
    if (request.purpose !== 'session-title' && !FORWARDED_SOURCES.includes(message.source?.kind)) continue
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

function promptBlocks(history, previous, purpose) {
  const last = history.findLastIndex(message => message.role === 'user')
  if (last < 0) throw new Error('Antigravity has no user message to answer.')
  if (purpose === 'session-title') return [{
    type: 'text', text: 'Give this conversation a short title in its own language. Reply with only the title. Conversation data:\n' + JSON.stringify(textOf(history[last].blocks)),
  }]
  if (purpose === 'compaction') return [{
    type: 'text', text: 'Summarize the conversation so it can be continued.\n' + JSON.stringify(quotedHistory(history)),
  }]
  if (purpose) throw new Error('Antigravity does not support this DSH background request.')
  if (last !== history.length - 1) throw new Error('Antigravity needs a new user message after the last assistant response.')
  const at = previous === undefined ? -1 : history.findIndex(message => message.id === previous)
  if (at === last) throw new Error('Antigravity has already answered this user message.')
  if (at !== -1) return history.slice(at + 1).flatMap(message => message.blocks ?? [])
  // A cold start (also after an idle eviction or a model switch) restores the
  // visible conversation as quoted history. Earlier requests are never executed as turns.
  const prior = history.slice(0, history.findLastIndex(item => item.role === 'assistant') + 1)
  const blocks = prior.length ? [{ type: 'text', text: 'Prior conversation for context:\n' + JSON.stringify(quotedHistory(prior)) }] : []
  for (const [index, item] of prior.entries()) {
    const images = item.blocks?.filter(block => block.type === 'image')
    if (images?.length) blocks.push({ type: 'text', text: `Earlier attachment(s) from message ${index + 1}:` }, ...images)
  }
  return [...blocks, ...history.slice(prior.length).flatMap(item => item.blocks)]
}

/** A conversation-model reviewer gets its own tool-disabled ACP session. */
function reviewBlocks(request) {
  if (!request.reviewSystem) throw new Error('Antigravity requires the official DSH review policy for an Auto review.')
  readReviewSections({ messages: request.messages })
  const records = request.messages.map(message => textOf(message.content))
  return [{ type: 'text', text: request.reviewSystem + '\n\nApply the policy above to these DSH review records and return only the required JSON object.\n' + JSON.stringify(records) }]
}

/** Stream only text, thinking, activity and usage; agy executes the tools itself. */
function outputEvents(stream, model, apiKey) {
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
  const message = {
    role: 'assistant', api: model.api, model: model.id, provider: model.provider, timestamp: Date.now(),
    content: [], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost }, stopReason: 'stop',
  }
  const redact = createDeltaRedactor([apiKey])
  let type, field, block, denialMessage, windowsTerminalDenied = false, ranTool = false
  const emitDelta = delta => {
    if (!delta) return
    block[field] += delta
    stream.push({ type: type + '_delta', contentIndex: message.content.length - 1, delta, partial: message })
  }
  const finishBlock = () => {
    if (!block) return
    emitDelta(redact.flush({ boundary: true }))
    stream.push({ type: type + '_end', contentIndex: message.content.length - 1, content: block[field], partial: message })
    block = undefined
  }
  const write = (kind, text) => {
    if (typeof text !== 'string' || !text) return
    if (!block || type !== kind) {
      finishBlock()
      type = kind
      field = kind === 'text' ? 'text' : 'thinking'
      block = { type: kind, [field]: '' }
      message.content.push(block)
      stream.push({ type: kind + '_start', contentIndex: message.content.length - 1, partial: message })
    }
    emitDelta(redact.write(text))
  }
  return {
    start() { stream.push({ type: 'start', partial: message }) },
    toolStarted() { ranTool = true },
    reviewCall(ticket) {
      finishBlock()
      const index = message.content.length
      const toolCall = { type: 'toolCall', id: ticket.id, name: GEMINI_REVIEW_TOOL, arguments: {} }
      message.content.push(toolCall)
      stream.push({ type: 'toolcall_start', contentIndex: index, partial: message })
      toolCall.arguments = ticket.args
      stream.push({ type: 'toolcall_delta', contentIndex: index, delta: JSON.stringify(ticket.args), partial: message })
      stream.push({ type: 'toolcall_end', contentIndex: index, toolCall, partial: message })
      message.stopReason = 'toolUse'
      stream.push({ type: 'done', reason: 'toolUse', message })
      stream.end(message)
    },
    denied(approvalPolicy, windowsTerminal) {
      if (windowsTerminal) {
        windowsTerminalDenied = true
        denialMessage = 'Antigravity 在 Windows 上执行这条终端命令需要审批。当前会话的 never 策略已拒绝。请切换到允许询问的权限预设，然后重新发送请求并确认命令。DSH 默认配置可输入 `/permission workspace-write`。 / Windows terminal approval was rejected by this session’s never policy. Switch to a preset that asks, then resend and review the command.'
        return
      }
      if (windowsTerminalDenied) return
      denialMessage = approvalPolicy === 'never'
        ? '此操作需要额外审批，当前会话的审批策略为 never。可切换到允许询问的权限预设后重试。 / The session’s never policy rejected a required approval.'
        : 'Antigravity 的工具请求未获批准。 / The Antigravity tool request was declined.'
    },
    update(update) {
      if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') write('text', update.content.text)
      if (update?.sessionUpdate === 'agent_thought_chunk' && update.content?.type === 'text') write('thinking', update.content.text)
      if (update?.sessionUpdate === 'tool_call' && update.title) write('thinking', '\nAntigravity · ' + update.title + '\n')
    },
    done(result) {
      finishBlock()
      if (denialMessage) {
        const hasText = message.content.some(part => part.type === 'text' && part.text.trim())
        if (!hasText || windowsTerminalDenied) {
          write('text', (hasText ? '\n\n' : '') + denialMessage)
          finishBlock()
        }
      }
      const reason = result?.stopReason
      if (!['end_turn', 'max_tokens', 'max_turn_requests'].includes(reason)) throw new Error('Antigravity stopped: ' + (reason ?? 'unknown reason'))
      const u = result.usage
      if (u) {
        const cached = u.cachedReadTokens ?? 0
        message.usage = { input: Math.max(0, (u.inputTokens ?? 0) - cached), output: u.outputTokens ?? 0, cacheRead: cached, cacheWrite: u.cachedWriteTokens ?? 0, totalTokens: u.totalTokens ?? 0, cost }
      }
      message.stopReason = reason === 'end_turn' ? 'stop' : 'length'
      stream.push({ type: 'done', reason: message.stopReason, message })
      stream.end(message)
    },
    error(error, signal) {
      finishBlock()
      message.stopReason = signal?.aborted ? 'aborted' : 'error'
      // DSH retries network/quota failures. An accepted native action may have
      // side effects, and replaying the prompt could run that action again.
      message.errorMessage = ranTool && !signal?.aborted
        ? 'Antigravity stopped after starting a tool action. Check the workspace before continuing.'
        : redactSecrets(error?.message ?? 'Antigravity CLI failed.', [apiKey])
      stream.push({ type: 'error', reason: message.stopReason, error: message })
      stream.end(message)
    },
  }
}

/** A process belongs to one DSH session, model, workspace and selected key. */
export function createAntigravityTransport({ binary = locateAntigravity, access = () => ({}), open = openAntigravitySession, platform = process.platform, tableFiles } = {}) {
  const sessions = new Map()
  const interrupted = new Map()
  const live = new Set()
  const dispose = entry => {
    if (!entry || !live.has(entry)) return
    clearTimeout(entry.timer)
    if (sessions.get(entry.id) === entry) sessions.delete(entry.id)
    live.delete(entry)
    if (entry.reviewTurn?.ranTool && entry.pendingUserId && entry.id) interrupted.set(entry.id, entry.pendingUserId)
    entry.reviewTurn?.close()
    entry.lifetime.abort()
    return entry.cli?.close()
  }
  const run = async (model, context, options, output) => {
    const apiKey = options?.apiKey
    if (typeof apiKey !== 'string' || !apiKey) throw new Error('Antigravity requires a key added under Settings → PackyCode.')
    const request = currentRequest()
    const classifier = request?.purpose === 'auto-review'
    const history = classifier ? [] : conversationInput(context, request)
    const continuation = request.purpose ? undefined : geminiReviewContinuation(request.messages)
    const resultOfReview = continuation?.result
    const id = request.purpose ? undefined : request.sessionId
    const userId = history.findLast(item => item.role === 'user')?.id
    if (id && userId && interrupted.get(id) === userId) throw new Error('Antigravity may already have run a tool for this message. Send a new message to continue.')
    if (!continuation) interrupted.delete(id)
    const policy = request.purpose ? {} : access(request)
    const toolsEnabled = typeof policy.approve === 'function' && typeof request.cwd === 'string' && isAbsolute(request.cwd)
    const sandboxedTools = toolsEnabled && policy.sandboxedTools === true && !policy.plan
    // Callers that granted only sandboxed tools keep that scope.
    const skipPermissions = sandboxedTools && Boolean(id) && policy.skipPermissions === true && policy.approvalPolicy === 'never'
    const fingerprint = createHash('sha256').update(apiKey).digest('hex')
    const spec = ANTIGRAVITY_MODELS[model.id]
    const effort = options.reasoning ?? spec.defaultEffort
    const limit = spec.maxOutputTokens
    const maxOutputTokens = Number.isSafeInteger(options.maxTokens) && options.maxTokens > 0 ? Math.min(options.maxTokens, limit) : limit
    let entry = id === undefined ? undefined : sessions.get(id)
    if (entry?.busy) throw new Error('An Antigravity turn is already running in this session.')
    const review = toolsEnabled && !policy.plan && !sandboxedTools && request.reviewTool && policy.review?.valid() ? policy.review : undefined
    const incompatible = entry && (entry.cli?.ended || entry.key !== fingerprint || entry.model !== model.id || entry.cwd !== request.cwd
      || entry.toolsEnabled !== toolsEnabled || entry.sandboxedTools !== sandboxedTools || entry.skipPermissions !== skipPermissions
      || entry.maxOutputTokens !== maxOutputTokens)
    if (continuation) {
      if (!resultOfReview || !entry?.reviewTurn?.matches(resultOfReview.toolCallId) || entry.pendingUserId !== userId) {
        throw new Error('This Antigravity action has no matching live review. Send a new message to continue.')
      }
      if (incompatible || entry.reviewTurn.review !== review) {
        dispose(entry)
        throw new Error('Antigravity permissions, model, credential or workspace changed during review. Send a new message to continue.')
      }
    } else if (entry?.reviewTurn && entry.pendingUserId === userId) {
      // A retry of the original step can race the audited result for this prompt.
      if (incompatible || entry.reviewTurn.review !== review) dispose(entry)
      throw new Error('The Antigravity action is pending or may already have run. Send a new message to continue.')
    } else if (entry && (incompatible || entry.reviewTurn || !history.some(item => item.id === entry.lastId))) {
      dispose(entry)
      entry = undefined
    }
    const blocks = resultOfReview ? undefined : classifier ? reviewBlocks(request) : promptBlocks(history, entry?.lastId, request.purpose)
    if (!entry) {
      if (live.size >= MAX_SESSIONS) {
        const idle = [...live].find(candidate => !candidate.busy && !candidate.reviewTurn)
        if (!idle) throw new Error('All Antigravity CLI sessions are busy. Wait for a turn to finish.')
        dispose(idle)
      }
      entry = { id, key: fingerprint, model: model.id, cwd: request.cwd, toolsEnabled, sandboxedTools, skipPermissions, maxOutputTokens, lifetime: new AbortController() }
      live.add(entry)
      if (id !== undefined) sessions.set(id, entry)
    }
    clearTimeout(entry.timer)
    entry.busy = true
    const signal = options.signal ? AbortSignal.any([options.signal, entry.lifetime.signal]) : entry.lifetime.signal
    let toolStarted = false
    const markTool = () => { toolStarted = true; output.toolStarted() }
    try {
      entry.cli ??= await open({
        binary: await binary(), apiKey, model: model.id, effort, purpose: request.purpose, maxOutputTokens,
        cwd: request.cwd, toolsEnabled, sandboxedTools, skipPermissions, signal,
      })
      signal.throwIfAborted()
      output.start()
      const files = !resultOfReview && platform === 'win32' && sandboxedTools && typeof tableFiles === 'function'
        ? await geminiTableContext(request.messages, (queries, deadline) => tableFiles(request, queries, deadline), signal, apiKey) : undefined
      signal.throwIfAborted()
      entry.pendingUserId = userId
      if (review) {
        entry.reviewTurn ??= startReviewedTurn({
          cli: entry.cli, blocks, policy, effort, cwd: request.cwd,
          signal: entry.lifetime.signal, cancel: () => dispose(entry),
        })
        const complete = await entry.reviewTurn.deliver(output, signal, resultOfReview)
        if (complete) {
          entry.lastId = userId
          entry.reviewTurn.close()
          entry.reviewTurn = undefined
        }
        return
      }
      const result = await entry.cli.prompt(files ? [files, ...blocks] : blocks, {
        ...policy, effort, signal,
        update(event) {
          if (sandboxedTools && (event?.sessionUpdate === 'tool_call' || event?.sessionUpdate === 'tool_call_update')) markTool()
          output.update(event)
        },
        permissionDecision(allowed, call) {
          if (allowed) markTool()
          else output.denied(policy.approvalPolicy, platform === 'win32' && sandboxedTools && policy.approvalPolicy === 'never' && terminalCommand(call))
        },
      })
      output.done(result)
      entry.lastId = userId
    } catch (error) {
      // The host's idle watchdog can retry outside this stream. Never execute an
      // interrupted action a second time for the very same durable user input.
      if (entry.reviewTurn?.ranTool) markTool()
      if (toolStarted && id && userId && live.has(entry)) interrupted.set(id, userId)
      dispose(entry)
      throw error
    } finally {
      entry.busy = false
      if (!entry.reviewTurn) entry.pendingUserId = undefined
      if (id === undefined || (!entry.lastId && !entry.reviewTurn) || entry.lifetime.signal.aborted) dispose(entry)
      else if (!entry.reviewTurn) {
        // A CLI waiting for DSH approval still belongs to the active turn.
        entry.timer = setTimeout(() => dispose(entry), IDLE_MS)
        entry.timer.unref()
      }
    }
  }
  return {
    stream(model, context, options) {
      const stream = createAssistantMessageEventStream()
      const output = outputEvents(stream, model, options?.apiKey)
      void run(model, context, options ?? {}, output).catch(error => output.error(error, options?.signal))
      return stream
    },
    closeSession(id, { keepInterrupted = false } = {}) {
      const key = String(id)
      const closed = dispose(sessions.get(key))
      if (!keepInterrupted) interrupted.delete(key)
      return closed
    },
    endReviewTurn(id) {
      const entry = sessions.get(String(id))
      if (entry?.reviewTurn && !entry.reviewTurn.finished) return dispose(entry)
    },
    permissionsChanged(id) {
      const key = String(id)
      const entry = sessions.get(key)
      if (entry?.reviewTurn) return dispose(entry)
      if (!entry?.sandboxedTools) return
      // A submitted sandboxed command may already have run when permission is revoked.
      if (entry.pendingUserId) interrupted.set(key, entry.pendingUserId)
      return dispose(entry)
    },
    close() {
      const closing = Promise.all([...live].map(dispose))
      interrupted.clear()
      return closing
    },
  }
}
