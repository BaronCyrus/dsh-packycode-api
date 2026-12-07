/** Packy's Gemini group and the thinking presets supported by the official ACP client. */
export const GEMINI_GROUP = 'gemini'
export const GEMINI_NEON_ID = 'gemini-4-neon'

const MEDIUM_ONLY = Object.freeze(['medium'])
export const ANTIGRAVITY_MODELS = Object.freeze({
  'gemini-4-carbon': Object.freeze({ name: 'Gemini 4 Carbon', defaultEffort: 'medium', efforts: MEDIUM_ONLY, maxOutputTokens: 32_768 }),
  'gemini-4-hydrogen': Object.freeze({ name: 'Gemini 4 Hydrogen', defaultEffort: 'medium', efforts: MEDIUM_ONLY, maxOutputTokens: 65_536 }),
  [GEMINI_NEON_ID]: Object.freeze({ name: 'Gemini 4 Neon', defaultEffort: 'high', efforts: Object.freeze(['low', 'medium', 'high', 'xhigh']), maxOutputTokens: 65_536 }),
})

export const isAntigravityModel = id => Object.hasOwn(ANTIGRAVITY_MODELS, id)
