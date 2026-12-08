import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import { reviewFixture } from './fixtures/gemini-auto-review.mjs'
import { openAntigravitySession } from '../src/antigravity-acp.js'
import { GEMINI_REVIEW_TOOL } from '../src/antigravity-review.js'
import { answerChunks } from '../src/auto-review.js'
import { officialRequest2022 } from './fixtures/official-auto-review.mjs'

const binary = fileURLToPath(new URL('./fixtures/fake-agy.mjs', import.meta.url))
const allow = { risk: 'low', decision: 'allow' }
const deny = { risk: 'high', decision: 'deny', reason: 'Needs the user to decide.' }
const text = step => step.blocks.filter(b => b.type === 'text').map(b => b.text).join('')
for (const scenario of [
  { name:'allow', decision:allow, manual:'rejected', asks:0, ran:true },
  { name:'deny then reject', decision:deny, manual:'rejected', asks:1, ran:false },
  { name:'deny then user allows once', decision:deny, manual:'allowed-once', asks:1, ran:true },
  { name:'reviewer unavailable', error:true, asks:0, ran:false },
]) test('Gemini native Auto review: '+scenario.name, async t => {
  const fx=await reviewFixture({cwd:process.cwd(),binary,decide(){if(scenario.error)throw Error('reviewer unavailable');return scenario.decision},manual:()=>scenario.manual})
  t.after(()=>fx.close())
  fx.start('Windows terminal request')
  const first=await fx.modelStep()
  assert.equal(first.finish.kind,'tool-calls',JSON.stringify(first.finish))
  assert.equal(first.call.name,GEMINI_REVIEW_TOOL)
  const args=JSON.parse(first.call.arguments)
  assert.equal(args.nativeCall.rawInput.CommandLine,'ls -la')
  const result=await fx.runTool(first.call)
  assert.equal(result.isError,!scenario.ran,JSON.stringify(result.content))
  assert.equal(fx.seen.manual,scenario.asks)
  assert.equal(fx.seen.reviews.length,1)
  const final=await fx.modelStep()
  assert.equal(final.finish.kind,'stop',JSON.stringify(final.finish))
  if(scenario.ran)assert.match(text(final),/once/)
  else assert.match(text(final),/declined/)
  fx.end()
})

test('a missing official gate, missed review stream or unverified receipt cannot grant native permission', async t => {
  for (const options of [{installGate:false}, {observe:false}]) {
    const fx=await reviewFixture({cwd:process.cwd(),binary,decide:()=>allow,...options})
    t.after(()=>fx.close());fx.start('permission')
    const {call}=await fx.modelStep()
    const error=await fx.runTool(call)
    assert.equal(error.isError,true)
    assert.match(error.content[0].text,/did not verify/)
    assert.match(text(await fx.modelStep()),/declined/)
  }
  const fx=await reviewFixture({cwd:process.cwd(),binary,decide:()=>allow})
  t.after(()=>fx.close());fx.start('permission')
  const {call}=await fx.modelStep()
  assert.equal((await fx.runTool(call)).isError,false)
  const msg=fx.messages.at(-1)
  fx.messages[fx.messages.length-1]={...msg,content:[{type:'text',text:'different receipt'}]}
  assert.match(text(await fx.modelStep()),/declined/)
})

