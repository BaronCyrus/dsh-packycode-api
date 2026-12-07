/** Packy's Gemini catalog with the effort presets exposed by the official ACP client. */
export const ANTIGRAVITY_MODELS = Object.freeze({
  'gemini-4-carbon': Object.freeze({ name: 'Gemini 4 Carbon', effort: 'medium', maxOutputTokens: 32_768 }),
  'gemini-4-hydrogen': Object.freeze({ name: 'Gemini 4 Hydrogen', effort: 'medium', maxOutputTokens: 65_536 }),
  'gemini-4-neon': Object.freeze({ name: 'Gemini 4 Neon', effort: 'high', maxOutputTokens: 65_536 }),
  'gemini-4-argon': Object.freeze({ name: 'Gemini 4 Argon', effort: 'medium', maxOutputTokens: 65_536 }),
  'gemini-3.8-flash': Object.freeze({ name: 'Gemini 3.8 Flash', effort: 'medium', maxOutputTokens: 65_536 }),
})

export const isAntigravityModel = id => Object.hasOwn(ANTIGRAVITY_MODELS, id)
