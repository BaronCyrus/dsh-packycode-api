/** One live Codex turn can span several DSH steps when native tools are shown. */
import { randomUUID } from 'node:crypto'
import { createDeltaRedactor, redactSecrets } from './secret-redactor.js'
import { codexActivity, isCodexAction } from './codex-tool-presentation.js'
import { CODEX_CALL_PREFIX, CODEX_TOOL } from './codex-agent.js'
import { codexImageResult, imageFailure, isCodexImageCall } from './codex-images.js'
import { IMAGE_TOOL_NAME } from './images.js'
import { waitForSharedRequest } from './request.js'

const count = n => Number.isSafeInteger(n) && n >= 0
const PROGRESS_INTERVAL_MS = 10_000

/** Codex includes cache hits in inputTokens, and reasoning in outputTokens. */
function usageSample(raw) {
  if (!count(raw?.inputTokens) || !count(raw.outputTokens)) return
  const cacheRead = raw.cachedInputTokens ?? 0
  const cacheWrite = raw.cacheWriteInputTokens ?? 0
  if (!count(cacheRead) || !count(cacheWrite) || cacheRead + cacheWrite > raw.inputTokens) return
  const totalTokens = raw.inputTokens + raw.outputTokens
  if (!count(totalTokens)) return
  return { input: raw.inputTokens - cacheRead - cacheWrite, output: raw.outputTokens, cacheRead, cacheWrite, totalTokens }
}

/**
 * One thread can span many native turns, and one turn can span many model
 * requests. pi-ai interprets input + cacheRead as ONE context window on stop.
 * Keep the running counter separate for diagnostics and older total-only
 * events. Missing or invalid totals break the baseline until the next sample.
 */
export function createCodexUsageMeter(observe) {
  let previous = null
  return (report, afterTools) => {
    const total = usageSample(report?.total)
    const before = previous
    previous = total
    let last = usageSample(report?.last)
    // After tools, a total-only update can cover several calls. In that
    // case the context size is unknown. Never charge it all to the reply.
    if (report?.last == null && total && !afterTools) {
      if (before === null) last = total
      else if (before && Object.keys(total).every(field => total[field] >= before[field])) {
        last = Object.fromEntries(Object.keys(total).map(field => [field, total[field] - before[field]]))
      }
    }
    const effective = report?.modelContextWindow
    if (last || total) observe?.(last, total, count(effective) && effective > 0 ? effective : undefined)
    return last
  }
}

/** Project one DSH step. A tool receipt contains no executable callback or credentials. */
export function codexOutput(stream, model, apiKey) {
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
  const message = {
    role: 'assistant', api: model.api, model: model.id, provider: model.provider, timestamp: Date.now(),
    content: [], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost }, stopReason: 'stop',
  }
  const redactor = createDeltaRedactor([apiKey])
  const answer = () => message.content.filter(b => b.type === 'text').map(b => b.text).join('')
  let block, field
  const push = (type, data) => stream.push({ type, contentIndex: message.content.length - 1, ...data, partial: message })
  const append = delta => {
    if (!delta) return
    block[field] += delta
    push(field + '_delta', { delta })
  }
  const flush = (boundary = true) => {
    if (!block) return
    append(redactor.flush({ boundary }))
    push(field + '_end', { content: block[field] })
    block = undefined
  }
  const finish = reason => {
    message.stopReason = reason
    stream.push({ type: 'done', message, reason })
    stream.end(message)
  }
  return {
    start: () => stream.push({ type: 'start', partial: message }),
    delta(type, text) {
      if (!text) return
      if (block?.type !== type) {
        flush()
        field = type
        block = { type, [type]: '' }
        message.content.push(block)
        push(type + '_start')
      }
      append(redactor.write(text))
    },
    usage(sample) {
      message.usage = { ...sample, cost }
    },
    // DSH discards the failed attempt. Carry just its visible text and
    // usage into the new stream. Re-feed the held suffix through delta()
    // so a credential split across the timeout is still redacted together.
    pause() {
      const text = answer()
      if (text.length > 4_194_304) return
      return { text: text + (block?.type === 'text' ? redactor.flush() : ''), usage: message.usage }
    },
    call({ id, args, name = CODEX_TOOL }) {
      flush()
      const toolCall = { type: 'toolCall', id, name, arguments: {} }
      message.content.push(toolCall)
      push('toolcall_start')
      toolCall.arguments = args
      push('toolcall_delta', { delta: JSON.stringify(args) })
      push('toolcall_end', { toolCall })
      finish('toolUse')
    },
    /** End only the host step so its agent can claim pending next-step input. */
    yieldForInput() {
      if (!block && !message.content.length) this.delta('thinking', 'Codex CLI · 接收补充消息…')
      flush()
      finish('stop')
    },
    separateReply() {
      if (block?.type === 'text') this.delta('text', '\n\n')
    },
    done(hadReceipt = false) {
      flush(false)
      if (!message.content.some(b => b.type === 'text' && b.text.trim())) {
        if (!hadReceipt) throw new Error('Codex CLI completed without a final answer.')
        // A successful native turn can end directly after its last tool.
        // DSH needs a nonempty final step. Never report a failed turn as done.
        this.delta('text', 'Codex CLI 本轮已结束，未返回额外文字。请查看上方工具结果。')
        flush(false)
      }
      // A host overflow must recover exactly what this step displayed, including the notice.
      finish('stop')
      return answer()
    },
    error(error, aborted) {
      flush()
      message.errorMessage = redactSecrets(error?.message ?? 'Codex CLI failed.', [apiKey])
      message.stopReason = aborted ? 'aborted' : 'error'
      stream.push({ type: 'error', reason: message.stopReason, error: message })
      stream.end(message)
    },
  }
}