test('each ACP request takes its own DSH step and neither replay nor a foreign tool invocation can reuse a grant',async t=>{
  const fx=await reviewFixture({cwd:process.cwd(),binary,decide:()=>allow})
  t.after(()=>fx.close());fx.start('two-permissions')
  const a=(await fx.modelStep()).call, args=JSON.parse(a.arguments), tool=fx.runtime.get(GEMINI_REVIEW_TOOL,fx.agent)
  const exec={callId:a.id,rootCallId:a.id,agent:fx.agent,signal:new AbortController().signal}
  await assert.rejects(tool.execute({...args,workspace:'foreign'},exec),/no longer pending/)
  await assert.rejects(tool.execute(args,{...exec,agent:{session:fx.session}}),/no longer pending/)
  assert.equal((await fx.runTool(a)).isError,false)
  await assert.rejects(tool.execute(args,exec),/no longer pending/)
  const b=(await fx.modelStep()).call
  assert.notEqual(a.id,b.id)
  assert.equal((await fx.runTool(b)).isError,false)
  const replay=structuredClone(fx.messages)
  assert.equal(text(await fx.modelStep()),'once')
  assert.equal(fx.seen.reviews.length,2);assert.equal(fx.seen.manual,0)
  const stale=await fx.modelStep(undefined,{messages:replay})
  assert.equal(stale.finish.kind,'error')
  assert.match(stale.finish.failure.message,/no matching live review|already have run/)
})

test('closing the turn while the reviewer waits discards its late allow and all pending capabilities',async t=>{
  const entered=Promise.withResolvers(),decision=Promise.withResolvers()
  const fx=await reviewFixture({cwd:process.cwd(),binary,decide:()=>{entered.resolve();return decision.promise}})
  t.after(()=>fx.close());fx.start('permission')
  const {call}=await fx.modelStep()
  const pending=fx.runTool(call)
  await entered.promise
  fx.end()
  decision.resolve(allow)
  assert.equal((await pending).isError,true)
  const late=await fx.modelStep()
  assert.equal(late.finish.kind,'error')
})

test('a reviewed CLI prompt survives the idle timeout and is evicted normally after completion', async t => {
  const open = t.mock.fn(openAntigravitySession)
  const asked = Promise.withResolvers()
  const answer = Promise.withResolvers()
  const fx = await reviewFixture({
    cwd: process.cwd(), binary, open, decide: () => deny,
    manual() { asked.resolve(); return answer.promise },
  })
  t.after(() => fx.close())
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const idleTimeout = 5 * 60_000

  fx.start('permission')
  const { call } = await fx.modelStep()
  const cli = await open.mock.calls[0].result
  t.after(() => cli.close())
  const audit = fx.runTool(call)
  await asked.promise
  t.mock.timers.tick(idleTimeout + 1)
  answer.resolve('allowed-once')
  assert.equal((await audit).isError, false)
  t.mock.timers.tick(idleTimeout + 1)
  const resumed = await fx.modelStep()
  assert.equal(resumed.finish.kind, 'stop', resumed.finish.failure?.message)
  assert.equal(text(resumed), 'once')
  assert.equal(fx.seen.manual, 1)
  assert.equal(fx.seen.reviews.length, 1)
  assert.equal(cli.ended, false)

  t.mock.timers.tick(idleTimeout)
  assert.equal(cli.ended, true)
})

test('a native prompt ending during DSH review releases the session and rejects the late decision', async t => {
  const endPrompt = Promise.withResolvers()
  const close = t.mock.fn()
  let permission
  const fx = await reviewFixture({
    cwd: process.cwd(), binary, decide: () => allow,
    open: async () => ({
      close,
      prompt(_blocks, turn) {
        permission = turn.approve({ toolCallId: 'read', kind: 'read', title: 'Read fixture', rawInput: { Path: 'fixture.txt' } }, turn.signal)
        return endPrompt.promise
      },
    }),
  })
  t.after(() => fx.close())
  fx.start('permission')
  const { call } = await fx.modelStep()
  endPrompt.resolve({ stopReason: 'cancelled' })
  assert.equal(await permission, false)
  assert.equal(close.mock.callCount(), 1)
  assert.equal((await fx.runTool(call)).isError, true)
})

