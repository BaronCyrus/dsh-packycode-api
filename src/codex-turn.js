/** One live Codex turn can span several DSH steps when native tools are shown. */
import { createDeltaRedactor, redactSecrets } from './secret-redactor.js'
import { codexActivity } from './codex-tool-presentation.js'
import { CODEX_TOOL } from './codex-agent.js'

const ACTIONS = new Set(['commandExecution', 'fileChange', 'webSearch', 'imageView', 'mcpToolCall'])

/** Project one DSH step. A tool receipt contains no executable callback or credentials. */
export function codexOutput(stream, model, apiKey) {
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
  const message = {
    role: 'assistant', api: model.api, model: model.id, provider: model.provider, timestamp: Date.now(),
    content: [], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost }, stopReason: 'stop',
  }
  const redactor = createDeltaRedactor([apiKey])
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
    usage(total, previous) {
      if (!total) return
      const count = name => Math.max(0, (total[name] ?? 0) - (previous?.[name] ?? 0))
      const cacheRead = count('cachedInputTokens')
      const cacheWrite = count('cacheWriteInputTokens')
      message.usage = {
        input: Math.max(0, count('inputTokens') - cacheRead - cacheWrite), output: count('outputTokens'),
        cacheRead, cacheWrite, totalTokens: count('totalTokens'), cost,
      }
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
      finish('stop')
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
export function startCodexTurn({ cli, blocks, access, signal, apiKey, effort, serviceTier, dispose }) {
  const items = new Map()
  const streamed = new Set()
  const clean = text => redactSecrets(text, [apiKey])
  const queue = []
  let bytes = 0, wake, ranTool = false, completedAction = false, plan, usage
  const notify = () => { wake?.(); wake = undefined }
  signal.addEventListener('abort', notify, { once: true })
  function emit(event) {
    if (signal.aborted) return
    bytes += event.text?.length ?? 0
    if (queue.length >= 8192 || bytes > 4_194_304) { dispose(); return }
    queue.push(event)
    notify()
  }
  function onEvent(method, params) {
    const { item, itemId, delta } = params
    if (method === 'thread/tokenUsage/updated') usage = params.tokenUsage?.total
    if (method === 'item/started') {
      if (ACTIONS.has(item.type)) {
        ranTool = true
        emit({ type: 'thinking', text: '\nCodex CLI · ' + codexActivity(item, clean).args.detail + '\n' })
      }
      items.set(item.id, item)
    }
    if (method === 'item/agentMessage/delta') {
      streamed.add(itemId)
      emit({ type: items.get(itemId)?.phase === 'commentary' ? 'thinking' : 'text', text: delta })
    }
    if (method === 'item/fileChange/patchUpdated' && items.get(itemId)?.type === 'fileChange' && Array.isArray(params.changes)) {
      items.set(itemId, { ...items.get(itemId), changes: params.changes })
    }
    if (method === 'item/completed') {
      items.delete(item.id)
      if (item.type === 'agentMessage' && !streamed.has(item.id)) {
        emit({ type: item.phase === 'commentary' ? 'thinking' : 'text', text: item.text })
      }
      if (item.type === 'plan' && item.text) plan = clean(item.text)
      if (ACTIONS.has(item.type)) {
        ranTool = true
        if (item.status === 'completed' && (item.type !== 'commandExecution' || item.exitCode === 0)) completedAction = true
        if (access.receipt) emit({ type: 'receipt', ...codexActivity(item, clean) })
      }
    }
  }
  void cli.prompt(blocks, {
    signal, effort, serviceTier, plan: access.plan,
    notify: onEvent,
    async respond(method, params) {
      const item = items.get(params.itemId)
      const raw = JSON.stringify(item ?? {})
      if (raw !== clean(raw)) return
      const answer = await access.respond?.(method, params, signal, item)
      if (answer?.decision === 'accept' || Object.keys(answer?.permissions ?? {}).length) ranTool = true
      return answer
    },
  }).then(() => emit({ type: 'done' }), error => emit({ type: 'error', error }))
  return {
    wakeForSteering: notify,
    get ranTool() { return ranTool },
    get completedAction() { return completedAction },
    async deliver(output) {
      for (;;) {
        signal.throwIfAborted()
        const event = queue.shift()
        if (!event && access.hasSteering?.()) return { steering: true }
        if (!event) { await new Promise(resolve => { wake = resolve }); continue }
        bytes -= event.text?.length ?? 0
        if (event.type === 'receipt') return { ticket: access.receipt(event.args, event.text, event.meta) }
        if (event.type === 'error') throw event.error
        if (event.type === 'done') {
          signal.removeEventListener('abort', notify)
          return { usage, plan }
        }
        output.delta(event.type, event.text)
      }
    },
  }
}
