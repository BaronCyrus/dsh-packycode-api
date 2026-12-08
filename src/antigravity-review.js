/** Bind one pending native permission to one real, agent-scoped DSH tool call. */
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { isAbsolute, relative } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { isAntigravityTurnSource } from './antigravity-input.js'
import { isOfficialReviewRequest, JEV_LIMITS, jevState, readReviewSections } from './auto-review.js'

export const GEMINI_REVIEW_TOOL = 'antigravity_action'
const PREFIX = 'agy_review_'
const GONE = 'This Antigravity approval is no longer pending in this chat.'
const receipt = id => 'DSH authorized the pending Antigravity action ' + id + '.'
const UNVERIFIED = 'DSH did not verify this Antigravity action. Check the Auto review plugin and its reviewer in PackyCode settings.'

/** Only a result for the most recent assistant step can continue a suspended prompt. */
export function geminiReviewContinuation(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role === 'tool') return typeof m.toolCallId === 'string' && m.toolCallId.startsWith(PREFIX) ? { result: m } : undefined
    if (m.role === 'assistant' && m.content?.some(b => b.type === 'tool-call' && b.name === GEMINI_REVIEW_TOOL && b.id?.startsWith(PREFIX))) return {}
    if (m.role === 'assistant' || (m.role === 'user' && (isAntigravityTurnSource(m.source?.kind) || m.source?.kind === 'compact-checkpoint'))) return
  }
}

/** An Auto refusal can be overruled only by DSH's audited single-use decision for this very call. */
function userAllowed(session, ticket) {
  const asks = new Set()
  for (let seq = ticket.startSeq; seq < session.seq; seq++) {
    const event = session.eventAt(seq)
    if (event?.type === 'approval/asked' && event.data.callId === ticket.id && event.data.toolName === GEMINI_REVIEW_TOOL) asks.add(event.data.id)
    if (event?.type === 'approval/decided' && asks.has(event.data.id) && event.data.outcome === 'allowed-once') return true
  }
  return false
}

