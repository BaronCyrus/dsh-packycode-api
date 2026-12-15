/** Profile preferences shared by the GPT model menu and the host route. */
import { GPT_FAST_SERVICE_TIER, readGptFastMode } from './gpt-fast-mode.js'
import { fieldValue } from './preferences.js'

// 1M keeps the model's entire catalog window (currently 1,050,000 tokens).
export const DEFAULT_GPT_CONTEXT_WINDOW = '1m'
const LIMITS = Object.freeze({ '272k': 272_000, '400k': 400_000, '1m': undefined })
export const GPT_CONTEXT_WINDOWS = Object.freeze(Object.keys(LIMITS))

export function gptContextLimit(window) {
  return GPT_CONTEXT_WINDOWS.includes(window) ? LIMITS[window] : undefined
}

export function readGptSettings(preference) {
  const window = fieldValue(preference?.gptContextWindow)
  return {
    gptFastMode: readGptFastMode(preference),
    gptContextWindow: GPT_CONTEXT_WINDOWS.includes(window) ? window : DEFAULT_GPT_CONTEXT_WINDOW,
  }
}

export function createGptSettingsController({ readPreference, writePreference, isWritable, onChange }) {
  const current = () => readGptSettings(readPreference?.())
  let appliedWindow = current().gptContextWindow
  const reconcile = () => {
    const { gptContextWindow } = current()
    if (gptContextWindow === appliedWindow) return
    appliedWindow = gptContextWindow
    onChange?.()
  }
  const status = () => ({
    writable: isWritable?.() === true,
    ...current(),
    serviceTier: GPT_FAST_SERVICE_TIER,
  })

  return Object.freeze({
    read: current,
    status,
    reconcile,
    async update(patch = {}) {
      const hasFast = patch?.gptFastMode !== undefined
      const hasWindow = patch?.gptContextWindow !== undefined
      if (!hasFast && !hasWindow) throw new Error('That PackyCode GPT setting is not supported')
      if (hasFast && typeof patch.gptFastMode !== 'boolean') {
        throw new Error('That PackyCode GPT fast mode setting must be a boolean')
      }
      if (hasWindow && !GPT_CONTEXT_WINDOWS.includes(patch.gptContextWindow)) {
        throw new Error('That PackyCode GPT context window is not supported')
      }
      if (isWritable?.() !== true) throw new Error('PackyCode settings are not writable in this profile')
      try {
        await writePreference({
          ...(hasFast ? { gptFastMode: patch.gptFastMode } : {}),
          ...(hasWindow ? { gptContextWindow: patch.gptContextWindow } : {}),
        })
      } catch {
        throw new Error(hasWindow ? 'PackyCode could not save the GPT context window' : 'PackyCode could not save the GPT fast mode setting')
      }
      reconcile()
      return status()
    },
  })
}
