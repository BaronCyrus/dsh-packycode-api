/** One native ACP prompt can span several audited DSH model/tool steps. */
const GONE = 'The pending Antigravity review expired or was cancelled. Send a new message to continue.'

export function startReviewedTurn({ cli, blocks, policy, effort, cwd, signal, cancel }) {
  signal.throwIfAborted()
  const review = policy.review
  const events = []
  let wake, pending, closed = false, finished = false, ranTool = false
  let serial = Promise.resolve()
  let queuedChars = 0
  const characters = event => event.update?.content?.text?.length ?? event.update?.title?.length ?? 0
  const notify = () => { wake?.(); wake = undefined }
  const emit = event => {
    if (closed) return
    // A native peer waiting for its next DSH step must not grow an unbounded buffer.
    queuedChars += characters(event)
    if (events.length >= 512 || queuedChars > 1_048_576) { cancel(); return }
    events.push(event)
    notify()
  }
  function settle(allowed) {
    if (!pending) return
    const { ticket, decision } = pending
    pending = undefined
    ticket.dispose()
    if (allowed) ranTool = true
    decision.resolve(allowed)
  }
  function close() {
    if (closed) return
    closed = true
    settle(false)
    events.length = 0
    queuedChars = 0
    notify()
    signal.removeEventListener('abort', close)
  }
  signal.addEventListener('abort', close, { once: true })

  function finish(event) {
    // If the CLI stops waiting before DSH answers, release its suspended session.
    if (pending) cancel()
    else emit(event)
  }
  async function onePermission(call, redacted) {
    if (closed || signal.aborted || !review.valid()) return false
    const ticket = redacted ? undefined : review.stage(call, cwd, signal)
    if (!ticket) return policy.approve(call, signal)
    const decision = Promise.withResolvers()
    pending = { ticket, decision }
    emit({ kind: 'review', ticket })
    return decision.promise
  }
  void Promise.resolve().then(() => cli.prompt(blocks, {
    effort, plan: false, signal,
    update(update) {
      const { sessionUpdate, content, title } = update ?? {}
      if (sessionUpdate === 'tool_call' && typeof title === 'string') emit({ kind: 'update', update: { sessionUpdate, title } })
      if ((sessionUpdate === 'agent_message_chunk' || sessionUpdate === 'agent_thought_chunk') && content?.type === 'text' && typeof content.text === 'string') {
        emit({ kind: 'update', update: { sessionUpdate, content: { type: 'text', text: content.text } } })
      }
    },
    approve(call, _signal, redacted) {
      const next = serial.then(() => onePermission(call, redacted))
      serial = next.catch(() => false)
      return next
    },
    permissionDecision(allowed) {
      if (allowed) ranTool = true
      else emit({ kind: 'denied' })
    },
  })).then(result => finish({ kind: 'done', result }), error => finish({ kind: 'error', error }))

  return {
    review, close,
    get ranTool() { return ranTool },
    get finished() { return finished },
    matches(id) { return !!id && pending?.ticket.id === id },
    async deliver(output, stepSignal, result) {
      stepSignal.addEventListener('abort', cancel, { once: true })
      try {
        stepSignal.throwIfAborted()
        if (result) {
          if (!pending || pending.ticket.id !== result.toolCallId) throw new Error(GONE)
          settle(pending.ticket.consume(result))
        }
        while (!closed) {
          const event = events.shift()
          if (!event) { await new Promise(resolve => { wake = resolve }); continue }
          queuedChars -= characters(event)
          switch (event.kind) {
            case 'update': output.update(event.update); break
            case 'denied': output.denied(policy.approvalPolicy); break
            case 'review':
              if (pending?.ticket !== event.ticket) break
              output.reviewCall(event.ticket)
              return false
            case 'done':
              finished = true
              output.done(event.result)
              return true
            case 'error': throw event.error
          }
        }
        throw new Error(GONE)
      } finally { stepSignal.removeEventListener('abort', cancel) }
    },
  }
}
