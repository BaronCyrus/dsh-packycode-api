/** PackyCode GPT chat on the local Codex agent. One native thread per live DSH session. */
import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai'

import { checkpointKey, conversationInput, isCliTurnSource, promptBlocks, resumeIndex, textOf } from './cli-input.js'
import { readReviewSections } from './auto-review.js'
import { planAnswer } from './claude-cli-transport.js'
import { CODEX_CALL_PREFIX, CODEX_TOOL } from './codex-agent.js'
import { locateCodex, MAX_CODEX_STREAM_RETRIES, openCodexSession } from './codex-app-server.js'
import { codexFailureFacts, codexFailureReason } from './codex-recovery.js'
import { codexCauseMessage } from './codex-failure-copy.js'
import { codexImageReferences, codexImageTool } from './codex-images.js'
import { codexOutput, createCodexUsageMeter, startCodexTurn } from './codex-turn.js'
import { PROVIDER } from './constants.js'
import { IMAGE_TOOL_NAME } from './images.js'
import { currentRequest } from './request-context.js'

const EXPIRED = 'Codex CLI 上一项操作已结束或会话设置已更改。请检查工作区后发送新消息。 / The pending Codex step expired. Check the workspace and send a new message.'
const INTERRUPTED = 'Codex CLI 可能已执行工具，已停止自动重试。请检查工作区后继续。 / Codex may already have executed a tool. Check the workspace before continuing.'
const COMPLETED = 'Codex CLI 已完成工具操作，后续响应中断。已停止自动重试，请先检查工作区。 / A Codex action already completed. Check the workspace before continuing.'
const RETAINED = '原线程已保留，可发新消息继续。 / Send a new message to continue on this thread.'
const PLAN_PREFIX = 'codex_plan_'
const RESUME = 'Continue the unfinished task. First check the current workspace and prior results. Do not repeat actions that have already taken effect.'
const STEER_UNKNOWN = 'Codex CLI 未确认补充消息，已停止自动重发。请检查工作区后再继续。 / Codex did not confirm the additional input. Check the workspace before continuing.'
// DSH backs off for up to ten seconds. Bound the lifetime of an unattended
// CLI if the host declines to retry or never requests the next stream.
const IDLE_RETRY_WAIT_MS = 30_000

const retry = message => message.role === 'user' && message.source?.kind === 'retry' && message.content.length === 0

/** A stale tool receipt must never start another model request on either transport. */
export function codexContinuation(messages) {
  const last = messages?.findLast(message => message.role === 'tool' || message.role === 'assistant'
    || retry(message) || (message.role === 'user' && isCliTurnSource(message.source?.kind)))
  if (last?.role === 'tool' && (last.toolCallId?.startsWith(CODEX_CALL_PREFIX) || last.toolCallId?.startsWith(PLAN_PREFIX))) return last
}

function matchesReceipt(message, ticket) {
  return message?.role === 'tool' && message.source?.kind === 'tool' && message.toolCallId === ticket
}

// For a rejected delivery only, check the receipt hidden by the new
// checkpoint as if it were still visible. This view is never sent to Codex.
function deliveryHistory(messages, policy) {
  if (!policy.compactedReceipt || messages.some(m => m.role === 'tool' || m.role === 'assistant')) return messages
  const index = messages.findLastIndex(m => m.role === 'user' && m.source?.kind === 'compact-checkpoint')
  if (index < 0) return messages
  const receipt = policy.compactedReceipt(messages[index])
  return receipt ? messages.toSpliced(index + 1, 0, receipt) : messages
}

function compactedBefore(messages, history, boundary, previous) {
  const checkpoint = messages.findLastIndex(m => m.role === 'user' && m.source?.kind === 'compact-checkpoint')
  return checkpoint >= 0 && checkpoint < boundary && checkpointKey(history) !== previous
}

/** A failed turn can outlive the user message compacted out by DSH. Only
 * an explicit follow-up after the same receipt may use that live thread. */
