/** Official DSH review gate, actual host tool dispatcher and audit, with a controllable reviewer/UI. */
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { apply as installReview } from '@deepseek-ai/dsh-experimental-auto-review'
import { BlockAssembler, createUserMessage, createToolResultMessage } from '@deepseek-ai/dsh-llm'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import { antigravityAccess, createAntigravityTransport } from '../../src/antigravity-transport.js'
import { createAntigravityReviewBridge, GEMINI_REVIEW_TOOL } from '../../src/antigravity-review.js'
import { createAutoReviewController } from '../../src/auto-review-controller.js'
import { answerChunks, readReviewSections } from '../../src/auto-review.js'
import { createRouteAdapter } from '../../src/route.js'
import { createKeyChooser } from '../../src/key-chooser.js'
import { PackyCodeKeyRing } from '../../src/key-ring.js'

const toolsRequire = createRequire(createRequire(import.meta.url).resolve('@deepseek-ai/dsh-tools'))
const { ApprovalService } = await import(pathToFileURL(toolsRequire.resolve('@deepseek-ai/dsh-user-approval')))

export async function reviewFixture({ cwd, binary, open, key = 'sk-fixture-agy-only', decide, manual, reviewerStream,
  reviewerModel = 'deepseek-flash', sessionId = 'gemini-reviewed-chat', observe = true, installGate = true, groups,
  ring: suppliedRing, installOfficial = installReview, transportFactory = createAntigravityTransport, adapterFactory = createRouteAdapter } = {}) {
  const ctx = new Context()
  const events = []
  const model = 'gemini-4-neon'
  const session = {
    id: sessionId, header: { cwd }, get seq() { return events.length }, eventAt: i => events[i],
    append(type, data) { const event = { type, data, seq: events.length }; events.push(event); return event },
    snapshotEvents: () => events, isOwnSeq: () => true,
    get surface() { return { nodes: events.filter(e => e.type === 'user/message' || e.type === 'assistant/message').map(e => e.seq) } },
    requestHeader: () => ({ config: { provider: 'packycode', model }, tools: schema() }),
  }
  let preset = 'auto', plan = false
  const agent = { session }
  const seen = { reviews: [], manual: 0, results: [] }
  const approval = Object.create(ApprovalService.prototype)
  Object.defineProperty(approval, 'ctx', { value: ctx })
  Object.defineProperty(approval, 'config', { value: { policy: 'ask' } })
  const presets = { current: () => preset, registerAuto: () => () => {} }
  const services = { approval, permissionPresets: presets, planMode: { get: () => ({ active: plan }) } }
  const serviceFor = (_, name) => services[name]
  const bridge = createAntigravityReviewBridge({ serviceFor })
  ctx.provide('systemPrompt', { tools() {}, section() {}, getSectionOrder: () => 1 })
  ctx.provide('agents', { currentInitiator: () => agent })
  ctx.provide('approval', approval)
  const runtime = new ToolRuntime(ctx, { mode: 'native' })
  agent.ctx = { tools: runtime, on: (name, listener, options) => ctx.on(name, listener, options) }
  const controller = createAutoReviewController({
    jev: { async review(_policy, sections, signal) { seen.reviews.push(sections.pendingAction); return decide(sections.pendingAction, signal) } },
    readPreference: () => ({ autoReviewModel: reviewerModel }), observe: observe ? bridge.observe : undefined,
    stream: async function* (options) {
      const action = readReviewSections(options).pendingAction
      seen.reviews.push(action)
      if (reviewerStream) { yield* reviewerStream(options); return }
      const decision = await decide(action, options.signal)
      yield* answerChunks(JSON.stringify(decision))
    },
  })
  const sessionReviewer = options => {
    if (reviewerModel !== 'session') throw Error('Unexpected session-model review')
    seen.reviews.push(readReviewSections(options).pendingAction)
    return prepared.stream(options)
  }
  if (installGate) installOfficial({
    permissionPresets: presets, approval, workingDirectory: { ensure: async () => cwd },
    effect: gen => { for (const disposer of gen()) void disposer },
    on: (name, fn, options) => ctx.on(name, fn, options),
    llm: { stream: options => controller.listener(options, () => sessionReviewer(options)) },
  })
  ctx.on('approval/request', req => { seen.manual++; return manual?.(req) ?? 'rejected' })
  bridge.attach(agent)
  function schema() {
    const def = runtime.get(GEMINI_REVIEW_TOOL, agent)
    return def ? [{ name: def.name, description: def.description, parameters: def.parameters }] : []
  }
  const policy = () => ({ ...antigravityAccess(agent, session.id, serviceFor), review: bridge.forAgent(agent) })
  const transport = transportFactory({ binary: () => binary, open, access: policy })
  let record
  const ring = suppliedRing ?? new PackyCodeKeyRing({ readRecord: async () => record, modifyRecord: async (_, update) => (record = await update(record)) })
  if (!suppliedRing) await ring.add(key, 'test')
  const keys = createKeyChooser({ ring, groups: groups ?? { hasReading: () => true, read: async () => {}, covers: () => true, groupsOf: () => ['gemini'] } })
  const adapter = adapterFactory({ ring, keys, antigravity: transport, resolveWorkingDirectory: () => cwd })
  const prepared = await adapter.prepareCall('packycode', model)
  const messages = []
  let turn = 0, step = 0
  function start(text, recall) {
    turn++; step = 0
    session.append('permission/preset', { preset })
    session.append('approval/policy', { policy: 'ask' })
    session.append('turn/start', { turn })
    const message = createUserMessage({ source: { kind: 'user', rpcId: 'fixture' }, content: [{ type: 'text', text }] })
    messages.push(message)
    session.append('user/message', message)
    if (recall) { messages.push(recall); session.append('user/message', recall) }
  }
  async function modelStep(signal = AbortSignal.timeout(15000), options = {}) {
    session.append('step/start', { turn, step: ++step })
    const builder = new BlockAssembler()
    for await (const chunk of prepared.stream({ provider: 'packycode', model, reasoningEffort: 'high', maxTokens: 2048,
      sessionId, tools: schema(), messages, signal, ...options })) builder.push(chunk)
    const message = builder.message({ kind: 'model', provider: 'packycode', model, replayState: builder.replayState })
    messages.push(message)
    session.append('assistant/message', { turn, step, message })
    return { finish: builder.finish, blocks: builder.blocks(), call: builder.blocks().find(b => b.type === 'tool-call') }
  }
  async function runTool(call, signal = AbortSignal.timeout(15000)) {
    const data = { turn, step, callId: call.id, name: call.name, arguments: call.arguments }
    session.append('tool/call', data)
    const result = await runtime.execute({ callId: call.id, name: call.name, arguments: JSON.parse(call.arguments), agent, signal })
    seen.results.push(result)
    const message = createToolResultMessage({ callId: call.id, content: result.content, isError: result.isError })
    messages.push(message)
    session.append('tool/result', { ...data, message })
    session.append('step/end', { turn, step })
    return result
  }
  function end() {
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
    transport.endReviewTurn(sessionId)
  }
  return { ctx, agent, bridge, transport, runtime, prepared, schema, messages, session, seen, start, modelStep, runTool, end,
    async close() { await transport.close(); bridge.close(); await ctx.fiber.dispose() },
    setPreset(value) { preset=value; transport.endReviewTurn(sessionId) },
    setPlan(value) { plan=value; transport.endReviewTurn(sessionId) },
  }
}
