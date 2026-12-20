/**
 * Independent profile preferences for composer and settings balance reads.
 *
 * @module dsh-packycode-api/composer-settings
 */

import { fieldValue } from './preferences.js'

export const DEFAULT_SHOW_COMPOSER_BALANCE = true

/** Both surfaces retain their original behavior unless explicitly disabled. */
export function readComposerSettings(preference) {
  return {
    showComposerBalance: fieldValue(preference?.showComposerBalance) !== false,
    autoReadSettingsBalance: fieldValue(preference?.autoReadSettingsBalance) !== false,
  }
}

export function createComposerSettingsController({ readPreference, writePreference, isWritable }) {
  const current = () => readComposerSettings(readPreference?.())

  const status = () => ({
    writable: isWritable?.() === true,
    ...current(),
  })

  return Object.freeze({
    read: current,
    status,
    async update(patch = {}) {
      const next = {}
      for (const name of ['showComposerBalance', 'autoReadSettingsBalance']) {
        if (patch?.[name] !== undefined) next[name] = patch[name]
      }
      if (!Object.keys(next).length || Object.values(next).some(value => typeof value !== 'boolean')) {
        throw new Error('That PackyCode composer balance setting must be a boolean')
      }
      if (isWritable?.() !== true) {
        throw new Error('PackyCode settings are not writable in this profile')
      }
      try {
        await writePreference(next)
      } catch {
        throw new Error('PackyCode could not save the composer balance setting')
      }
      return status()
    },
  })
}
