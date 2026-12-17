/**
 * Fast mode (`service_tier: "priority"`) for PackyCode's GPT Responses models.
 *
 * OpenAI renamed Priority processing to Fast mode; official Codex CLI declares
 * Fast mode with `service_tiers: [{ id: "priority", name: "Fast" }]`, and
 * PackyCode's gateway passes `service_tier` through on enabled channels while
 * billing `fast` under the `priority` tier ratio. Live checks against
 * `cf.api.fan/v1/responses` confirmed `gpt-6.2-sol` and `gpt-6.3-astra` accept
 * `priority`.
 *
 * Off by default because Fast mode carries a higher token billing multiplier.
 *
 * @module dsh-packycode-api/gpt-fast-mode
 */

import { fieldValue } from './preferences.js'

/** Shared between the host and the browser so retired selections cannot enable GPT controls. */
export const GPT_TITLE = Object.freeze({ model: 'gpt-6.2-sol', effort: 'low' })
export const GPT_MODEL_IDS = Object.freeze([GPT_TITLE.model, 'gpt-6.3-astra'])

/** Fast mode is opt-in so standard token pricing stays the default. */
export const DEFAULT_GPT_FAST_MODE = false

/** Wire value sent as `service_tier` when GPT Fast mode is enabled. */
export const GPT_FAST_SERVICE_TIER = 'priority'

/** Both Codex groups require the vendor client. Other GPT channels retain DSH's HTTP agent. */
export const usesCodexCli = groups => Array.isArray(groups) && groups.some(name => name === 'codex' || name === 'codex-sale')

/**
 * Whether `model` (an id or pi-ai model descriptor) is a PackyCode GPT
 * Responses chat model that can take Fast mode. Image engines (`gpt-image-*`)
 * and non-GPT Responses models (DeepSeek, Grok, Hy4) return false.
 */
export function isGptResponsesModel(model) {
  if (typeof model === 'string') return GPT_MODEL_IDS.includes(model)
  return model?.api === 'openai-responses' && GPT_MODEL_IDS.includes(model.id)
}

/**
 * Add `service_tier: "priority"` to a Responses request payload without
 * mutating the input or overriding a tier a caller already supplied.
 * @param payload - the Responses request body pi-ai built.
 * @returns the body to send.
 */
export function withGptFastMode(payload) {
  if (payload === null || typeof payload !== 'object' || payload.service_tier !== undefined) return payload
  return { ...payload, service_tier: GPT_FAST_SERVICE_TIER }
}

/**
 * pi-ai options that enable GPT Fast mode on both `stream()` and
 * `streamSimple()`. `streamSimple` drops `serviceTier` in `buildBaseOptions`,
 * so chaining `onPayload` ahead of any caller hook ensures the wire body
 * carries `service_tier` while still giving a caller's `onPayload` the last word.
 * @param options - the request's pi-ai options.
 * @returns options that apply GPT Fast mode on the way out.
 */
export function withGptFastModeOptions(options) {
  return {
    ...options,
    serviceTier: options?.serviceTier ?? GPT_FAST_SERVICE_TIER,
    onPayload: async (payload, model) => {
      const fast = withGptFastMode(payload)
      return await options?.onPayload?.(fast, model) ?? fast
    },
  }
}

/** Read whether GPT Fast mode is enabled from a preference snapshot (off by default). */
export function readGptFastMode(preference) {
  return fieldValue(preference?.gptFastMode) === true
}
