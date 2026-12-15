// Keep the 0.3 host and its peer dependencies isolated from the 0.2 development host.
import { createRequire } from 'node:module'

export const hostRequire = createRequire(import.meta.url)
export { Context } from '@deepseek-ai/cordis'
export { composeEntries, evaluatePluginCompatibility, getDshRuntimeVersion, loadProfileDirectory } from '@deepseek-ai/dsh-app-boot'
export { ConnectionAuthentication, HostConnectionService, serverResponseSchema } from '@deepseek-ai/dsh-client-connection'
export { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
export { createUserMessage, LlmRuntime } from '@deepseek-ai/dsh-llm'
export { ToolRuntime } from '@deepseek-ai/dsh-tools'
export { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