function followUpIndex(entry, messages, history, boundary) {
  const saved = entry.retainedReceipt
  if (!saved) return resumeIndex(history, entry.lastUser, entry.checkpoints)
  const receipt = messages[boundary]
  if (!matchesReceipt(receipt, saved.ticket) || receipt.id !== saved.id || receipt.isError !== false
    || checkpointKey(history) !== entry.checkpoints) return -1
  const tail = new Set(messages.slice(boundary + 1).filter(m => m.role === 'user').map(m => m.id))
  const first = history.findIndex(m => m.role === 'user' && tail.has(m.id))
  if (first < 0) throw new Error(INTERRUPTED)
  return first - 1
}

/** DSH appends a tool result and any admitted steering messages in the same
 * step. Accept only the receipt of this turn, then send only the new input. */
function additionalInput(entry, messages, history, boundary, ticket) {
  const result = messages[boundary]
  if (ticket) {
    if (!matchesReceipt(result, ticket)) throw new Error(EXPIRED)
  } else if (!entry.waitingForInput || result?.role === 'tool') throw new Error(EXPIRED)

  // Only a new checkpoint before the receipt or pause can replace the
  // initiating user message. The live CLI already knows that prefix.
  const anchor = history.findLastIndex(m => m.role === 'user' && m.id === entry.pendingUser)
  if (anchor < 0) {
    if (!entry.pendingUser || !compactedBefore(messages, history, boundary, entry.checkpoints)) throw new Error(EXPIRED)
    if (!ticket && (result.role !== 'assistant' || result.source?.provider !== PROVIDER || result.source.model !== entry.model)) throw new Error(EXPIRED)
  }
  const admitted = new Set(messages.slice(boundary + 1).filter(m => m.role === 'user').map(m => m.id))
  return history.slice(anchor + 1).filter(m => m.role === 'user' && admitted.has(m.id))
}

