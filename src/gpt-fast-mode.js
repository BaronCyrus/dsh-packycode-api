/**
 * Fast mode (`service_tier: "priority"`) for PackyCode's GPT Responses models.
 *
 * OpenAI renamed Priority processing to Fast mode; official Codex CLI declares
 * Fast mode with `service_tiers: [{ id: "priority", name: "Fast" }]`, and
 * PackyCode's gateway passes `service_tier` through on enabled channels while
 * billing `fast` under the `priority` tier ratio. Live checks against
 * `cf.api.fan/v1/responses` confirmed `gpt-6.2-sol` and `gpt-6.3-astra` accept
 * `priority`, whereas an upstream channel for `gpt-6.1-terra` rejected
 * `service_tier: "fast"` with HTTP 400 (`Unsupported service_tier: fast`).
 * Using `"priority"` therefore works across the GPT catalog and matches Codex.
 *
 * Off by default because Fast mode carries a higher token billing multiplier.
 *
 * @module dsh-packycode-api/gpt-fast-mode
 */

import { fieldValue } from './preferences.js'

/** Fast mode is opt-in so standard token pricing stays the default. */
export const DEFAULT_GPT_FAST_MODE = false

/** Wire value sent as `service_tier` when GPT Fast mode is enabled. */
export const GPT_FAST_SERVICE_TIER = 'priority'

/**
 * Whether `model` (an id or pi-ai model descriptor) is a PackyCode GPT
 * Responses chat model that can take Fast mode. Image engines (`gpt-image-*`)
 * and non-GPT Responses models (DeepSeek, Grok, Hy4) return false.
 */
export function isGptResponsesModel(model) {
  if (typeof model === 'string') return model.startsWith('gpt-') && !model.startsWith('gpt-image-')
  return model?.api === 'openai-responses'
    && typeof model.id === 'string'
    && model.id.startsWith('gpt-')
    && !model.id.startsWith('gpt-image-')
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

/** Read the GPT settings snapshot from preferences. */
export function readGptSettings(preference) {
  return {
    gptFastMode: readGptFastMode(preference),
  }
}

export function createGptSettingsController({ readPreference, writePreference, isWritable }) {
  const current = () => readGptSettings(readPreference?.())

  const status = () => ({
    writable: isWritable?.() === true,
    ...current(),
    serviceTier: GPT_FAST_SERVICE_TIER,
  })

  return Object.freeze({
    read: current,
    status,
    async update(patch = {}) {
      if (typeof patch?.gptFastMode !== 'boolean') {
        throw new Error('That PackyCode GPT fast mode setting must be a boolean')
      }
      if (isWritable?.() !== true) {
        throw new Error('PackyCode settings are not writable in this profile')
      }
      try {
        await writePreference({ gptFastMode: patch.gptFastMode })
      } catch {
        throw new Error('PackyCode could not save the GPT fast mode setting')
      }
      return status()
    },
  })
}