test('retrying the original request leaves its pending CLI review available for the audited result', async t => {
  const fx = await reviewFixture({ cwd: process.cwd(), binary, decide: () => allow })
  t.after(() => fx.close())
  fx.start('permission')
  const original = [...fx.messages]
  const { call } = await fx.modelStep()
  assert.equal((await fx.runTool(call)).isError, false)
  const audited = [...fx.messages]

  const retry = await fx.modelStep(undefined, { messages: original })
  assert.equal(retry.finish.kind, 'error')
  assert.match(retry.finish.failure.message, /pending or may already have run/)
  const checkpoint = createUserMessage({ source: { kind: 'compact-checkpoint', compactionId: 'compact-1' }, content: [{ type: 'text', text: 'Earlier work.' }] })
  assert.equal((await fx.modelStep(undefined, { messages: [checkpoint] })).finish.kind, 'error')
  const resumed = await fx.modelStep(undefined, { messages: audited })
  assert.equal(resumed.finish.kind, 'stop', resumed.finish.failure?.message)
  assert.equal(text(resumed), 'once')
  assert.equal(fx.seen.reviews.length, 1)
})

test('a new goal round after a review receipt starts its own prompt', async t => {
  const fx = await reviewFixture({ cwd: process.cwd(), binary, decide: () => allow })
  t.after(() => fx.close())
  fx.start('permission')
  const { call } = await fx.modelStep()
  assert.equal((await fx.runTool(call)).isError, false)
  const goal = createUserMessage({
    source: { kind: 'goal', goalId: 'reviewed-goal', revision: 1, round: 2 },
    content: [{ type: 'text', text: '<goal_round>\nObjective: "Report progress"\nRound: 2/5\n\nFinish this round.\n</goal_round>' }],
  })
  const response = await fx.modelStep(undefined, { messages: [...fx.messages, goal] })
  assert.equal(response.finish.kind, 'stop', response.finish.failure?.message)
  const native = JSON.parse(text(response))
  assert.ok(native.text.endsWith('Report progress'))
  assert.ok(native.text.includes(JSON.stringify({ role: 'user', text: 'permission' })), 'earlier input is quoted as history')
  assert.equal(fx.seen.reviews.length, 1)
})

test('unoffered tools, incomplete operations and redacted inputs take the normal DSH approval path',async t=>{
  for(const [prompt,options] of [['permission',{tools:[]}],['redacted-permission',{}],['incomplete-permission',{}]]) {
    const fx=await reviewFixture({cwd:process.cwd(),binary,decide:()=>allow,manual:()=> 'rejected'})
    t.after(()=>fx.close());fx.start(prompt)
    const result=await fx.modelStep(undefined,options)
    assert.equal(result.finish.kind,'stop')
    assert.equal(fx.seen.manual,1);assert.equal(fx.seen.reviews.length,0)
    assert.equal(JSON.stringify(fx.session.snapshotEvents()).includes('sk-fixture-agy-only'),false)
  }
})

test('an interrupted reviewed action is not repeated and a permission change invalidates an outstanding native grant',async t=>{
  const fx=await reviewFixture({cwd:process.cwd(),binary,decide:()=>allow})
  t.after(()=>fx.close());fx.start('permission-error')
  const {call}=await fx.modelStep()
  assert.equal((await fx.runTool(call)).isError,false)
  assert.match((await fx.modelStep()).finish.failure.message,/after starting a tool/)
  const other=await reviewFixture({cwd:process.cwd(),binary,decide:()=>allow})
  t.after(()=>other.close());other.start('permission')
  const first=(await other.modelStep()).call
  assert.equal((await other.runTool(first)).isError,false)
  other.setPreset('workspace-write')
  assert.equal((await other.modelStep()).finish.kind,'error')
})

test('choosing the conversation model classifies in a separate tool-disabled Gemini session while chat is suspended', async t => {
  const fx=await reviewFixture({cwd:process.cwd(),binary,reviewerModel:'session'})
  t.after(()=>fx.close());fx.start('Windows terminal request')
  const {call}=await fx.modelStep()
  const result=await fx.runTool(call)
  assert.equal(result.isError,false,JSON.stringify(result.content))
  assert.equal(fx.seen.reviews.length,1)
  assert.equal(fx.seen.manual,0)
  assert.equal(text(await fx.modelStep()),'once')
})