/** Only receive events for the already verified thread and turn. Never stream private reasoning. */
export function startCodexTurn({ cli, blocks, access, signal, apiKey, effort, serviceTier, dispose, meter, lateCount, mayContinue, imageTool }) {
  const items = new Map()
  const streamed = new Set()
  const receiptIds = new Set()
  let toolCount = 0
  const imageCalls = new Set()
  let pendingImage, imageFailed = false, imageSaved = false
  const clean = text => redactSecrets(text, [apiKey])
  const queue = []
  let bytes = 0, wake, ranTool = false, completedAction = false, plan, prompts = 0
  let lastProgress = Date.now(), lastActivity, lastActivityAt, totalTokens = 0
  let readerTimedOut = false
  const notify = () => { wake?.(); wake = undefined }
  signal.addEventListener('abort', notify, { once: true })
  function emit(event) {
    if (signal.aborted) return
    bytes += event.text?.length ?? 0
    if (queue.length >= 8192 || bytes > 4_194_304) { dispose(); return }
    queue.push(event)
    notify()
  }
  function activity(kind) {
    lastActivity = kind
    lastActivityAt = Date.now()
  }
  // Only activity from this native turn can refresh DSH's idle watchdog.
  // Coalesce high-volume deltas and never project reasoning or raw output.
  function progress(kind) {
    activity(kind)
    if (!access.receipt || lastActivityAt - lastProgress < PROGRESS_INTERVAL_MS) return
    lastProgress = lastActivityAt
    emit({ type: 'thinking', text: '\nCodex CLI · ' + (kind === 'retry' ? '正在重试请求…' : '正在处理…') + '\n' })
  }
  function onEvent(method, params) {
    const { item, itemId, delta } = params
    if (method === 'item/reasoning/textDelta' || method === 'item/reasoning/summaryTextDelta') {
      if (delta) progress('reasoning')
    } else if (method === 'item/commandExecution/outputDelta' || method === 'item/fileChange/outputDelta') {
      if (delta) progress('tool-output')
    } else if (method === 'item/mcpToolCall/progress' && params.message) progress('tool-output')
    else if (method === 'item/plan/delta' && delta) progress('plan')
    if ((method === 'item/started' || method === 'item/completed') && item.type === 'reasoning') progress('reasoning')
    if (method === 'thread/tokenUsage/updated') {
      // Preserve event order even when several receipts and the final
      // answer are already buffered before DSH asks for its next step.
      const sample = meter(params.tokenUsage, ranTool)
      if (sample) emit({ type: 'usage', sample })
      const total = params.tokenUsage?.total?.totalTokens
      if (count(total) && total > totalTokens) {
        totalTokens = total
        progress('usage')
      }
      return
    }
    if (method === 'item/started') {
      if (isCodexAction(item.type)) {
        ranTool = true
        activity('tool-started')
        emit({ type: 'thinking', text: '\nCodex CLI · ' + codexActivity(item, clean).args.detail + '\n' })
      }
      items.set(item.id, item)
    }
    if (method === 'item/agentMessage/delta') {
      streamed.add(itemId)
      const commentary = items.get(itemId)?.phase === 'commentary'
      activity(commentary ? 'commentary' : 'reply')
      emit({ type: commentary ? 'thinking' : 'text', text: delta })
    }
    if (method === 'item/fileChange/patchUpdated' && items.get(itemId)?.type === 'fileChange' && Array.isArray(params.changes)) {
      items.set(itemId, { ...items.get(itemId), changes: params.changes })
      progress('tool-output')
    }
    if (method === 'item/completed') {
      items.delete(item.id)
      if (item.type === 'agentMessage' && !streamed.has(item.id)) {
        activity(item.phase === 'commentary' ? 'commentary' : 'reply')
        emit({ type: item.phase === 'commentary' ? 'thinking' : 'text', text: item.text })
      }
      if (item.type === 'plan' && item.text) plan = clean(item.text)
      if (isCodexAction(item.type)) {
        ranTool = true
        const receiptId = JSON.stringify([params.turnId, item.id])
        if (item.id && receiptIds.has(receiptId)) return
        if (item.id) receiptIds.add(receiptId)
        // An item without an ID still produces a receipt and cannot be deduplicated.
        toolCount++
        activity('receipt')
        const succeeded = item.status === 'completed' && (item.type !== 'commandExecution' || item.exitCode === 0)
        if (succeeded) completedAction = true
        if (access.receipt) emit({ type: 'receipt', succeeded, ...codexActivity(item, clean) })
      }
    }
  }
  void cli.prompt(blocks, {
    signal, effort, serviceTier, plan: access.plan, lateCount,
    // The original CLI may finish its own validated network retry. Once
    // detached, the plugin must never start an empty-input continuation.
    mayContinue: mayContinue && (source => (source === 'cli' || (!ranTool && !readerTimedOut)) && mayContinue(source)),
    // A terminal item list may be the only evidence of an action. Protect
    // the input without constructing or executing a tool receipt from it.
    onToolActivity: () => { ranTool = true },
    notify: onEvent, onRetry: () => progress('retry'),
    async respond(method, params) {
      const item = items.get(params.itemId)
      const raw = JSON.stringify(item ?? {})
      if (raw !== clean(raw)) return
      prompts++
      try {
        if (method === 'item/tool/call') {
          if (!isCodexImageCall(imageTool, params) || signal.aborted
            || typeof params.callId !== 'string' || !params.callId || imageCalls.has(params.callId)) return
          imageCalls.add(params.callId)
          // Pause this RPC for an ordinary DSH tool step. Never initiate a
          // paid operation from an item notification or a replayed call.
          const wait = Promise.withResolvers()
          emit({ type: 'image', args: params.arguments, resolve: wait.resolve })
          return await waitForSharedRequest(wait.promise, signal)
        }
        const answer = await access.respond?.(method, params, signal, item)
        if (answer?.decision === 'accept' || Object.keys(answer?.permissions ?? {}).length) ranTool = true
        return answer
      } finally { prompts-- }
    },
  }).then(() => emit({ type: 'done' }), error => emit({ type: 'error', error }))
  return {
    wakeForSteering: notify,
    detachReader() { readerTimedOut = true; notify() },
    get ranTool() { return ranTool },
    get pendingAction() { return !!pendingImage || [...items.values()].some(item => isCodexAction(item.type)) },
    get awaitingDecision() { return prompts > 0 },
    get lastActivity() { return lastActivity },
    get nativeIdleMs() { return lastActivityAt === undefined ? undefined : Math.max(0, Date.now() - lastActivityAt) },
    get completedAction() { return completedAction },
    get toolCount() { return toolCount },
    get imageSaved() { return imageSaved },
    get waitingForImage() { return !!pendingImage },
    finishImage(receipt, context) {
      if (receipt.source.callId !== pendingImage.id) throw new Error('Mismatched Codex image result.')
      const result = codexImageResult(receipt, context)
      if (result.success) {
        completedAction = true
        imageSaved = true
      } else imageFailed = true
      pendingImage.resolve(result)
      pendingImage = undefined
      return result.success
    },
    async deliver(output, stepSignal, images) {
      for (;;) {
        signal.throwIfAborted()
        stepSignal?.throwIfAborted()
        const event = queue.shift()
        if (!event && access.hasSteering?.()) return { steering: true }
        if (!event) { await new Promise(resolve => { wake = resolve }); continue }
        bytes -= event.text?.length ?? 0
        if (event.type === 'usage') {
          output.usage(event.sample)
          continue
        }
        if (event.type === 'image') {
          const args = !imageFailed && images.resolve(event.args, imageTool.inputSchema)
          if (!args) {
            event.resolve(imageFailure(!imageFailed))
            imageFailed = true
            continue
          }
          const id = CODEX_CALL_PREFIX + randomUUID()
          pendingImage = { id, resolve: event.resolve }
          ranTool = true
          toolCount++
          activity('receipt')
          lastProgress = Date.now()
          return { ticket: { id, name: IMAGE_TOOL_NAME, args } }
        }
        if (event.type === 'receipt') {
          lastProgress = Date.now()
          return { ticket: access.receipt(event.args, event.text, event.meta), succeeded: event.succeeded }
        }
        if (event.type === 'done' || event.type === 'error') {
          signal.removeEventListener('abort', notify)
          if (event.type === 'error') throw event.error
          return { plan }
        }
        lastProgress = Date.now()
        output.delta(event.type, event.text)
      }
    },
  }
}
