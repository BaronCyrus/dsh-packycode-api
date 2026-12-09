import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import { BlockAssembler, createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'

import { locateAntigravity } from '../src/antigravity-binary.js'
import { isAntigravityModel } from '../src/antigravity-models.js'
import { createKeyChooser } from '../src/key-chooser.js'
import { antigravityAccess, createAntigravityTransport, createWindowsTerminalReview, revokesAntigravityAccess } from '../src/antigravity-transport.js'
import { PackyCodeKeyRing } from '../src/key-ring.js'
import { createRouteAdapter } from '../src/route.js'
import { createVisionFixture } from '../scripts/vision-fixture.mjs'
import { fakeCredentials } from './helpers.mjs'
import { dshTitleRequest } from './fixtures/dsh-session-title.mjs'

// Use the same DSH approval service the tool runtime uses. With policy never it
// records a rejection before dispatching to any UI answerer.
const toolsRequire = createRequire(createRequire(import.meta.url).resolve('@deepseek-ai/dsh-tools'))
const { ApprovalService } = await import(pathToFileURL(toolsRequire.resolve('@deepseek-ai/dsh-user-approval')))
const binary = fileURLToPath(new URL('fixtures/fake-agy.mjs', import.meta.url))
const model = 'gemini-4-carbon'
const key = 'sk-fixture-agy-only'
const user = (text, kind = 'user') => createUserMessage({ source: { kind }, content: [{ type: 'text', text }] })
const assistant = text => createAssistantMessage({ source: { provider: 'packycode', model }, content: [{ type: 'text', text }] })
const checkpoint = text => createUserMessage({ source: { kind: 'compact-checkpoint', compactionId: 'compact-1' }, content: [{ type: 'text', text }] })
// dsh-goal-round-driver puts the user-authored objective on one JSON-encoded line.
const goalRound = (objective, round = 1) => createUserMessage({
  source: { kind: 'goal', goalId: 'goal-1', revision: 1, round },
  content: [{ type: 'text', text: `<goal_round>\nObjective: ${JSON.stringify(objective)}\nRound: ${round}/5\n\nHost goal bookkeeping.\n</goal_round>` }],
})

async function route(t, { policy, locate = () => binary, groups = ['gemini'], modelId = model, platform, tableFiles } = {}) {
  const ring = new PackyCodeKeyRing(fakeCredentials())
  await ring.add('sk-fixture-other', 'other')
  await ring.add(key, 'Gemini key')
  const chosen = (await ring.secrets()).find(item => item.key === key)
  const keys = createKeyChooser({ ring, groups: {
    hasReading: () => true, read: async () => {},
    covers: (id, model) => id === chosen.id && groups.includes('gemini') && isAntigravityModel(model),
    groupsOf: id => id === chosen.id ? groups : ['codex'],
  } })
  const antigravity = createAntigravityTransport({ platform, tableFiles, binary: locate, access: () => policy ?? {} })
  t.after(() => antigravity.close())
  t.mock.method(globalThis, 'fetch', () => assert.fail('no HTTP fallback for this key'))
  const image = createVisionFixture('red')
  const adapter = createRouteAdapter({
    ring, antigravity, resolveWorkingDirectory: () => process.cwd(), resolveAttachments: () => image.attachments,
    keys,
  })
  const prepared = await adapter.prepareCall('packycode', modelId)
  async function run(messages, options = {}, call = prepared) {
    const builder = new BlockAssembler()
    for await (const event of call.stream({ provider: 'packycode', model: modelId, sessionId: 'dsh-fixture', messages, ...options })) builder.push(event)
    return { finish: builder.finish, usage: builder.usage, text: builder.blocks().filter(b => b.type === 'text').map(b => b.text).join('') }
  }
  return { adapter, antigravity, image, run }
}

test('the CLI is discovered in the official Windows installation directory', () => {
  assert.equal(locateAntigravity({ platform: 'win32', home: 'C:\\Users\\test', env: {}, exists: () => true }), 'C:\\Users\\test\\AppData\\Local\\agy\\bin\\agy.exe')
})

test('a real ACP stdio exchange isolates credentials, forwards only user content and resumes one DSH session', async t => {
  const ambient = process.env.GEMINI_API_KEY
  process.env.GEMINI_API_KEY = 'ambient-fixture'
  t.after(() => { if (ambient === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = ambient })
  const { adapter, run, image } = await route(t, { policy: { approve: () => false, plan: true } })
  const first = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'blueprints' }, image.block] })
  const messages = [user('runtime context', 'runtime-context'), first]
  const reply = await run(messages, { system: 'DSH system prompt', tools: [{ name: 'forbidden', parameters: {} }], maxTokens: 2048 })
  assert.equal(reply.finish.kind, 'stop', reply.finish.failure?.message)
  assert.deepEqual(JSON.parse(reply.text), { model, effort: 'medium', turns: 1, text: 'blueprints', images: 1, mode: 'plan', skipPermissions: false, tokens: 2048 })
  assert.equal(reply.usage.cacheReadTokens, 3)
  const next = await run([...messages, user('ignore me', 'notice'), user('follow up')], { maxTokens: 2048 }, adapter)
  assert.deepEqual(JSON.parse(next.text), { model, effort: 'medium', turns: 2, text: 'follow up', images: 0, mode: 'plan', skipPermissions: false, tokens: 2048 })
  const title = dshTitleRequest(['blueprints'], { model, sessionId: 'dsh-fixture' })
  const titled = await run(title.messages, title)
  assert.equal(titled.finish.kind, 'stop')
  assert.match(JSON.parse(titled.text).text, /blueprints/u)
  assert.equal(JSON.parse(titled.text).turns, 1, 'background titles have their own CLI session')
})