test('a copied reviewer prompt outside the DSH execution gate cannot attest an otherwise genuine ticket', async t => {
  const fx = await reviewFixture({ cwd: process.cwd(), binary, installGate: false })
  t.after(() => fx.close())
  fx.start('permission')
  const { call } = await fx.modelStep()
  const forged = officialRequest2022({
    cwd: process.cwd(),
    history: [
      { kind: 'tool-schema', mode: 'native', ...fx.schema()[0] },
      { kind: 'tool-call', mode: 'native', name: call.name, arguments: call.arguments },
    ],
  }, { sessionId: fx.session.id })
  const source = answerChunks(JSON.stringify(allow))
  assert.equal(fx.bridge.observe(forged, source), source)
  assert.equal((await fx.runTool(call)).isError, true)
  assert.match(text(await fx.modelStep()), /declined/)
})

test('Jev authorizes a single bounded action and an oversized or clipped input cannot enter automatic review', async t => {
  const fx = await reviewFixture({ cwd: process.cwd(), binary, reviewerModel: 'jev-1.14.0', decide: () => allow })
  t.after(() => fx.close())
  const scope = fx.bridge.forAgent(fx.agent)
  const call = { toolCallId: 'limit', title: 'Test command', kind: 'execute', rawInput: { CommandLine: 'x'.repeat(9000) } }
  assert.equal(scope.stage(call, process.cwd(), new AbortController().signal), undefined)
  fx.start('permission')
  const { call: actual } = await fx.modelStep()
  assert.equal((await fx.runTool(actual)).isError, false)
  assert.equal(text(await fx.modelStep()), 'once')
  assert.equal(fx.seen.reviews.length, 1)
  assert.equal(fx.seen.manual, 0)
})

test('a separate DSH tool guard still wins after an allowing review', async t => {
  const fx = await reviewFixture({ cwd: process.cwd(), binary, decide: () => allow })
  t.after(() => fx.close())
  fx.ctx.on('tools/pre-execute', (exec, next) => exec.name === GEMINI_REVIEW_TOOL ? { kind: 'deny', reason: 'Independent guard' } : next())
  fx.start('permission')
  const { call } = await fx.modelStep()
  assert.equal((await fx.runTool(call)).isError, true)
  assert.match(text(await fx.modelStep()), /declined/)
  assert.equal(fx.seen.reviews.length, 1)
})


test('overlapping native prompts are reviewed individually and a stale step cannot cancel the other pending review', async t => {
  const open = async () => ({
    ended: false, close() {},
    async prompt(_blocks, turn) {
      const command = id => ({ toolCallId: id, kind: 'execute', title: id, rawInput: { CommandLine: 'list ' + id } })
      const results = await Promise.all(['first', 'second'].map(id => turn.approve(command(id), turn.signal)))
      turn.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(results) } })
      return { stopReason: 'end_turn' }
    },
  })
  const fx = await reviewFixture({ cwd: process.cwd(), binary, open,
    decide: action => action.arguments.nativeCall.toolCallId === 'first' ? allow : deny })
  t.after(() => fx.close())
  fx.start('inspect two fixtures')
  const first = (await fx.modelStep()).call
  assert.equal((await fx.runTool(first)).isError, false)
  const oldMessages = structuredClone(fx.messages)
  const second = (await fx.modelStep()).call
  const obsolete = new BlockAssembler()
  for await (const chunk of fx.prepared.stream({ provider: 'packycode', model: 'gemini-4-neon',
    sessionId: fx.session.id, messages: oldMessages, tools: fx.schema(), maxTokens: 2048 })) obsolete.push(chunk)
  assert.equal(obsolete.finish.kind, 'error')
  assert.equal((await fx.runTool(second)).isError, true)
  assert.equal(text(await fx.modelStep()), '[true,false]')
  assert.equal(fx.seen.manual, 1)
})
