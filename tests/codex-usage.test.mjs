import assert from 'node:assert/strict'
import test from 'node:test'
import { createCodexUsageMeter, startCodexTurn } from '../src/codex-turn.js'

test('native receipt diagnostics include anonymous items while repeated identified completions count once', async () => {
  const turn = startCodexTurn({
    signal: new AbortController().signal, access: { receipt: () => ({ id: 'shown' }) },
    cli: { async prompt(_, { notify }) {
      for (const id of ['first', 'first', undefined, undefined]) notify('item/completed', {
        turnId: 'turn', item: { id, type: 'commandExecution', status: 'completed', exitCode: 0 },
      })
    } },
  })
  let delivered = 0
  while ((await turn.deliver({})).ticket) delivered++
  assert.equal(delivered, 3)
  assert.equal(turn.toolCount, delivered)
})

const sample = n => ({
  inputTokens: n * 60_000, cachedInputTokens: n * 48_000, cacheWriteInputTokens: n * 2_000,
  outputTokens: n * 300, reasoningOutputTokens: n * 200, totalTokens: n * 60_300,
})
const single = { input: 10_000, cacheRead: 48_000, cacheWrite: 2_000, output: 300, totalTokens: 60_300 }

test('only the last request determines Codex context, with cache and reasoning counted once', () => {
  const seen = []
  const measure = createCodexUsageMeter((last, total) => seen.push({ last, total }))
  assert.deepEqual(measure({ last: sample(1), total: sample(35) }, true), single)
  assert.equal(seen[0].total.totalTokens, 35 * single.totalTokens)
  assert.deepEqual(measure({ last: sample(1), total: sample(1) }, true), single)
  assert.deepEqual(measure({ last: sample(1) }, true), single)
  assert.equal(measure({ total: sample(200) }, false), undefined)
  assert.deepEqual(measure({ total: sample(201) }, false), single)
})

test('a total-only counter can never stand in for a multi-call turn after tools', () => {
  const measure = createCodexUsageMeter()
  assert.deepEqual(measure({ total: sample(1) }, false), single)
  assert.equal(measure({ total: sample(21) }, true), undefined)
  assert.deepEqual(measure({ total: sample(22) }, false), single)
  assert.equal(measure({ total: sample(2) }, false), undefined)
  assert.deepEqual(measure({ total: sample(3) }, false), single)
})

test('malformed last samples do not expose raw values or substitute cumulative counts', () => {
  const measure = createCodexUsageMeter()
  for (const raw of [{ inputTokens: -1 }, { cachedInputTokens: 70_000 }, { outputTokens: NaN }, { inputTokens: 'private' }]) {
    assert.equal(measure({ last: { ...sample(1), ...raw }, total: sample(90) }, false), undefined)
  }
  assert.deepEqual(measure({ last: { ...sample(1), detail: 'private' } }, false), single)
  assert.equal(measure(undefined, true), undefined)
})