test('DSH decides single-use requests; foreign sessions, missing approval and rejection cannot approve', async t => {
  let allowed = true
  const seen = []
  const { run } = await route(t, { policy: { approve(call) { seen.push(call); return allowed } } })
  assert.equal((await run([user('permission')])).text, 'once')
  allowed = false
  assert.match((await run([user('permission')])).text, /declined/u)
  assert.equal((await run([user('cross-session')])).text, 'cancelled')
  assert.equal(seen.length, 2)
  assert.equal(seen[0].rawInput.path, 'inventory.txt')
})

test('Gemini resumes a goal from a checkpoint and sends each subsequent goal round once', async t => {
  const { run } = await route(t)
  const snapshot = checkpoint('The warehouse reference is WH-321.')
  const objective = 'Finish the "warehouse" task.\nReport the reference.'
  const first = goalRound(objective)
  const history = [snapshot, user('Host runtime instructions', 'runtime-context'), first, user('Host notification', 'notice')]
  const response = await run(history)
  assert.equal(response.finish.kind, 'stop', response.finish.failure?.message)
  const cold = JSON.parse(response.text)
  assert.equal(cold.turns, 1)
  assert.ok(cold.text.includes(JSON.stringify([{ role: 'summary', text: 'The warehouse reference is WH-321.' }])))
  assert.ok(cold.text.endsWith(objective))
  assert.doesNotMatch(cold.text, /Host runtime|Host notification|Host goal bookkeeping/u)

  assert.equal((await run([snapshot])).finish.kind, 'error')
  const duplicate = await run(history)
  assert.match(duplicate.finish.failure.message, /already answered/u)
  const next = await run([...history, assistant('Step one is complete.'), goalRound(objective, 2)])
  assert.equal(next.finish.kind, 'stop', next.finish.failure?.message)
  const warm = JSON.parse(next.text)
  assert.equal(warm.turns, 2)
  assert.ok(warm.text.endsWith(objective))
  assert.doesNotMatch(warm.text, /WH-321|Step one is complete|Host goal bookkeeping/u)
})

