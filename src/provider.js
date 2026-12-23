/**
 * The PackyCode pi-ai provider, built in code so the user configures no route.
 *
 * `createProvider` dispatches on `model.api`, which is what lets one route
 * carry Responses, Anthropic Messages and native Gemini models — the gateway
 * refuses some of them over other protocols.
 *
 * @module dsh-packycode-api/provider
 */

import { createProvider } from '@earendil-works/pi-ai'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'

import { PACKYCODE_MODELS } from './catalog.js'
import { createClaudeApi } from './claude-api.js'
import { DEFAULT_API_HOST, DISPLAY_NAME, PROVIDER } from './constants.js'
import { createAntigravityTransport } from './antigravity-transport.js'
import { isGptResponsesModel, withGptFastModeOptions } from './gpt-fast-mode.js'
import { HY4_MODEL_ID, withHy4Identity } from './hy4-identity.js'
import { redactSecrets } from './secret-redactor.js'
import {
  CLI_MARK,
  classifyAnthropicPolicy,
  classifyCliOutdated,
  classifyCliUnavailable,
  classifyClientPolicy,
  classifyGatewayFailure,
  classifyTestMessagePolicy,
  explainAnthropicPolicyFailure,
  explainCliClientPolicyFailure,
  explainCliOutdated,
  explainCliStartupFailure,
  explainCliUnavailable,
  explainClientPolicyFailure,
  explainTestMessagePolicyFailure,
  normalizeFailureMessage,
} from './failures.js'

const TERMINAL_EVENTS = new Set(['error', 'done'])

/**
 * A plugin-authored sentence for failures no retry can clear, or undefined.
 * Each carries no status token, so DSH shows it once instead of retrying.
 */
function explainFinalFailure(text) {
  if (classifyAnthropicPolicy(text)) return explainAnthropicPolicyFailure(text)
  const startup = explainCliStartupFailure(text)
  if (startup !== undefined) return startup
  if (classifyCliUnavailable(text)) return explainCliUnavailable(text)
  if (classifyCliOutdated(text)) return explainCliOutdated(text)
  if (classifyTestMessagePolicy(text)) return explainTestMessagePolicyFailure()
  // A client-policy refusal is about this client, not this key: explain it
  // and leave the ring alone. The official CLI's own refusal gets other advice.
  if (classifyClientPolicy(text)) return text.includes(CLI_MARK) ? explainCliClientPolicyFailure(text) : explainClientPolicyFailure()
  return undefined
}

/**
 * The api-key method pi-ai consults before it honours a request's `apiKey`
 * override. Resolution itself stays empty: this plugin authenticates from its
 * own key ring through the adapter, and ambient `PACKY_CODE_API_KEY` discovery
 * is disabled at the adapter's auth context.
 * @returns the provider auth for this route.
 */
function keyRingAuth() {
  return {
    apiKey: {
      name: DISPLAY_NAME,
      resolve: () => Promise.resolve({ auth: {}, source: DISPLAY_NAME }),
    },
  }
}

/**
 * Build the route's pi-ai provider (unguarded; the plugin wraps its streams).
 * @param options - `claudeCli`, the Claude Code CLI transport selector for
 *   keys whose Claude group only serves the official client; `codexCli`,
 *   the equivalent selector for GPT; `gptFastMode`,
 *   a boolean or predicate returning whether a GPT Responses request should
 *   send `service_tier: "priority"`.
 */
export function createPackyCodeProvider({ claudeCli, codexCli, antigravity = createAntigravityTransport(), gptFastMode } = {}) {
  const provider = createProvider({
    id: PROVIDER,
    name: DISPLAY_NAME,
    baseUrl: DEFAULT_API_HOST,
    auth: keyRingAuth(),
    models: PACKYCODE_MODELS,
    api: {
      'openai-responses': openAIResponsesApi(),
      'anthropic-messages': createClaudeApi({ cli: claudeCli }),
      // agy owns every Gemini request, including Carbon, titles and retries.
      'google-generative-ai': { stream: antigravity.stream, streamSimple: antigravity.stream },
    },
  })
  // Only GPT's Responses route requires prompt_cache_key here. Sending it
  // to Grok makes the gateway return a misleading upstream API-key error,
  // and the prefix caches of DeepSeek and Hy4 hit without it.
  // pi-ai's public cacheRetention option omits this field without changing
  // the model, protocol, reasoning, session headers, or credential source.
  // Hy4 is also told who made it: DSH's system prompt names only the harness.
  // GPT models optionally send `service_tier: "priority"` when Fast mode is on.
  const requestOptions = (model, options) => {
    const cached = model.api === 'openai-responses' && !model.id.startsWith('gpt-')
      ? { ...options, cacheRetention: 'none' }
      : options
    if (model.id === HY4_MODEL_ID) return withHy4Identity(cached)
    const fast = typeof gptFastMode === 'function' ? gptFastMode(model, options) === true : gptFastMode === true
    return fast && isGptResponsesModel(model) ? withGptFastModeOptions(cached) : cached
  }
  const invoke = (method, model, context, options) => {
    const prepared = requestOptions(model, options)
    if (isGptResponsesModel(model) && codexCli?.choose(prepared?.apiKey)) {
      return codexCli.stream(model, context, prepared)
    }
    return provider[method](model, context, prepared)
  }
  return Object.freeze({
    ...provider,
    stream: (model, context, options) => invoke('stream', model, context, options),
    streamSimple: (model, context, options) => invoke('streamSimple', model, context, options),
  })
}

