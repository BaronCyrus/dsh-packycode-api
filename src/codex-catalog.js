/** Private Codex catalog for the PackyCode Responses provider. */
import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PACKYCODE_MODELS } from './catalog.js'
import { codexEnvironment } from './codex-binary.js'
import { isGptResponsesModel } from './gpt-fast-mode.js'

const execute = promisify(execFile)
const UNAVAILABLE = '当前 Codex CLI 无法提供该模型的长上下文配置。请更新 Codex CLI，或在模型菜单选择 272K。 / Update Codex CLI or select 272K in the model menu.'

// The gateway lists model ids without context sizes. A fallback entry in
// Codex 0.178 caps model_context_window at 272k, even when set explicitly.
export function codexCatalogPath({ model, contextWindow }, home) {
  if (contextWindow <= 272_000 || !isGptResponsesModel(model)) return
  return join(home, 'packycode-models.json')
}

/** Keep the selected binary's own model instructions. Only use capabilities
 * supported on the custom Responses route, including its direct tool protocol. */
export function codexProviderCatalog({ model, contextWindow, tools }, bundled) {
  const descriptor = PACKYCODE_MODELS.find(m => m.id === model)
  const native = bundled?.models?.find(m => m.slug === model)
  if (!isGptResponsesModel(descriptor) || !Number.isSafeInteger(contextWindow)
    || contextWindow < 1 || contextWindow > descriptor.contextWindow || !native) throw new Error(UNAVAILABLE)
  const messages = native.model_messages
  const template = messages?.instructions_template ?? native.base_instructions
  if (typeof template !== 'string' || !template.trim()) throw new Error(UNAVAILABLE)

  return { models: [{
    slug: descriptor.id, display_name: descriptor.name, visibility: 'list', supported_in_api: true, priority: 0,
    ...(messages?.instructions_template ? { model_messages: messages } : { base_instructions: template }),
    default_reasoning_level: native.default_reasoning_level,
    supported_reasoning_levels: native.supported_reasoning_levels ?? [],
    service_tiers: native.service_tiers ?? [],
    input_modalities: descriptor.input,
    shell_type: 'unified_exec', tool_mode: 'direct', support_verbosity: false,
    ...(tools && native.apply_patch_tool_type ? { apply_patch_tool_type: native.apply_patch_tool_type } : {}),
    truncation_policy: { mode: 'bytes', limit: 10_000 }, experimental_supported_tools: [],
    context_window: contextWindow, max_context_window: descriptor.contextWindow,
    // Sol and Astra reserve up to 128k of the full window for output. Let
    // Codex compact earlier on smaller windows, never later than max input.
    auto_compact_token_limit: Math.min(Math.floor(contextWindow * 0.9), descriptor.contextWindow - descriptor.maxTokens),
    effective_context_window_percent: native.effective_context_window_percent ?? 95,
  }] }
}

/** Run the local catalog export in the new, empty CLI home, before writing
 * provider configuration. No key or project directory goes to this command. */
export async function writeCodexCatalog(spec, home, run = execute) {
  const file = codexCatalogPath(spec, home)
  if (!file) return
  const { binary, signal } = spec
  const wrapper = process.platform !== 'win32' && binary.endsWith('.js')
  const env = codexEnvironment(home, binary)
  if (wrapper) env.ELECTRON_RUN_AS_NODE = '1'
  const args = ['debug', 'models', '--bundled']
  try {
    signal?.throwIfAborted()
    const { stdout } = await run(wrapper ? process.execPath : binary, wrapper ? [binary, ...args] : args, {
      cwd: home, env, signal, shell: false, windowsHide: true, timeout: 10_000, maxBuffer: 8 * 1024 * 1024,
      killSignal: 'SIGKILL',
    })
    const catalog = codexProviderCatalog(spec, JSON.parse(stdout))
    await writeFile(file, JSON.stringify(catalog), { mode: 0o600, flag: 'wx', signal })
  } catch {
    signal?.throwIfAborted()
    throw new Error(UNAVAILABLE)
  }
}