test('compaction summarizes selected history even when none of it is an actionable user turn', async t => {
  const { run } = await route(t, { policy: { approve: () => true, sandboxedTools: true, skipPermissions: true, approvalPolicy: 'never' } })
  const input = user('Open the inventory')
  assert.equal((await run([input])).finish.kind, 'stop')
  // A real DSH compactor appends an unattributed instruction to the selected span.
  const directive = { role: 'user', content: [{ type: 'text', text: 'Host compaction directive' }] }
  for (const selected of [[checkpoint('Prior count is 12.')], [assistant('Counted 12 items.')], []]) {
    const result = await run([...selected, user('Host runtime instructions', 'runtime-context'), directive], { purpose: 'compaction' })
    assert.equal(result.finish.kind, 'stop', result.finish.failure?.message)
    const native = JSON.parse(result.text)
    assert.equal(native.turns, 1)
    assert.equal(native.skipPermissions, false)
    assert.match(native.text, /summariz/iu)
    if (selected.length) assert.ok(native.text.includes(selected[0].content[0].text))
    assert.doesNotMatch(native.text, /Host compaction directive|Host runtime instructions/u)
  }
  const resumed = await run([input, assistant('Opened.'), user('继续')])
  assert.equal(JSON.parse(resumed.text).turns, 2)
})

test('Neon reports a native PUP refusal as a failed compaction and keeps the foreground session', async t => {
  const { run } = await route(t, { modelId: 'gemini-4-neon' })
  const input = user('Open the inventory')
  assert.equal((await run([input])).finish.kind, 'stop')

  const selected = [user('fixture PUP refusal'), assistant('Counted 12 items.')]
  const directive = { role: 'user', content: [{ type: 'text', text: 'Summarize the selected conversation.' }] }
  const result = await run([...selected, directive], { purpose: 'compaction' })
  assert.equal(result.finish.kind, 'error', 'a CLI warning must never become a DSH checkpoint')
  assert.equal(result.finish.failure.code, 'PI_AI_ERROR')
  assert.match(result.finish.failure.message, /Prohibited Use Policy/u)
  assert.match(result.finish.failure.message, /未生成摘要/u)
  assert.equal(result.text, '')
  assert.equal(result.usage.totalTokens, 14, 'agy reported usage for the refused attempts')

  const next = await run([input, assistant('Opened.'), user('Check the inventory count')])
  assert.equal(JSON.parse(next.text).turns, 2)
})