/**
 * Observe a pi-ai event stream and hand a key-level failure to the plugin.
 *
 * pi-ai reports request failures as terminal events carrying the assistant
 * message's `errorMessage`, and transport failures as thrown errors. Both are
 * classified here; the substituted sentence is what makes the harness's retry
 * policy re-run the step, which is the mechanism that reaches the next key. A
 * thrown failure is only attributed to the key when no chunk arrived: a stream
 * that broke mid-answer had already been accepted by the gateway.
 * @param stream - the pi-ai event stream.
 * @param options - the request's key, the key failure sink and an optional
 *   callback for the route to recognize a rewritten terminal failure.
 * @returns the same stream, with key-level failures classified and rewritten.
 */
export function guardKeyRotation(stream, { onKeyFailure, onClassifiedFailure, key } = {}) {
  if (stream === null || typeof stream !== 'object') return stream
  let observed = false

  const report = (kind, message) => onKeyFailure?.(kind, message, key)

  const inspect = value => {
    if (value === null || typeof value !== 'object' || !TERMINAL_EVENTS.has(value.type)) return value
    // An upstream can echo credentials in its error body. Redact the whole
    // message before classification, host rendering or diagnostic truncation.
    for (const carrierKey of ['error', 'message']) {
      const carrier = value[carrierKey]
      if (typeof carrier?.errorMessage !== 'string') continue
      const safe = redactSecrets(carrier.errorMessage, key === undefined ? [] : [key])
      if (safe !== carrier.errorMessage) value = { ...value, [carrierKey]: { ...carrier, errorMessage: safe } }
    }
    for (const carrierKey of ['error', 'message']) {
      const carrier = value[carrierKey]
      if (carrier === null || typeof carrier !== 'object') continue
      const explained = explainFinalFailure(carrier.errorMessage)
      const kind = explained === undefined ? classifyGatewayFailure(carrier.errorMessage) : undefined
      if (explained === undefined && kind === undefined) continue
      if (kind !== undefined) report(kind, carrier.errorMessage)
      const errorMessage = explained ?? normalizeFailureMessage(carrier.errorMessage, kind)
      onClassifiedFailure?.(errorMessage, kind)
      return { ...value, [carrierKey]: { ...carrier, errorMessage } }
    }
    return value
  }

  return new Proxy(stream, {
    get(target, prop, receiver) {
      if (prop === Symbol.asyncIterator) {
        return () => {
          const iterator = Reflect.get(target, Symbol.asyncIterator).call(target)
          return {
            next: async (...args) => {
              try {
                const item = await iterator.next(...args)
                observed = true
                if (item === null || typeof item !== 'object' || item.done === true) return item
                const value = inspect(item.value)
                return value === item.value ? item : { ...item, value }
              } catch (error) {
                const original = error instanceof Error ? error.message : String(error)
                const text = redactSecrets(original, key === undefined ? [] : [key])
                const cause = text === original ? error : new Error(text)
                // The policy refusal is worth explaining even mid-stream; a
                // key fault is only the key's when nothing was answered yet.
                const explained = explainFinalFailure(text)
                if (explained !== undefined) throw new Error(explained, { cause })
                const kind = observed ? undefined : classifyGatewayFailure(text)
                if (kind !== undefined) {
                  report(kind, text)
                  throw new Error(normalizeFailureMessage(text, kind), { cause })
                }
                if (text !== original) throw cause
                throw error
              }
            },
            ...(typeof iterator.return === 'function' ? { return: (...args) => iterator.return(...args) } : {}),
            ...(typeof iterator.throw === 'function' ? { throw: (...args) => iterator.throw(...args) } : {}),
          }
        }
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}
