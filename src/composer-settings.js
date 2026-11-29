/**
 * Profile preference for whether the chat composer shows PackyCode balances.
 *
 * @module dsh-packycode-api/composer-settings
 */

import { fieldValue } from './preferences.js'

export const DEFAULT_SHOW_COMPOSER_BALANCE = true

/** Read whether the chat composer should display remaining balances (on by default). */
export function readComposerSettings(preference) {
  return {
    showComposerBalance: fieldValue(preference?.showComposerBalance) !== false,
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
      if (typeof patch?.showComposerBalance !== 'boolean') {
        throw new Error('That PackyCode composer balance setting must be a boolean')
      }
      if (isWritable?.() !== true) {
        throw new Error('PackyCode settings are not writable in this profile')
      }
      try {
        await writePreference({ showComposerBalance: patch.showComposerBalance })
      } catch {
        throw new Error('PackyCode could not save the composer balance setting')
      }
      return status()
    },
  })
}
