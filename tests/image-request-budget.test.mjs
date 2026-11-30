import assert from 'node:assert/strict'
import test from 'node:test'

import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'

import { PACKYCODE_MODEL_IDS } from '../src/catalog.js'
import { PROVIDER } from '../src/constants.js'
import { createPackyCodeProfile } from '../src/index.js'
import { createPackyCodeProvider } from '../src/provider.js'

/**
 * The route composed exactly as `apply()` composes it, driven through the real
 * host adapter, so the image bounds in these tests come from the host's own
 * resolution rather than from a restatement of it.
 */
function route() {
  const provider = createPackyCodeProvider()
  const profile = createPackyCodeProfile(provider)
  const profiles = new Map([[PROVIDER, profile]])
  const adapter = new PiAiAdapter({
    profiles: () => profiles,
    resolveApiKey: async () => 'sk-test-not-a-real-key',
    auth: Object.freeze({
      credentials: {
        async read() { return undefined },
        async list() { return [] },
        async modify() { throw new Error('unused') },
        async delete() { throw new Error('unused') },
      },
      authContext: Object.freeze({ env: async () => undefined, fileExists: async () => false }),
    }),
  })
  return { adapter, profile }
}

test('the profile carries the divisor DSH 0.2.3 sizes one request image with', () => {
  const { profile } = route()
  // A route builds its resolved profile by hand, so the adapter applies no
  // defaulting of its own. DSH 0.2.3 sizes one image as
  // min(floor(maxRequestImageBytes / requestImageBudgetCount / 4) * 3, maxImageBytes);
  // leaving the divisor out turned that into NaN, which its `maxImageBytes < 1`
  // guard does not catch, so the attachment store refused the whole request with
  // "Image request maxImageBytes must be a positive integer".
  assert.ok(Number.isSafeInteger(profile.requestImageBudgetCount) && profile.requestImageBudgetCount > 0,
    'requestImageBudgetCount is required: without it DSH 0.2.3 computes a NaN image byte budget')
  const budget = Math.min(
    Math.floor(profile.maxRequestImageBytes / profile.requestImageBudgetCount / 4) * 3,
    profile.maxImageBytes ?? 1024 * 1024,
  )
  assert.equal(budget, 768 * 1024, 'one image keeps 768 KiB of the 20 MiB payload bound')
})

test('both spellings of the per-image cap stay on the profile', () => {
  const { profile } = route()
  // Hosts up to 0.2.2 read `requestImageMaxBytes`; 0.2.3 renamed it to
  // `maxImageBytes` while adding the divisor above.
  assert.ok(Number.isSafeInteger(profile.requestImageMaxBytes) && profile.requestImageMaxBytes > 0)
  assert.ok(Number.isSafeInteger(profile.maxImageBytes) && profile.maxImageBytes > 0)
})

test('every model hands the host adapter a usable image byte bound', () => {
  const { adapter } = route()
  for (const model of PACKYCODE_MODEL_IDS) {
    const target = adapter.imageRequestTarget(PROVIDER, model, {
      attachmentId: 'fixture-not-a-real-attachment',
      mediaType: 'image/png',
      width: 1600,
      height: 900,
    })
    // 0.2.3 answers with maxImageBytes/imageTargetBytes; older hosts with maxBytes.
    const bounds = ['maxImageBytes', 'maxBytes']
      .filter(key => key in target)
      .map(key => [key, target[key]])
    assert.ok(bounds.length > 0, `${model}: the host adapter resolved no image byte bound`)
    for (const [key, value] of bounds) {
      assert.ok(Number.isSafeInteger(value) && value > 0, `${model}: ${key} is ${value}`)
    }
  }
})