/** Describe the foreground turn without retaining any message, path or native id. */
function threadOrigin(entry, history, messages) {
  if (entry.cli) return 'continued'
  if (history.some(m => m.role === 'summary')) return 'checkpoint'
  if (!history.some(m => m.role === 'assistant')) return history.length > 1 ? 'multiple-inputs' : 'fresh'
  const mixed = messages.some(m => m.role === 'assistant' && m.source?.kind === 'model'
    && (m.source.provider !== PROVIDER || m.source.model !== entry.model))
  return mixed ? 'cross-model' : 'history'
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
  // A checkpoint can force a new CLI thread even for an identical step.
  // Keep the completed input id until DSH ends the turn, across CLI disposal.
  const completedToolInputs = new Map()
  const plans = new Map()
  const live = new Set()
  const cleanups = new Set()
  let opened = 0, continued = 0
  // Keep only a bounded host-local projection. Each public report is scoped to its session.
  const incidents = []
  const latestUsage = new Map()
  function usageMeter(id, model) {
    if (!id) return createCodexUsageMeter()
    return createCodexUsageMeter((last, total, cliContextWindow) => {
      // Only foreground samples, never titles or compaction. Do not store
      // whole CLI events, tool content, transcript text or native ids.
      latestUsage.delete(id)
      latestUsage.set(id, {
        time: new Date().toISOString(), model: model.id, contextWindow: model.contextWindow,
        ...(cliContextWindow ? { cliContextWindow } : {}),
        ...(last ? { lastRequestInputTokens: last.input + last.cacheRead + last.cacheWrite,
          lastRequestCachedInputTokens: last.cacheRead, lastRequestOutputTokens: last.output } : {}),
        ...(total ? { threadInputTokens: total.input + total.cacheRead + total.cacheWrite,
          threadCachedInputTokens: total.cacheRead, threadOutputTokens: total.output } : {}),
      })
      if (latestUsage.size > 128) latestUsage.delete(latestUsage.keys().next().value)
    })
  }
  function record(entry, facts, retry, extra) {
    if (!entry.session || (!extra && !facts.policy && facts.status !== 403 && !entry.turn?.ranTool && !entry.hadReceipt)) return
    const turn = entry.turn
    const event = {
      time: new Date().toISOString(), model: entry.model, purpose: entry.purpose, groups: entry.groups,
      transport: 'app-server', reasoningEffort: entry.effort, serviceTier: entry.serviceTier,
      ...(entry.threadOrigin ? { threadOrigin: entry.threadOrigin } : {}),
      ...(entry.version ? { cliVersion: entry.version } : {}),
      ...(facts.requestId ? { requestId: facts.requestId } : {}),
      ...(facts.status ? { status: facts.status } : {}),
      kind: facts.policy ? 'client-policy' : facts.testMessage ? 'test-message' : facts.planAccess ? 'plan-access'
        : facts.status === 403 ? 'forbidden' : 'transport',
      stage: !turn ? 'startup' : turn.completedAction || entry.hadReceipt ? 'after-tool' : turn.ranTool ? 'tool-started' : 'before-tool',
      ...(turn?.toolCount ? { toolCount: turn.toolCount } : {}),
      retry, ...extra,
    }
    incidents.push({ session: entry.session, event })
    if (incidents.length > 128) incidents.shift()
    return event
  }
  function observers(entry) {
    // These references cover one native prompt, including an empty-input continuation.
    // Never retain a session, a message or a CLI identifier in the public event.
    const retries = []
    let steering, attempts = 0
    function settle(outcome) {
      for (const event of retries) event.outcome = outcome
      retries.length = 0
    }
    return {
      observeFailure(facts, reason) {
        const incident = record(entry, facts, false, attempts ? { attempts } : undefined)
        if (incident && (entry.turn?.ranTool || entry.hadReceipt)) Object.assign(incident, reason)
        observeFailure?.(facts)
        return incident
      },
      observeRetry(facts, retrySource) {
        const event = record(entry, facts, true, { retrySource, attempt: ++attempts, outcome: 'pending' })
        if (event) retries.push(event)
        if (retries.length > 128) retries.shift()
      },
      observeSteering(counts) {
        steering ??= record(entry, {}, false, { kind: 'steering' })
        if (steering) Object.assign(steering, counts)
      },
      // A later model request in this turn can still fail after the CLI has
      // already recovered and requested another tool.
      observeRecovery() { settle('recovered') },
      finishPrompt(outcome) {
        settle(outcome)
        attempts = 0
        steering = undefined
      },
    }
  }
  function dispose(entry) {
    if (!entry || !live.delete(entry)) return
    clearTimeout(entry.timer)
    if (entry.idle) {
      entry.idle.release()
      entry.idle.event.outcome = 'cancelled'
      entry.idle = undefined
    }
    if (entry.id && sessions.get(entry.id) === entry) sessions.delete(entry.id)
    if (entry.id && entry.pendingUser && (entry.turn?.ranTool || entry.hadReceipt || entry.steered)) interrupted.set(entry.id, entry.pendingUser)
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
    const streamRetries = id && !policy.plan ? Math.min(request.codexRetries ?? MAX_CODEX_STREAM_RETRIES, MAX_CODEX_STREAM_RETRIES) : 0
    const tools = !!(id && request.hasTools && policy.respond && request.cwd && isAbsolute(request.cwd))
    const imageTool = tools && !policy.plan ? codexImageTool(request.imageParameters) : undefined
    const images = imageTool ? codexImageReferences(request.messages) : undefined
    const sandbox = tools ? policy.sandbox : 'read-only'
    const effort = effortFor(options, request)
    const serviceTier = !request.purpose && options.serviceTier === 'priority' ? 'priority' : 'default'
    const review = request.purpose === 'auto-review'
    // Receipts are intermediate DSH steps inside one native turn. Codex
    // already has their commands, outputs and the subsequent final answer.
    const messages = (images?.messages ?? request.messages).filter(m => m.role !== 'assistant'
      || !m.content.some(b => b.type === 'tool-call' && (b.name === CODEX_TOOL || b.name === IMAGE_TOOL_NAME) && b.id?.startsWith(CODEX_CALL_PREFIX)))
      // A DSH continuation is an explicit, identified empty user message.
      // Preserve its id so it cannot be confused with replaying an old step.
      .map(m => id && retry(m) ? { ...m, source: { kind: 'user' }, content: [{ type: 'text', text: RESUME }] } : m)
    const history = review ? [] : conversationInput(context, { ...request, messages }, 'Codex CLI')
    const user = history.findLast(m => m.role === 'user')?.id
    const result = id && codexContinuation(request.messages)
    const planResult = result?.toolCallId?.startsWith(PLAN_PREFIX)
    const stoppedAt = id && interrupted.get(id)
    if (user && stoppedAt === user) throw new Error(INTERRUPTED)
    const groups = (groupsFor?.(apiKey) ?? []).filter(group => group === 'codex' || group === 'codex-sale').sort()
    const owner = JSON.stringify([createHash('sha256').update(apiKey).digest('hex'), model.id, tools ? request.cwd : undefined])
    const identity = JSON.stringify([
      owner, groups, tools, sandbox, policy.plan, policy.preset, policy.policy, !!imageTool,
    ])
    let entry = id ? sessions.get(id) : undefined
    if (entry?.busy) throw new Error('This Codex session is already busy.')
    // A rejected stop leaves no assistant message. The retry must still refer
    // to the exact receipt, even if DSH has since admitted more user input.
    const saved = entry?.undelivered
    const steps = saved ? deliveryHistory(request.messages, policy) : request.messages
    const boundary = steps.findLastIndex(m => m.role === 'tool' || m.role === 'assistant')
    const receipt = steps[boundary]
    // Only the DSH reader timed out. A single retry may drain the original
    // producer, including events it queued during backoff. Never repost input.
    const idle = entry?.idle
    if (idle) {
      idle.release()
      entry.idle = undefined
      if (!entry.turn || entry.cli.ended || !streamRetries || !policy.receipt || !request.codexTool
        || entry.identity !== identity || entry.contextWindow !== model.contextWindow || entry.revision !== revision?.()
        || !matchesReceipt(result, idle.ticket) || result.id !== idle.receipt || result.isError !== false
        || user !== idle.user || checkpointKey(history) !== idle.checkpoints) {
        idle.event.outcome = 'failed'
        dispose(entry)
        throw new Error(EXPIRED)
      }
    }
    if (saved) {
      entry.undelivered = undefined
      const sameStep = saved.steering ? entry.turn && entry.waitingForInput : !user || user === saved.user
      if (!sameStep || entry.identity !== identity || entry.contextWindow !== model.contextWindow || entry.revision !== revision?.()
        || !matchesReceipt(receipt, saved.ticket) || receipt.id !== saved.receipt
        || !compactedBefore(steps, history, boundary, saved.checkpoints)) {
        dispose(entry)
        throw new Error(EXPIRED)
      }
      if (!saved.steering) {
        options.signal?.throwIfAborted()
        dispose(entry)
        output.start()
        output.delta('text', saved.text)
        output.done()
        return
      }
    }
    if (!entry?.turn && user && completedToolInputs.get(id) === user) throw new Error(EXPIRED)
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
    const continuation = !!entry?.turn
    const resume = entry && !continuation ? followUpIndex(entry, request.messages, history, boundary) : -1
    // A native turn can span several DSH calls. Apply a window change at
    // the next user turn, never halfway through displaying its tool receipts.
    if (entry && (entry.identity !== identity || (!continuation && (entry.cli?.ended || resume < 0
      || entry.contextWindow !== model.contextWindow || entry.revision !== revision?.() || entry.streamRetries !== streamRetries)))) {
      dispose(entry)
      entry = undefined
    }
    if ((continuation && !entry) || (!continuation && result && !planResult)) throw new Error(EXPIRED)
    if (!entry && stoppedAt) {
      // A cold restart must quote the prior request as history. Otherwise
      // promptBlocks would concatenate it with a new "continue" instruction.
      const index = history.findLastIndex(m => m.role === 'user' && m.id === stoppedAt)
      if (index >= 0) history.splice(index + 1, 0, {
        role: 'assistant', text: 'Previous run interrupted. Tools may already have changed the workspace. Verify their effects before continuing.',
      })
    }
    // A rejected steering pause keeps the live turn. Reuse the receipt only
    // for this step's input boundary, never issue another tool call for it.
    const ticket = entry?.ticket ?? saved?.ticket ?? idle?.ticket
    const additions = idle ? [] : continuation ? additionalInput(entry, steps, history, boundary, ticket) : undefined
    const blocks = additions ? additions.flatMap(m => m.blocks) : review ? reviewInput(request)
      : promptBlocks(history, request.purpose, entry?.lastUser, entry ? resume : -1, 'Codex CLI')
    if (!entry) {
      if (images?.generated.length) blocks.unshift({ type: 'text', text: 'Previous PackyCode image handles, oldest first: ' + images.generated.join(', ') })
      if (live.size >= 8) {
        const unused = [...live].find(item => !item.busy && !item.turn)
        if (!unused) throw new Error('All Codex CLI sessions are in use.')
        dispose(unused)
      }
      entry = {
        id, identity, controller: new AbortController(), session: request.sessionId, model: model.id, contextWindow: model.contextWindow,
        meter: usageMeter(id, model), streamRetries,
        purpose: request.purpose ?? 'chat', groups,
      }
      live.add(entry)
      if (id) sessions.set(id, entry)
    }
    clearTimeout(entry.timer)
    entry.busy = true
    const signal = entry.controller.signal
    const cancel = () => dispose(entry)
    const stopStep = () => {
      const reason = options.signal.reason
      const delivery = request.codexDelivery
      const turn = entry.turn
      if (reason?.code !== 'LLM_STREAM_IDLE_TIMEOUT' || !delivery || delivery.callerSignal?.aborted
        || !turn || !(turn.ranTool || entry.hadReceipt)) return cancel()

      const safe = !idle && streamRetries && entry.streamRetries && !entry.cli.ended && entry.receiptSucceeded
        && !turn.pendingAction && !turn.awaitingDecision && !entry.steering && !entry.late
        && (!entry.steered || entry.cli.steeringConfirmed)
        && ticket && result?.id && matchesReceipt(result, ticket) && result.isError === false
      const partial = safe ? output.pause() : undefined
      const event = record(entry, {}, !!partial, {
        kind: 'idle-timeout', timeoutMs: reason.timeoutMs, activity: turn.lastActivity, nativeIdleMs: turn.nativeIdleMs,
        pendingAction: turn.pendingAction, awaitingDecision: turn.awaitingDecision,
        outcome: partial ? 'pending' : 'failed',
      })
      if (!partial) {
        delivery.terminalIdle = true
        return cancel()
      }
      const caller = delivery.callerSignal
      entry.idle = {
        ticket, receipt: result.id, user, checkpoints: checkpointKey(history), partial, event,
        release: () => caller?.removeEventListener('abort', cancel),
      }
      caller?.addEventListener('abort', cancel, { once: true })
      entry.timer = setTimeout(cancel, IDLE_RETRY_WAIT_MS)
      entry.timer.unref()
      turn.detachReader()
    }
    function saveOnOverflow(outcome) {
      if (!request.codexDelivery || !ticket || !receipt?.id || receipt.toolCallId !== ticket) return
      const step = { ticket, receipt: receipt.id, user, checkpoints: checkpointKey(history), ...outcome }
      request.codexDelivery.onOverflow = () => { entry.undelivered = step }
    }
    options.signal?.addEventListener('abort', stopStep, { once: true })
    try {
      options.signal?.throwIfAborted()
      // Capture the effective native turn, including the title override. A
      // receipt is a continuation, so later menu edits must not relabel it.
      if (!continuation) {
        entry.effort = effort
        entry.serviceTier = serviceTier
        if (id) entry.threadOrigin = threadOrigin(entry, history, messages)
      }
      if (!entry.cli) {
        const startup = options.signal ? AbortSignal.any([signal, options.signal]) : signal
        const located = await binary()
        entry.version = located?.version
        entry.revision = revision?.()
        startup.throwIfAborted()
        entry.opening = open({
          binary: located?.path ?? located, apiKey, model: model.id, contextWindow: model.contextWindow, effort,
          streamRetries, imageTool,
          serviceTier, cwd: tools ? request.cwd : undefined, tools, sandbox, signal: startup, ...observers(entry),
        }, launch)
        entry.cli = await entry.opening
        entry.opening = undefined
        if (startup.aborted) { await entry.cli.close(); startup.throwIfAborted() }
        opened++
      } else if (!continuation) continued++
      output.start()
      if (idle) {
        output.usage(idle.partial.usage)
        output.delta('text', idle.partial.text)
      }
      const start = (input, lateCount) => startCodexTurn({
        cli: entry.cli, blocks: input, access: policy, signal, apiKey, lateCount, imageTool,
        mayContinue: id && entry.streamRetries > 0 && (source => {
          if (source === 'continuation' && entry.hadReceipt) return false
          if (signal.aborted || entry.revision !== revision?.()) return false
          if (entry.groups.length && !groupsFor?.(apiKey)?.some(group => entry.groups.includes(group))) return false
          const current = access(request)
          return current.sandbox === policy.sandbox && current.preset === policy.preset
            && current.policy === policy.policy && current.plan === policy.plan
        }),
        effort: entry.effort, serviceTier: entry.serviceTier, dispose: cancel, meter: entry.meter,
      })
      if (!continuation) {
        entry.retainedReceipt = undefined
        entry.pendingUser = user
        entry.checkpoints = checkpointKey(history)
        entry.turn = start(blocks)
      } else {
        entry.waitingForInput = false
        entry.ticket = undefined
        // additionalInput already matched this DSH result to the pending
        // ticket. Complete the original app-server request exactly once.
        if (entry.turn.waitingForImage) entry.receiptSucceeded = entry.turn.finishImage(receipt, context)
        if (blocks.length) {
          // A completed turn may still have buffered tool receipts. Drain
          // those before sending late input once on the same native thread.
          entry.pendingUser = user
          entry.steered = true
          entry.steering = true
          if (entry.late || !await entry.cli.steer(blocks, additions.length)) {
            (entry.late ??= []).push(...additions)
          }
          entry.steering = false
        }
      }
      let delivered
      for (;;) {
        delivered = await entry.turn.deliver(output, options.signal, images)
        if (delivered.ticket) {
          entry.ticket = delivered.ticket.id
          entry.receiptSucceeded = delivered.succeeded
          entry.hadReceipt = true
          output.call(delivered.ticket)
          return
        }
        if (delivered.steering) {
          entry.waitingForInput = true
          saveOnOverflow({ steering: true })
          output.yieldForInput()
          return
        }
        if (!entry.late) break
        signal.throwIfAborted()
        output.separateReply()
        entry.threadOrigin = 'continued'
        entry.turn = start(entry.late.flatMap(m => m.blocks), entry.late.length)
        entry.late = undefined
        continued++
      }
      if (delivered.plan && policy.plan && request.exitPlanTool) {
        const plan = delivered.plan.trim()
        const ticket = PLAN_PREFIX + randomUUID()
        plans.set(id, { id: ticket, user, owner, text: plan })
        output.call({ id: ticket, name: 'exit_plan_mode', args: { plan: plan.startsWith('#') ? plan : '# Plan\n\n' + plan } })
      } else {
        if (delivered.plan) output.delta('text', delivered.plan)
        const text = output.done(entry.hadReceipt)
        if (id && entry.hadReceipt && entry.pendingUser) completedToolInputs.set(id, entry.pendingUser)
        if (text.length <= 4_194_304) saveOnOverflow({ text })
      }
      // A follow-up can itself fail before its first tool. Only a successful
      // turn supersedes the boundary protecting the earlier actions.
      if (id) interrupted.delete(id)
      entry.lastUser = user
      entry.steered = false
      entry.hadReceipt = false
      entry.pendingUser = entry.ticket = entry.turn = undefined
    } catch (error) {
      if (entry.idle) throw error
      if (idle) idle.event.outcome = options.signal?.aborted && !request.codexDelivery.terminalIdle ? 'cancelled' : 'failed'
      const ran = entry.turn?.ranTool || entry.hadReceipt
      const unknown = entry.steering || entry.late || error?.codexSteerUnknown
      // Only an explicit follow-up can use these native results. Preserve them
      // even if the gateway rejects that follow-up before its first tool.
      const completed = entry.turn?.completedAction && !entry.turn.pendingAction && !entry.turn.awaitingDecision
      const previousResults = !ran && stoppedAt && entry.lastUser === stoppedAt
      const keepHistory = error?.codexRefusal ? error.codexClientPolicy : ran
      const compacted = entry.pendingUser !== user && ticket && result?.id && result.isError === false
        && matchesReceipt(result, ticket) && compactedBefore(request.messages, history, boundary, entry.checkpoints)
      const canResume = !!(keepHistory && (completed || previousResults) && error?.codexTurnFailed
        && !entry.cli.ended && !signal.aborted
        && entry.revision === revision?.() && id && entry.pendingUser && (user === entry.pendingUser || compacted) && !unknown)
      if (ran && !signal.aborted && !options.signal?.aborted) {
        // A process exit may arrive without a native error frame at all.
        const incident = error?.codexIncident ?? record(entry, codexFailureFacts(error, apiKey), false, codexFailureReason(error, apiKey))
        if (incident) {
          if (error?.codexInterrupted && incident.cause === 'unknown') incident.cause = 'interrupted'
          Object.assign(incident, {
            turnStatus: error?.codexTurnFailed ? 'failed' : error?.codexInterrupted ? 'interrupted' : 'stopped',
            threadRetained: canResume, pendingAction: entry.turn?.pendingAction, awaitingDecision: entry.turn?.awaitingDecision,
            activity: entry.turn?.lastActivity,
          })
          if (request.codexDelivery) {
            const cause = codexCauseMessage(incident, !error?.codexRefusal)
            request.codexDelivery.postToolReason = incident.status === 403 && entry.turn?.imageSaved
              ? '图片已保存，请先查看聊天中的图片卡片，避免重复扣费。' + cause + ' · Image saved. Check the card before requesting another'
              : cause
          }
        }
      }
      if (canResume) {
        interrupted.set(id, entry.pendingUser)
        entry.lastUser = entry.pendingUser
        entry.checkpoints = checkpointKey(history)
        if (compacted) entry.retainedReceipt = { ticket, id: result.id }
        entry.pendingUser = entry.ticket = undefined
        entry.waitingForInput = false
      } else dispose(entry)
      if (unknown) {
        if (id && user) interrupted.set(id, user)
        throw new Error((error?.codexRefusal ? error.message + ' ' : '') + STEER_UNKNOWN)
      }
      if (ran || canResume) {
        entry.turn = undefined
        entry.steered = false
        entry.hadReceipt = false
        throw new Error([error?.codexRefusal && error.message, ran && (completed ? COMPLETED : INTERRUPTED), canResume && RETAINED]
          .filter(Boolean).join(' '))
      }
      throw error
    } finally {
      options.signal?.removeEventListener('abort', stopStep)
      if (idle?.event.outcome === 'pending') idle.event.outcome = 'recovered'
      entry.busy = false
      // An outstanding receipt is active work, even while a slow host
      // compaction runs. endTurn/closeSession still cancel unfinished work.
      if (!id || signal.aborted || (!user && !entry.turn && !ticket)) dispose(entry)
      else if (!entry.turn) {
        entry.timer = setTimeout(cancel, 5 * 60_000)
        entry.timer.unref()
      }
    }
  }
  return {
    hasPendingTurn: id => !!sessions.get(String(id))?.turn,
    wakeForSteering(id) { sessions.get(String(id))?.turn?.wakeForSteering() },
    stats: () => ({ live: live.size, opened, continued }),
    events: sessionId => incidents.filter(item => item.session === sessionId).slice(-10).map(item => structuredClone(item.event)),
    usage: sessionId => structuredClone(latestUsage.get(sessionId)),
    stream(model, context, options) {
      const stream = createAssistantMessageEventStream()
      const output = codexOutput(stream, model, options?.apiKey)
      void run(model, context, options ?? {}, output).catch(error => output.error(error, options?.signal?.aborted))
      return stream
    },
    endTurn(id) {
      plans.delete(String(id))
      completedToolInputs.delete(String(id))
      const entry = sessions.get(String(id))
      if (entry) entry.undelivered = undefined
      if (entry && (entry.turn || entry.busy || !entry.lastUser)) return dispose(entry)
    },
    closeSession(id, forget = false) {
      const session = String(id)
      if (!forget) return dispose(sessions.get(session))
      // Titles and other one-shot requests belong to the session but do not
      // occupy its reusable chat slot. Dispose them only when the session ends.
      const closed = [...live].filter(entry => entry.session === session).map(dispose)
      interrupted.delete(session)
      completedToolInputs.delete(session)
      plans.delete(session)
      return Promise.all(closed)
    },
    async close() {
      for (const entry of live) dispose(entry)
      interrupted.clear()
      completedToolInputs.clear()
      plans.clear()
      incidents.length = 0
      latestUsage.clear()
      await Promise.all([...cleanups])
    },
  }
}