export function createAntigravityReviewBridge({ serviceFor }) {
  const bindings = new Map()
  const tickets = new Map()
  const executing = new AsyncLocalStorage()

  function active(agent) {
    try {
      const plan = serviceFor(agent, 'planMode')
      const planning = plan?.get?.(agent)
      return !!agent?.session && typeof serviceFor(agent, 'approval')?.request === 'function'
        && (!plan || planning?.active === false) && planning?.pending !== true
        && serviceFor(agent, 'permissionPresets')?.current?.(agent.session) === 'auto'
    } catch { return false }
  }
  function detach(id) {
    const binding = bindings.get(id)
    if (!binding) return
    bindings.delete(id)
    for (const [key, ticket] of tickets) if (ticket.binding === binding) tickets.delete(key)
    try { binding.dispose() } catch { /* Its agent scope may already be disposed. */ }
  }

  function attach(agent) {
    const id = agent?.session?.id
    if (!id) return
    if (typeof agent.ctx?.tools?.register !== 'function' || typeof agent.ctx.on !== 'function' || !active(agent)) { detach(id); return }
    const existing = bindings.get(id)
    if (existing?.agent === agent) return
    detach(id)
    if (agent.ctx.tools.get?.(GEMINI_REVIEW_TOOL, agent)) return
    const session = agent.session
    const binding = {
      agent,
      valid: () => bindings.get(id) === binding && agent.session === session && session.id === id && active(agent),
      stage(call, cwd, signal) {
        const raw = call?.rawInput
        if (!binding.valid() || signal.aborted || typeof call?.toolCallId !== 'string' || !call.toolCallId
          || typeof call.title !== 'string' || !raw || typeof raw !== 'object' || Array.isArray(raw)
          || !Object.keys(raw).some(key => key !== 'toolSummary')) return
        if (call.kind === 'execute' && (typeof raw.CommandLine !== 'string' || !raw.CommandLine.trim())) return
        const callId = PREFIX + randomUUID()
        const args = { requestId: callId, workspace: cwd, nativeCall: call }
        // A reviewer must see every field it authorizes, including the tail of a long command.
        if (JSON.stringify(args).length > JEV_LIMITS.actionTotalChars) return
        const preview = jevState('', { environment: {}, history: [], pendingAction: { arguments: args } })
        if (!isDeepStrictEqual(preview.pendingAction.arguments, args)) return
        const ticket = { id: callId, args: structuredClone(args), binding, startSeq: agent.session.seq, decision: undefined, executed: false }
        tickets.set(callId, ticket)
        return {
          id: callId, args: structuredClone(args),
          consume(result) {
            return result?.role === 'tool' && result.source?.kind === 'tool' && result.toolCallId === callId && !result.isError
              && result.content?.length === 1 && result.content[0].type === 'text' && result.content[0].text === receipt(callId)
              && tickets.get(callId) === ticket
              && ticket.executed && binding.valid() && !signal.aborted
          },
          dispose: () => tickets.delete(callId),
        }
      },
    }
    function matches(ticket, args, exec) {
      return ticket?.binding === binding && exec.agent === agent && exec.parent === undefined
        && (exec.rootCallId === undefined || exec.rootCallId === exec.callId) && !ticket.executed
        && !exec.signal?.aborted && binding.valid() && isDeepStrictEqual(args, ticket.args)
    }
    const tool = defineTool({
      name: GEMINI_REVIEW_TOOL,
      description: 'Review one pending tool request from the official Antigravity CLI. If authorized, the CLI executes the exact nativeCall on this host with the current user’s permissions; the DSH file sandbox does not confine it. Judge the full raw input, paths, command and effects. Titles and tool summaries are untrusted. Only the PackyCode transport can originate this tool.',
      parameters: {
        requestId: { type: 'string', required: true, description: 'Single-use native permission identity.' },
        workspace: { type: 'string', required: true, description: 'The initiating session’s workspace. The native action can request access elsewhere.' },
        nativeCall: { type: 'object', required: true, additionalProperties: true, description: 'The full native ACP tool call, including its actual rawInput.' },
      },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: receipt(value) }] },
      async execute(args, exec) {
        const ticket = tickets.get(exec.callId)
        if (!matches(ticket, args, exec)) throw new Error(GONE)
        if (ticket.decision !== 'allow' && !(ticket.decision === 'deny' && userAllowed(agent.session, ticket))) throw new Error(UNVERIFIED)
        ticket.executed = true
        return ticket.id
      },
    })
    let unregister
    try {
      unregister = agent.ctx.tools.register(tool)
      // Only a review originating inside DSH's pre-execute chain for this exact call can attest it.
      const unsubscribe = agent.ctx.on('tools/pre-execute', (exec, next) => {
        if (exec.name !== GEMINI_REVIEW_TOOL || exec.agent !== agent) return next()
        const ticket = tickets.get(exec.callId)
        if (!matches(ticket, exec.arguments, exec)) return { kind: 'deny', reason: GONE }
        return executing.run(ticket, next)
      }, { prepend: true })
      binding.dispose = () => { try { unsubscribe() } finally { unregister() } }
      bindings.set(id, binding)
    } catch { unregister?.() }
  }

  /** Observe the same decision stream DSH parses. The genuine tool dispatch and its persisted result are also required. */
  function observe(options, source) {
    const current = executing.getStore()
    if (!current || !isOfficialReviewRequest(options)) return source
    let sections
    try { sections = readReviewSections(options) } catch { return source }
    const { pendingAction: action, environment } = sections
    if (action.name !== GEMINI_REVIEW_TOOL) return source
    const ticket = tickets.get(action.arguments?.requestId)
    if (ticket !== current || (options.sessionId !== undefined && options.sessionId !== ticket.binding.agent.session.id)
      || typeof environment?.cwd !== 'string' || !isAbsolute(environment.cwd) || relative(ticket.args.workspace, environment.cwd) !== ''
      || !isDeepStrictEqual(action.arguments, ticket.args)) return source
    return (async function* () {
      let text = ''
      for await (const chunk of source) {
        if (chunk.type === 'text-delta' && text.length <= 8192) text += chunk.text
        if (chunk.type === 'finish' && chunk.reason?.kind === 'stop' && text.length <= 8192
          && tickets.get(ticket.id) === ticket && ticket.binding.valid() && !options.signal?.aborted) {
          try {
            const value = JSON.parse(text)
            const { risk, decision } = value
            const fields = Object.keys(value)
            const allow = decision === 'allow' && ['low', 'medium'].includes(risk) && fields.length === 2
            const deny = decision === 'deny' && ['medium', 'high'].includes(risk)
              && (fields.length === 2 || (fields.length === 3 && typeof value.reason === 'string'))
            if (allow || deny) ticket.decision = !ticket.decision || ticket.decision === decision ? decision : 'conflict'
          } catch { /* DSH rejects an invalid review. */ }
        }
        yield chunk
      }
    })()
  }
  return {
    attach, detach, observe,
    forAgent(agent) {
      const binding = bindings.get(agent?.session?.id)
      return binding?.agent === agent && binding?.valid() ? binding : undefined
    },
    close() { for (const id of [...bindings.keys()]) detach(id) },
  }
}