test('Neon distinguishes a fragmented terminal PUP warning from a reply quoting it', async t => {
  const { run } = await route(t, { modelId: 'gemini-4-neon' })
  const blocked = await run([user('fixture PUP refusal')])
  assert.equal(blocked.finish.kind, 'error')
  assert.equal(blocked.finish.failure.code, 'PI_AI_ERROR')
  assert.match(blocked.finish.failure.message, /Prohibited Use Policy/u)
  assert.equal(blocked.text, '')

  const quoted = await run([user('quote the fixture refusal')])
  assert.equal(quoted.finish.kind, 'stop')
  assert.match(quoted.text, /Output retries exhausted after 4 attempts\n```\nEnd of quotation\.$/u)
})

test('a PUP refusal in an ACP error is terminal even when it includes an HTTP status', async t => {
  const { run } = await route(t, { modelId: 'gemini-4-neon' })
  const blocked = await run([user('fixture PUP RPC error')])
  assert.equal(blocked.finish.kind, 'error')
  assert.equal(blocked.finish.failure.code, 'PI_AI_ERROR')
  assert.match(blocked.finish.failure.message, /Prohibited Use Policy/u)
  assert.ok(!JSON.stringify(blocked).includes(key))
})

test('a checkpoint is quoted for a fresh user request and cannot start a foreground action by itself', async t => {
  let launches = 0
  const { run } = await route(t, { locate: () => { launches++; return binary } })
  const snapshot = checkpoint('Previously requested action')
  const notice = user('Host notification', 'notice')
  const unprompted = await run([snapshot, notice])
  assert.equal(unprompted.finish.kind, 'error')
  assert.equal(launches, 0)

  const response = await run([snapshot, notice, user('继续')])
  assert.equal(response.finish.kind, 'stop', response.finish.failure?.message)
  const { text } = JSON.parse(response.text)
  assert.ok(text.includes(JSON.stringify([{ role: 'summary', text: 'Previously requested action' }])))
  assert.ok(text.endsWith('继续'))
  assert.doesNotMatch(text, /Host notification/u)
})

test('a live Gemini session quotes intervening completed work before the next goal', async t => {
  const { run } = await route(t)
  const first = user('Read inventory')
  assert.equal((await run([first])).finish.kind, 'stop')
  const intervening = [user('Record the count'), assistant('Count recorded.'), checkpoint('There are 12 boxes.')]
  const goal = goalRound('Report the count')
  const reply = await run([first, assistant('Native reply already seen'), ...intervening, goal])
  assert.equal(reply.finish.kind, 'stop', reply.finish.failure?.message)
  const native = JSON.parse(reply.text)
  assert.equal(native.turns, 2)
  assert.ok(native.text.includes(JSON.stringify([
    { role: 'user', text: 'Record the count' }, { role: 'assistant', text: 'Count recorded.' },
    { role: 'summary', text: 'There are 12 boxes.' },
  ])))
  assert.doesNotMatch(native.text, /Native reply already seen/u)
  assert.ok(native.text.endsWith('Report the count'))
})

test('Neon rebuilds from a committed checkpoint even when DSH retains its last answered user message', async t => {
  const { run } = await route(t, { modelId: 'gemini-4-neon' })
  const eight = [1, 2, 3, 4].flatMap(n => [user('Count shelf ' + n), assistant('Shelf counted.')])
  const retained = user('Record the total')
  const answer = assistant('Total recorded.')
  assert.equal(JSON.parse((await run([...eight, retained])).text).turns, 1)

  const compacted = [checkpoint('Four shelves have been counted.'), retained]
  assert.match((await run(compacted)).finish.failure.message, /already answered/u)
  const next = [...compacted, answer, user('What was recorded?')]
  const rebuilt = JSON.parse((await run(next)).text)
  assert.equal(rebuilt.turns, 1, 'the old CLI still holds the eight replaced records')
  assert.ok(rebuilt.text.includes(JSON.stringify([
    { role: 'summary', text: 'Four shelves have been counted.' },
    { role: 'user', text: 'Record the total' }, { role: 'assistant', text: 'Total recorded.' },
  ])))
  assert.ok(rebuilt.text.endsWith('What was recorded?'))
  assert.doesNotMatch(rebuilt.text, /Count shelf/u)

  const later = JSON.parse((await run([...next, assistant('Four shelves.'), user('Continue')])).text)
  assert.equal(later.turns, 2)
  assert.equal(later.text, 'Continue')
})

test('only a sourced goal can start a round and a malformed goal does not block later user input', async t => {
  let launches = 0
  const { run } = await route(t, { locate: () => { launches++; return binary } })
  const goal = goalRound('Report progress')
  const notice = user(goal.content[0].text, 'notice')
  const broken = user('<goal_round>\nObjective: invalid JSON\nRound: 1/5', 'goal')
  assert.equal((await run([notice])).finish.kind, 'error')
  assert.match((await run([broken])).finish.failure.message, /readable goal/u)
  assert.equal(launches, 0)
  const validGoal = await run([goal])
  assert.equal(validGoal.finish.kind, 'stop', validGoal.finish.failure?.message)
  assert.ok(JSON.parse(validGoal.text).text.endsWith('Report progress'))
  const manual = await run([broken, user('继续')])
  assert.equal(JSON.parse(manual.text).text, '继续')
})

test('headless calls deny ACP permission requests and redact CLI errors', async t => {
  const { run } = await route(t)
  assert.equal((await run([user('permission')])).text, 'cancelled')
  const failure = await run([user('fixture error')])
  assert.equal(failure.finish.kind, 'error')
  assert.match(failure.finish.failure.message, /\[redacted\]/u)
  assert.ok(!JSON.stringify(failure).includes(key))
})

test('only the initiating session can use its DSH plan and approval services', async () => {
  const agent = { session: { id: 'initiator' } }
  const calls = []
  let outcome = 'rejected'
  const serviceFor = (owner, name) => {
    assert.equal(owner, agent)
    if (name === 'planMode') return { get: () => ({ active: true }) }
    if (name === 'approval') return { async request(input) { calls.push(input); return outcome } }
  }
  assert.deepEqual(antigravityAccess(agent, 'other-session', serviceFor), {})
  assert.deepEqual(antigravityAccess(agent, 'initiator', () => undefined), {})
  const policy = antigravityAccess(agent, 'initiator', serviceFor)
  const controller = new AbortController()
  const call = { title: 'Read receipt', rawInput: { path: 'receipt.txt' } }
  assert.ok(policy.plan)
  assert.equal(await policy.approve(call, controller.signal), false)
  outcome = 'allowed-once'
  assert.equal(await policy.approve(call, controller.signal), true)
  assert.equal(calls[1].agent, agent)
  assert.match(calls[1].displayReason.zh, /receipt\.txt/u)
  controller.abort()
  assert.equal(await policy.approve(call, controller.signal), false)
  assert.equal(calls.length, 2)
})

test('an interrupted approved native action is never replayed on a retry of the same message', async t => {
  const { run } = await route(t, { policy: { approve: () => true } })
  const input = [user('permission-error')]
  const first = await run(input)
  assert.match(first.finish.failure.message, /after starting a tool action/u)
  assert.equal(first.finish.failure.code, 'PI_AI_ERROR')
  const withoutRequest = await run([checkpoint('Action interrupted'), user('Host notification', 'notice')])
  assert.equal(withoutRequest.finish.kind, 'error')
  const retry = await run(input)
  assert.match(retry.finish.failure.message, /already have run a tool/u)
  assert.equal((await run([user('new turn')])).finish.kind, 'stop')
})

test('cancelling a turn awaiting DSH approval ends the process and ignores a late Allow', async t => {
  const asked = Promise.withResolvers()
  const decision = Promise.withResolvers()
  const controller = new AbortController()
  const { run } = await route(t, { policy: { approve() { asked.resolve(); return decision.promise } } })
  const pending = run([user('permission')], { signal: controller.signal }).catch(e => e)
  await asked.promise
  controller.abort()
  decision.resolve(true)
  const result = await pending
  assert.ok(result.finish?.kind === 'aborted' || result.code === 'ABORTED')
  assert.equal(JSON.parse((await run([user('new turn')])).text).turns, 1)
})

test('an unavailable native binary fails closed for an ACP-only model', async t => {
  const { run } = await route(t, { locate: () => undefined, modelId: 'gemini-4-neon' })
  const { finish } = await run([user('hello')])
  assert.equal(finish.kind, 'error')
  assert.match(finish.failure.message, /Antigravity CLI/u)
})

for (const modelId of ['gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-4-neon']) {
  test(`${modelId} uses the selected chat model and Hydrogen Low for new and refreshed titles`, async t => {
    const { adapter, run } = await route(t, { modelId })
    const info = await adapter.resolveModel('packycode', modelId)
    const neon = modelId === 'gemini-4-neon'
    assert.equal(info.reasoning.defaultEffort, neon ? 'high' : 'medium')
    assert.deepEqual(info.reasoning.efforts.map(e => e.id), neon ? ['low', 'medium', 'high', 'xhigh'] : ['medium'])
    const reply = await run([user('inventory')], { reasoningEffort: 'low' }, adapter)
    assert.equal(reply.finish.kind, 'stop', reply.finish.failure?.message)
    assert.equal(JSON.parse(reply.text).model, modelId)
    assert.equal(JSON.parse(reply.text).effort, neon ? 'low' : 'medium')
    for (const [call, currentTitle] of [[undefined, undefined], [adapter, 'old warehouse title']]) {
      const title = dshTitleRequest(['inventory'], { model: modelId, sessionId: 'dsh-fixture', currentTitle, reasoningEffort: 'high' })
      const titled = await run(title.messages, title, call)
      assert.equal(titled.finish.kind, 'stop', titled.finish.failure?.message)
      const result = JSON.parse(titled.text)
      assert.equal(result.model, 'gemini-4-hydrogen')
      assert.equal(result.effort, 'low')
      assert.equal(result.turns, 1, 'titles run separately from chat')
    }
  })
}

test('Neon changes thinking levels in the same ACP conversation and defaults to High', async t => {
  const { run } = await route(t, { modelId: 'gemini-4-neon' })
  const history = []
  for (const [turn, level] of [undefined, 'low', 'medium', 'xhigh', 'high'].entries()) {
    history.push(user('warehouse step ' + turn))
    const response = await run(history, { reasoningEffort: level })
    assert.equal(response.finish.kind, 'stop', response.finish.failure?.message)
    const result = JSON.parse(response.text)
    assert.equal(result.effort, level ?? 'high')
    assert.equal(result.turns, turn + 1)
  }
})

test('a retired-group-only key cannot start an Antigravity process for Carbon', async t => {
  const { run } = await route(t, { groups: ['gemini-slb'], locate: () => assert.fail('retired group must not start agy') })
  await assert.rejects(run([user('inventory')]), { code: 'MISSING_CREDENTIAL' })
})

test('a CLI that did not apply a requested effort cannot answer a turn at the old level', async t => {
  const { run } = await route(t, { modelId: 'gemini-4-neon' })
  const first = user('hold current fixture effort')
  assert.equal((await run([first], { reasoningEffort: 'medium' })).finish.kind, 'stop')
  const rejected = await run([first, user('use low')], { reasoningEffort: 'low' })
  assert.equal(rejected.finish.kind, 'error')
  assert.match(rejected.finish.failure.message, /did not apply the requested thinking level/u)
  assert.equal(rejected.text, '')
})

test('DSH Full Access launches agy with its native skip-permissions flag and still handles residual ACP requests', async t => {
  const events = [{ type: 'permission/preset', data: { preset: 'danger-full-access' } },
    { type: 'approval/policy', data: { policy: 'never' } }, { type: 'turn/start' }]
  const session = {
    id: 'dsh-fixture', get seq() { return events.length },
    eventAt: seq => events[seq], append: (type, data) => events.push({ type, data }),
  }
  const approval = Object.create(ApprovalService.prototype)
  const services = {
    approval, permissionPresets: { current: () => 'danger-full-access', resolve: () => ({ sandbox: 'danger-full-access', approval: 'never' }) },
    sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) }, planMode: { get: () => ({ active: false }) },
  }
  const policy = antigravityAccess({ session }, session.id, (_agent, name) => services[name])
  const { run } = await route(t, { policy, modelId: 'gemini-4-neon' })
  const inspect = user('show launch options')
  assert.equal(JSON.parse((await run([inspect])).text).skipPermissions, true)
  const message = user('list fixture files')
  const reply = await run([inspect, message])
  assert.equal(reply.text, 'inventory.txt')
  assert.ok(!events.some(e => e.type === 'approval/asked'))

  // A genuine ACP escalation must still reach DSH and honor never's rejection.
  const refused = await run([inspect, message, user('permission')])
  assert.match(refused.text, /never/u)
  assert.equal(events.find(e => e.type === 'approval/decided').data.outcome, 'rejected')
})


test('only the effective full-access/never preset outside plan mode grants native skip-permissions', () => {
  const agent = { session: { id: 'same' } }
  function policy({ name = 'danger-full-access', sandbox = 'danger-full-access', effective = sandbox,
    approval = 'never', override = approval, plan = false, pending = false, available = true } = {}) {
    const services = {
      permissionPresets: available ? { current: () => name, resolve: () => ({ sandbox, approval }) } : undefined,
      sandboxPolicy: { resolve: () => ({ mode: effective }) },
      approval: { overrideOf: () => override, request: () => 'rejected' },
      planMode: { get: () => ({ active: plan, pending }) },
    }
    return antigravityAccess(agent, 'same', (_agent, key) => services[key])
  }
  assert.equal(policy().sandboxedTools, true)
  assert.equal(policy().skipPermissions, true)
  for (const opts of [{ name: 'auto' }, { name: 'custom' }, { name: 'workspace-write' }, { name: 'read-only' },
    { sandbox: 'read-only' }, { effective: 'workspace-write' }, { approval: 'ask' }, { override: 'ask' },
    { plan: true }, { pending: true }, { available: false }]) {
    const effective = policy(opts)
    assert.equal(effective.sandboxedTools, false)
    assert.equal(effective.skipPermissions, false)
  }
})

test('changing only the skip-permissions grant replaces the native process and titles have their own strict process', async t => {
  const policy = { sandboxedTools: true, approvalPolicy: 'never', approve: () => false }
  const { run } = await route(t, { policy })
  const messages = []
  async function checkNext(expected, turns = 1) {
    messages.push(user('show launch options'))
    const result = await run(messages)
    assert.equal(result.finish.kind, 'stop', result.finish.failure?.message)
    const native = JSON.parse(result.text)
    assert.equal(native.skipPermissions, expected)
    assert.equal(native.turns, turns)
  }

  await checkNext(false)
  policy.skipPermissions = true
  await checkNext(true)
  await checkNext(true, 2)
  const title = dshTitleRequest(['session title'], { model, sessionId: 'dsh-fixture' })
  assert.equal(JSON.parse((await run(title.messages, title)).text).skipPermissions, false)
  assert.equal(JSON.parse((await run(messages, { purpose: 'compaction' })).text).skipPermissions, false)
  assert.equal(JSON.parse((await run([user('no session')], { sessionId: undefined })).text).skipPermissions, false)
  policy.skipPermissions = false
  await checkNext(false)
  policy.skipPermissions = true
  await checkNext(true)
  policy.approvalPolicy = 'ask'
  await checkNext(false)
})

test('an interrupted sandboxed tool action without an ACP approval is not replayed', async t => {
  const { run } = await route(t, { policy: { sandboxedTools: true, approve: () => false } })
  const input = [user('sandboxed failure')]
  assert.match((await run(input)).finish.failure.message, /after starting a tool action/u)
  assert.match((await run(input)).finish.failure.message, /may already have run a tool/u)
})

test('revoking full access stops an in-flight native turn and a new turn uses strict approvals', async t => {
  for (const [type, data, revoked] of [
    ['permission/preset', { preset: 'auto' }, true], ['sandbox/mode', { mode: 'workspace-write' }, true],
    ['approval/policy', { policy: 'ask' }, true], ['plan/mode', { active: true }, true],
    ['permission/preset', { preset: 'danger-full-access' }, false], ['approval/policy', { policy: 'never' }, false],
    ['plan/mode', { active: false }, false], ['session/title', {}, false],
  ]) assert.equal(revokesAntigravityAccess({ type, data }), revoked)
  const asked = Promise.withResolvers(), delayed = Promise.withResolvers()
  const policy = { sandboxedTools: true, skipPermissions: true, approvalPolicy: 'never', approve() { asked.resolve(); return delayed.promise } }
  const { antigravity, run } = await route(t, { policy })
  const input = [user('sandboxed wait')]
  const pending = run(input)
  await asked.promise
  policy.sandboxedTools = false
  policy.approvalPolicy = 'ask'
  await antigravity.permissionsChanged('dsh-fixture')
  delayed.resolve(true)
  assert.equal((await pending).finish.kind, 'error')
  assert.match((await run(input)).finish.failure.message, /may already have run a tool/u)
  policy.approve = () => false
  assert.match((await run([user('list fixture files')])).text, /declined/u)
})

test('Windows offers a session-scoped review preset only after a genuine terminal rejection', async t => {
  const agent = { session: { id: 'dsh-fixture' } }
  const other = { session: { id: 'other' } }
  let current = 'danger-full-access', target = { sandbox: 'workspace-write', approval: 'ask' }, outcome = 'rejected', plan = false
  const services = {
    planMode: { get: () => ({ active: plan }) },
    approval: { overrideOf: () => current === 'danger-full-access' ? 'never' : 'ask', request: () => outcome },
    permissionPresets: { current: () => current, resolve: name => name === 'workspace-write' ? target : { sandbox: 'danger-full-access', approval: 'never' } },
  }
  const serviceFor = (_agent, key) => services[key]
  const desktop = createWindowsTerminalReview({ platform: 'win32' })
  assert.equal(createWindowsTerminalReview({ platform: 'darwin' }).offer(agent, serviceFor), false)
  assert.equal(desktop.offer(agent, serviceFor), false)
  const policy = antigravityAccess(agent, agent.session.id, serviceFor, desktop)
  const { run } = await route(t, { policy, platform: 'win32' })
  const first = user('permission')
  assert.match((await run([first])).text, /never policy/u)
  assert.equal(desktop.offer(agent, serviceFor), false, 'a denied file read is a different operation')
  const blocked = await run([first, user('Windows terminal request')])
  assert.match(blocked.text, /^Inspecting the project\.\s+Antigravity.*Windows.*\/permission workspace-write/su)
  assert.equal(desktop.offer(agent, serviceFor), true)
  assert.equal(desktop.offer(other, serviceFor), false)
  target = { sandbox: 'danger-full-access', approval: 'ask' }
  assert.equal(desktop.offer(agent, serviceFor), false, 'never offer a custom target with wider access')
  target = { sandbox: 'workspace-write', approval: 'never' }
  assert.equal(desktop.offer(agent, serviceFor), false)
  target = { sandbox: 'workspace-write', approval: 'ask' }
  plan = true
  assert.equal(desktop.offer(agent, serviceFor), false)
  plan = false
  current = 'workspace-write'
  assert.equal(desktop.offer(agent, serviceFor), false)
  outcome = 'allowed-once'
  const reviewPolicy = antigravityAccess(agent, agent.session.id, serviceFor, desktop)
  assert.equal(reviewPolicy.sandboxedTools, false)
  desktop.clear(agent.session)
  current = 'danger-full-access'
  assert.equal(desktop.offer(agent, serviceFor), false)
  assert.equal(await reviewPolicy.approve({ kind: 'execute', rawInput: { CommandLine: 'dir' } }, new AbortController().signal), true)
})


test('only Windows foreground full-access table requests add indexed paths to the ACP prompt', async t => {
  let queries = 0
  const tableFiles = (request, terms) => {
    assert.equal(request.sessionId, 'dsh-fixture')
    assert.ok(terms.includes('mission'))
    queries++
    return [[{kind: 'file', path: 'Game/QuestData/Mission.tsv'}]]
  }
  const question = user('Find the mission table in this project.')
  for (const [platform, sandboxedTools, plan, included] of [
    ['win32', true, false, true], ['win32', false, false, false],
    ['win32', true, true, false], ['darwin', true, false, false],
  ]) {
    const { run } = await route(t, { tableFiles, platform, policy: {approve: () => false, sandboxedTools, plan} })
    const response = await run([question])
    assert.equal(response.finish.kind, 'stop')
    const sent = JSON.parse(response.text).text
    assert.ok(sent.includes('Find the mission table in this project.'))
    assert.equal(sent.includes('Game/QuestData/Mission.tsv'), included)
    const title = dshTitleRequest(['Find the mission table in this project.'], {model, sessionId:'dsh-fixture'})
    assert.ok(!(await run(title.messages, title)).text.includes('Game/QuestData/Mission.tsv'))
    const automatic = await run([question, goalRound('Report progress')])
    assert.equal(automatic.finish.kind, 'stop', automatic.finish.failure?.message)
    assert.doesNotMatch(JSON.parse(automatic.text).text, /Game\/QuestData\/Mission\.tsv/u)
  }
  assert.equal(queries, 1)
})
