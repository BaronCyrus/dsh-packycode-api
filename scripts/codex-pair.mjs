/** Script-only measurements at the stdio boundary of two unmodified official Codex processes. */
import { spawn } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { isDeepStrictEqual } from 'node:util'
import { codexConfiguration, codexEnvironment, codexFailureFacts } from '../src/codex-app-server.js'

/**
 * Compare in memory. Only booleans, counters and durations leave the pair.
 * Never persist prompts, stdout, environment, paths, IDs or their digests.
 */
export function createServerPair({ key, binary, cwd, model, contextWindow, prompts }) {
  const salt = randomBytes(32)
  const digest = value => createHmac('sha256', salt).update(JSON.stringify(value)).digest('hex')
  const samples = []
  function measure(report) {
    const frames = []
    const facts = { processes: 0, threads: 0, turns: 0, commands: 0, approvals: 0, replies: 0, retries: 0,
      launch: true, credential: true, environment: true, config: true, inputs: true, thread: true }
    report.cli = facts
    const sample = { frames }
    samples.push(sample)
    return function launch(program, args, options) {
      const home = options.cwd
      const wrapper = binary.endsWith('.js')
      const expected = codexEnvironment(home, binary, key)
      if (wrapper) expected.ELECTRON_RUN_AS_NODE = '1'
      const expectedArgs = ['app-server', '--listen', 'stdio://']
      if (wrapper) expectedArgs.unshift(binary)
      facts.processes++
      facts.launch &&= program === (wrapper ? process.execPath : binary) && isDeepStrictEqual(args, expectedArgs)
        && options.windowsHide === true && options.detached === (process.platform !== 'win32')
        && isDeepStrictEqual(options.stdio, ['pipe', 'pipe', 'ignore']) && home === options.env.CODEX_HOME
      facts.credential &&= options.env.DSH_CODEX_PROVIDER_TOKEN === key
      facts.environment &&= isDeepStrictEqual(options.env, expected)
      facts.config &&= readFileSync(join(home, 'config.toml'), 'utf8') === codexConfiguration({ model, contextWindow, tools: true }, cwd, expected)
      if (!facts.credential || !facts.environment || !facts.config || !facts.launch) throw new Error('Unexpected Codex launch configuration.')
      const child = spawn(program, args, options)
      let threadId, threadRequest, turnId, turnRequest, previousEnd, started
      const write = child.stdin.write
      // Codex's stdio adapter writes a complete JSON line in each call. Forward the original bytes.
      child.stdin.write = function (chunk, ...rest) {
        const result = write.call(this, chunk, ...rest)
        try {
          const frame = JSON.parse(chunk.toString())
          if (!frame.method) { facts.replies++; return result }
          if (frame.method === 'thread/start') {
            threadRequest = frame.id
            facts.threads++
          }
          if (frame.method === 'turn/start') {
            const { params } = frame
            turnRequest = frame.id
            turnId = undefined
            facts.inputs &&= isDeepStrictEqual(params.input, [{ type: 'text', text: prompts[facts.turns] }])
            facts.thread &&= !!threadId && params.threadId === threadId
            // Compare the shape of generated identifiers, not per-run UUIDs.
            if (typeof params.clientUserMessageId === 'string' && params.clientUserMessageId) params.clientUserMessageId = '<message>'
            params.threadId = '<thread>'
            started = performance.now()
            if (previousEnd !== undefined) facts.betweenMs = Math.round(started - previousEnd)
            facts.turns++
          }
          frames.push(digest(frame))
        } catch { facts.parseError = true }
        return result
      }
      createInterface({ input: child.stdout }).on('line', line => {
        try {
          const { method, id, params, result } = JSON.parse(line)
          if (threadRequest !== undefined && id === threadRequest && result?.thread?.id) {
            threadId = result.thread.id
            const { model, modelProvider, reasoningEffort, serviceTier, sandbox, approvalPolicy, approvalsReviewer, cwd, thread } = result
            sample.settings = digest({ model, modelProvider, reasoningEffort, serviceTier, sandbox, approvalPolicy, approvalsReviewer, cwd, ephemeral: thread.ephemeral })
          }
          if (turnRequest !== undefined && id === turnRequest && result?.turn?.id) turnId = result.turn.id
          if (!threadId || params?.threadId !== threadId || !turnId
            || (method === 'turn/completed' ? params.turn?.id : params.turnId) !== turnId) return
          if (id !== undefined && method) facts.approvals++
          if (method === 'error' && params.willRetry) {
            facts.retries++
            // A recovered error is not a terminal refusal. Keep its category without the body.
            const { status, policy } = codexFailureFacts(params.error, key)
            if (facts.retries <= 8) (facts.retryEvents ??= []).push({ turn: facts.turns, status, policy })
          }
          if (method === 'item/started' && params.item?.type === 'commandExecution') facts.commands++
          if (method === 'turn/completed') {
            previousEnd = performance.now()
            if (started !== undefined) (facts.turnMs ??= []).push(Math.round(previousEnd - started))
          }
        } catch { facts.parseError = true }
      })
      return child
    }
  }
  function compare() {
    if (samples.length !== 2) throw new Error('Expected two measured Codex sessions.')
    const [a, b] = samples
    const common = Math.min(a.frames.length, b.frames.length)
    return {
      common, prefixEqual: common > 0 && a.frames.slice(0, common).every((part, i) => part === b.frames[i]),
      sameLength: a.frames.length === b.frames.length,
      settingsEqual: !!a.settings && a.settings === b.settings,
    }
  }
  return { measure, compare }
}
