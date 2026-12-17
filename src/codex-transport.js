/** PackyCode GPT chat on the local Codex agent. One native thread per live DSH session. */
import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai'

import { checkpointKey, conversationInput, isCliTurnSource, promptBlocks, resumeIndex, textOf } from './cli-input.js'
import { readReviewSections } from './auto-review.js'
import { planAnswer } from './claude-cli-transport.js'
import { CODEX_CALL_PREFIX, CODEX_TOOL } from './codex-agent.js'
import { locateCodex, openCodexSession } from './codex-app-server.js'
import { codexOutput, startCodexTurn } from './codex-turn.js'
import { currentRequest } from './request-context.js'

const EXPIRED = 'Codex CLI 上一项操作已结束或会话设置已更改。请检查工作区后发送新消息。 / The pending Codex step expired. Check the workspace and send a new message.'
const INTERRUPTED = 'Codex CLI 可能已执行工具，已停止自动重试。请检查工作区后继续。 / Codex may already have executed a tool. Check the workspace before continuing.'
const PLAN_PREFIX = 'codex_plan_'

/** A stale tool receipt must never start another model request on either transport. */
export function codexContinuation(messages) {
  const last = messages?.findLast(message => message.role === 'tool' || message.role === 'assistant'
    || (message.role === 'user' && isCliTurnSource(message.source?.kind)))
  if (last?.role === 'tool' && (last.toolCallId?.startsWith(CODEX_CALL_PREFIX) || last.toolCallId?.startsWith(PLAN_PREFIX))) return last
}

function reviewInput(request) {
  if (!request.reviewSystem) throw new Error('Codex requires the official DSH review policy.')
  readReviewSections(request)
  return [{ type: 'text', text: request.reviewSystem + '\n\nEvaluate these DSH review records and reply only with the required JSON.\n'
    + JSON.stringify(request.messages.map(m => textOf(m.content))) }]
}

function effortFor(options, request) {
  const value = request.reasoningEffort ?? options.reasoning ?? 'medium'
  if (!['low', 'medium', 'high', 'xhigh', 'max'].includes(value)) throw new Error('Unsupported Codex reasoning effort.')
  return value
}

