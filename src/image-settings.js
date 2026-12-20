import { DEFAULT_IMAGE_MODEL, IMAGE_MODELS, IMAGE_MODEL_IDS, RETIRED_IMAGE_MODELS, validateImageOptions } from './image-models.js'
import { fieldValue } from './preferences.js'
import { readComposerSettings } from './composer-settings.js'

export function readImagePreference(value = {}) {
  const saved = fieldValue(value.imageModel)
  const model = Object.hasOwn(RETIRED_IMAGE_MODELS, saved) ? RETIRED_IMAGE_MODELS[saved] : saved
  const imageModel = IMAGE_MODEL_IDS.includes(model) ? model : DEFAULT_IMAGE_MODEL
  const quality = fieldValue(value.imageQuality)
  return {
    imageEnabled: fieldValue(value.imageEnabled) !== false,
    imageModel,
    imageQuality: IMAGE_MODELS[imageModel].includes(quality) ? quality : 'auto',
  }
}

/** No request is sent by a settings or credential mutation. */
export function createImageController({ ring, balance, groups, readPreference, writePreference, isWritable }) {
  let mounted
  let disposeTool
  let generation = 0
  let closed = false
  const preference = () => readImagePreference(readPreference())
  const reconcile = async () => {
    const current = ++generation
    const key = await ring.activeKey()
    if (closed || current !== generation) return
    const enabled = preference().imageEnabled && key !== undefined && mounted !== undefined
    if (enabled && disposeTool === undefined) disposeTool = mounted()
    if (!enabled && disposeTool !== undefined) { disposeTool(); disposeTool = undefined }
  }
  const status = async () => ({
    ...preference(),
    ...readComposerSettings(readPreference()),
    ...(await ring.list()),
    writable: isWritable() === true,
    available: mounted !== undefined,
    toolRegistered: disposeTool !== undefined,
    models: IMAGE_MODEL_IDS.map(id => ({ id, qualities: [...IMAGE_MODELS[id]] })),
  })
  return {
    preference,
    status,
    invalidateBalance: () => balance?.invalidate(),
    invalidateGroups: () => groups?.invalidate(),
    async readBalance({ force = false, signal } = {}) {
      if (balance === undefined) throw new Error('PackyCode image balance is unavailable in this runtime')
      try {
        const [value, state] = await Promise.all([balance.read({ force, signal }), ring.list()])
        return { ...value, activeId: state.activeId }
      } catch {
        throw new Error('PackyCode image balance could not be read')
      }
    },
    /**
     * Each image key's groups and the image engines they serve. Group names,
     * their public descriptions and per-engine booleans only; no key material.
     */
    async readGroups({ force = false, signal } = {}) {
      if (groups === undefined) throw new Error('PackyCode image key groups are unavailable in this runtime')
      try {
        const [value, state] = await Promise.all([groups.read({ force, signal }), ring.list()])
        return { ...value, activeId: state.activeId }
      } catch {
        throw new Error('PackyCode image key groups could not be read')
      }
    },
    reconcile,
    mount(register) {
      mounted = register
      closed = false
      void reconcile().catch(() => undefined)
      return () => {
        closed = true
        generation += 1
        mounted = undefined
        disposeTool?.()
        disposeTool = undefined
      }
    },
    async update(value = {}) {
      if (isWritable() !== true) throw new Error('PackyCode image settings are not writable in this profile')
      const patch = {}
      if (Object.hasOwn(value, 'imageEnabled')) {
        if (typeof value.imageEnabled !== 'boolean') throw new Error('PackyCode image switch must be a boolean')
        patch.imageEnabled = value.imageEnabled
      }
      if (Object.hasOwn(value, 'imageModel')) patch.imageModel = value.imageModel
      if (Object.hasOwn(value, 'imageQuality')) patch.imageQuality = value.imageQuality
      const next = { ...preference(), ...patch }
      // Changing engines resets an incompatible saved quality; explicit
      // incompatible choices are rejected before persisting anything.
      if (patch.imageModel !== undefined && patch.imageQuality === undefined
        && !IMAGE_MODELS[patch.imageModel]?.includes(next.imageQuality)) patch.imageQuality = next.imageQuality = 'auto'
      validateImageOptions({ model: next.imageModel, quality: next.imageQuality })
      try { await writePreference(patch) } catch { throw new Error('PackyCode could not save the image settings') }
      await reconcile()
      return status()
    },
    async mutate(operation, payload = {}) {
      const operations = {
        add: () => ring.add(payload.key, payload.label),
        rename: () => ring.rename(String(payload.id ?? ''), payload.label),
        remove: () => ring.remove(String(payload.id ?? '')),
        select: () => ring.select(String(payload.id ?? '')),
        enable: () => ring.enable(String(payload.id ?? '')),
      }
      if (!Object.hasOwn(operations, operation)) throw new Error('Unknown PackyCode image key operation')
      await operations[operation]()
      balance?.invalidate()
      // A renamed or reselected key keeps its groups; a new or removed one does not.
      if (operation === 'add' || operation === 'remove') groups?.invalidate()
      await reconcile()
      return status()
    },
  }
}