export function createCodexTransport({ binary = locateCodex, access = () => ({}), open = openCodexSession, observeFailure, launch, revision, groupsFor } = {}) {
  const sessions = new Map()
  const interrupted = new Map()
  const plans = new Map()
  const live = new Set()
  const cleanups = new Set()
  let opened = 0, continued = 0
  // Keep only a bounded host-local projection. Each public report is scoped to its session.
  const incidents = []
  function record(entry, facts, retry) {
    if (!entry.session || (!facts.policy && facts.status !== 403 && !retry)) return
    const turn = entry.turn
    incidents.push({ session: entry.session, event: {
      time: new Date().toISOString(), model: entry.model, purpose: entry.purpose, groups: entry.groups,
      transport: 'app-server', reasoningEffort: entry.effort, serviceTier: entry.serviceTier,
      ...(entry.version ? { cliVersion: entry.version } : {}),
      ...(facts.requestId ? { requestId: facts.requestId } : {}),
      ...(facts.status ? { status: facts.status } : {}),
      kind: facts.policy ? 'client-policy' : facts.testMessage ? 'test-message' : facts.planAccess ? 'plan-access'
        : facts.status === 403 ? 'forbidden' : 'transport',
      stage: !turn ? 'startup' : turn.completedAction ? 'after-tool' : turn.ranTool ? 'tool-started' : 'before-tool',
      retry,
    } })
    if (incidents.length > 128) incidents.shift()
  }
  function observers(entry) {
    return {
      observeFailure(facts) { record(entry, facts, false); observeFailure?.(facts) },
      observeRetry(facts) { record(entry, facts, true) },
    }
  }
  function dispose(entry) {
    if (!entry || !live.delete(entry)) return
    clearTimeout(entry.timer)
    if (entry.id && sessions.get(entry.id) === entry) sessions.delete(entry.id)
    if (entry.id && entry.pendingUser && entry.turn?.ranTool) interrupted.set(entry.id, entry.pendingUser)
    entry.controller.abort()
    // The process can already exist while initialize/thread/start is pending.
    // Wait for openCodexSession to finish its abort cleanup in that case.
    const closing = Promise.resolve(entry.cli ?? entry.opening).then(cli => cli?.close()).catch(() => {})
    cleanups.add(closing)
    void closing.finally(() => cleanups.delete(closing))
    return closing
  }
  async function run(model, context, options, output) {
    const request = currentRequest()
    const apiKey = options.apiKey
    if (!apiKey || !request?.messages) throw new Error('Codex CLI requires a DSH request and a stored PackyCode key.')
    const id = request.purpose ? undefined : request.sessionId
    const policy = id ? access(request) : {}
    const tools = !!(id && request.hasTools && policy.respond && request.cwd && isAbsolute(request.cwd))
    const sandbox = tools ? policy.sandbox : 'read-only'
    const effort = effortFor(options, request)
    const serviceTier = !request.purpose && options.serviceTier === 'priority' ? 'priority' : 'default'
    const review = request.purpose === 'auto-review'
    // Receipts are intermediate DSH steps inside one native turn. Codex
    // already has their commands, outputs and the subsequent final answer.
    const messages = request.messages.filter(m => m.role !== 'assistant'
      || !m.content.some(b => b.type === 'tool-call' && b.name === CODEX_TOOL && b.id?.startsWith(CODEX_CALL_PREFIX)))
    const history = review ? [] : conversationInput(context, { ...request, messages }, 'Codex CLI')
    const user = history.findLast(m => m.role === 'user')?.id
    const result = id && codexContinuation(request.messages)
    const planResult = result?.toolCallId?.startsWith(PLAN_PREFIX)
    const continuation = planResult ? undefined : result
    if (id && user && interrupted.get(id) === user) throw new Error(INTERRUPTED)
    const owner = JSON.stringify([createHash('sha256').update(apiKey).digest('hex'), model.id, tools ? request.cwd : undefined])
    const identity = JSON.stringify([
      owner, model.contextWindow, tools, sandbox, policy.plan, policy.preset, policy.policy,
    ])
    let entry = id ? sessions.get(id) : undefined
    if (entry?.busy) throw new Error('This Codex session is already busy.')
    if (planResult) {
      const plan = plans.get(id)
      if (!plan || plan.owner !== owner || plan.user !== user || plan.id !== result.toolCallId || result.source?.kind !== 'tool') throw new Error(EXPIRED)
      plans.delete(id)
      const decision = planAnswer({ content: result.content, is_error: result.isError })
      if (decision.approved && policy.plan) throw new Error('Codex is still in read-only plan mode.')
      if (!decision.approved && !policy.plan) throw new Error('The Codex plan was not approved. Send a new message to continue.')
      // Re-open with the newly effective sandbox. Never infer a grant from plan text.
      dispose(entry)
      entry = undefined
      history.push({ role: 'user', id: plan.id, blocks: [{ type: 'text', text:
        (decision.approved ? 'Implement the plan approved by the user in DSH.' : decision.message) + '\n' + plan.text,
      }] })
    }
    const resume = entry ? resumeIndex(history, entry.lastUser, entry.checkpoints) : -1
    if (entry && (entry.identity !== identity || entry.cli?.ended || (!continuation && (resume < 0 || entry.revision !== revision?.())))) {
      dispose(entry)
      entry = undefined
    }
    if (continuation) {
      if (!entry || entry.ticket !== continuation.toolCallId || entry.pendingUser !== user || !entry.turn) throw new Error(EXPIRED)
    } else if (entry?.turn || (id && user && interrupted.get(id) === user)) throw new Error(EXPIRED)
    const blocks = continuation ? undefined : review ? reviewInput(request)
      : promptBlocks(history, request.purpose, entry?.lastUser, entry ? resume : -1, 'Codex CLI')
    if (!entry) {
      if (live.size >= 8) {
        const idle = [...live].find(item => !item.busy && !item.turn)
        if (!idle) throw new Error('All Codex CLI sessions are in use.')
        dispose(idle)
      }
      entry = {
        id, identity, controller: new AbortController(), session: request.sessionId, model: model.id,
        purpose: request.purpose ?? 'chat',
        groups: (groupsFor?.(apiKey) ?? []).filter(group => group === 'codex' || group === 'codex-sale'),
      }
      live.add(entry)
      if (id) sessions.set(id, entry)
    }
    clearTimeout(entry.timer)
    entry.busy = true
    const signal = entry.controller.signal
    const cancel = () => dispose(entry)
    try {
      options.signal?.throwIfAborted()
      // Capture the effective native turn, including the title override. A
      // receipt is a continuation, so later menu edits must not relabel it.
      if (!continuation) {
        entry.effort = effort
        entry.serviceTier = serviceTier
      }
      if (!entry.cli) {
        const startup = options.signal ? AbortSignal.any([signal, options.signal]) : signal
        const located = await binary()
        entry.version = located?.version
        entry.revision = revision?.()
        startup.throwIfAborted()
        entry.opening = open({
          binary: located?.path ?? located, apiKey, model: model.id, contextWindow: model.contextWindow, effort,
          serviceTier, cwd: tools ? request.cwd : undefined, tools, sandbox, signal: startup, ...observers(entry),
        }, launch)
        entry.cli = await entry.opening
        entry.opening = undefined
        if (startup.aborted) { await entry.cli.close(); startup.throwIfAborted() }
        opened++
      } else if (!continuation) continued++
      output.start()
      if (!continuation) {
        if (id) interrupted.delete(id)
        entry.pendingUser = user
        entry.checkpoints = checkpointKey(history)
        entry.turn = startCodexTurn({ cli: entry.cli, blocks, access: policy, signal, apiKey, effort, serviceTier, dispose: cancel })
      }
      const result = await entry.turn.deliver(output, options.signal)
      if (result.ticket) {
        entry.ticket = result.ticket.id
        output.call(result.ticket)
        return
      }
      output.usage(result.usage, entry.usage)
      if (result.plan && policy.plan && request.exitPlanTool) {
        const plan = result.plan.trim()
        const ticket = PLAN_PREFIX + randomUUID()
        plans.set(id, { id: ticket, user, owner, text: plan })
        output.call({ id: ticket, name: 'exit_plan_mode', args: { plan: plan.startsWith('#') ? plan : '# Plan\n\n' + plan } })
      } else {
        if (result.plan) output.delta('text', result.plan)
        output.done()
      }
      entry.usage = result.usage ?? entry.usage
      entry.lastUser = user
      entry.pendingUser = entry.ticket = entry.turn = undefined
    } catch (error) {
      const ran = entry.turn?.ranTool
      dispose(entry)
      if (ran) {
        const refusal = error?.codexRefusal ? error.message + ' ' : ''
        const warning = entry.turn.completedAction
          ? 'Codex CLI 已完成工具操作，后续响应中断。已停止自动重试，请先检查工作区。 / A Codex action already completed. Check the workspace before continuing.'
          : INTERRUPTED
        throw new Error(refusal + warning)
      }
      throw error
    } finally {
      entry.busy = false
      if (!id || !user || signal.aborted) dispose(entry)
      else {
        entry.timer = setTimeout(cancel, 5 * 60_000)
        entry.timer.unref()
      }
    }
  }
  return {
    stats: () => ({ live: live.size, opened, continued }),
    events: sessionId => incidents.filter(item => item.session === sessionId).slice(-10).map(item => structuredClone(item.event)),
    stream(model, context, options) {
      const stream = createAssistantMessageEventStream()
      const output = codexOutput(stream, model, options?.apiKey)
      void run(model, context, options ?? {}, output).catch(error => output.error(error, options?.signal?.aborted))
      return stream
    },
    endTurn(id) {
      plans.delete(String(id))
      const entry = sessions.get(String(id))
      if (entry?.turn || entry?.busy) return dispose(entry)
    },
    closeSession(id, forget = false) {
      const session = String(id)
      if (!forget) return dispose(sessions.get(session))
      // Titles and other one-shot requests belong to the session but do not
      // occupy its reusable chat slot. Dispose them only when the session ends.
      const closed = [...live].filter(entry => entry.session === session).map(dispose)
      interrupted.delete(session)
      plans.delete(session)
      return Promise.all(closed)
    },
    async close() {
      for (const entry of live) dispose(entry)
      interrupted.clear()
      plans.clear()
      incidents.length = 0
      await Promise.all([...cleanups])
    },
  }
}
