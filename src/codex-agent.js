/** DSH owns permission prompts and questions. Codex alone executes native tools. */
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { questionsFor } from './claude-agent-tools.js'
import { presentCodexCall, presentCodexResult } from './codex-tool-presentation.js'

export const CODEX_TOOL = 'codex_cli'
export const CODEX_CALL_PREFIX = 'codex_item_'
const PENDING = 'This Codex activity no longer belongs to the active turn.'
const NO_PERMISSIONS = { permissions: {}, scope: 'turn' }

// DSH 0.4 can replace even the last tool result on overflow. Only the
// initiating session's committed replacement can attest to that receipt.
// Never infer it from quoted tool output in the summary.
function compactedReceipt(session, checkpoint) {
  const compactionId = checkpoint.source?.compactionId
  if (!compactionId || !checkpoint.id || !session.surface?.nodes || !session.eventAt) return
  const seq = session.surface.nodes.findLast(seq => session.eventAt(seq)?.data?.id === checkpoint.id)
  if (seq === undefined) return
  const event = session.eventAt(seq)
  const op = event.surfaceOp
  if (event.type !== 'user/message' || event.data.source?.kind !== 'compact-checkpoint'
    || event.data.source.compactionId !== compactionId || op?.op !== 'replace'
    || !event.sourceEventSeqs?.includes(op.endSeq)) return
  const end = session.eventAt(op.endSeq)
  if (end?.type === 'tool/result') return end.data.message
}

/** Put the actual operation first. The desktop approval panel has limited space,
 * and Codex also sends identifiers, parsed command summaries and rule proposals.
 * This bridge accepts a single action only, never a persistent rule change. */
function approvalDetails(params, changes) {
  const lines = []
  if (params.command) lines.push(params.command)
  if (params.cwd) lines.push('cwd  ' + params.cwd)
  if (params.networkApprovalContext) lines.push(JSON.stringify(params.networkApprovalContext))
  if (params.permissions) lines.push(JSON.stringify(params.permissions))
  if (changes) lines.push(JSON.stringify(changes, null, 2))
  if (params.reason) lines.push(params.reason)
  return lines.join('\n')
}

/** Respect effective overrides, including pending plans. Unrecognized presets never confer full access. */
export function codexAccess(agent, id, serviceFor) {
  if (!agent?.session || String(agent.session.id) !== id) return {}
  const session = agent.session
  const approval = serviceFor(agent, 'approval')
  if (typeof approval?.request !== 'function') return {}
  const plans = serviceFor(agent, 'planMode')
  const state = plans?.get?.(agent)
  const plan = !!plans && (state?.active !== false || state?.pending === true)
  const presets = serviceFor(agent, 'permissionPresets')
  const preset = presets?.current?.(session)
  const spec = presets?.resolve?.(preset) ?? presets?.presets?.[preset]
  const policy = approval.overrideOf?.(session) ?? approval.config?.policy ?? spec?.approval
  const service = serviceFor(agent, 'sandboxPolicy')
  const box = service ? service.resolve({ session })?.mode : spec?.sandbox
  let sandbox = 'read-only'
  if (!plan && box === 'workspace-write') sandbox = box
  if (!plan && box === 'danger-full-access' && preset === box && spec?.sandbox === box
    && spec.approval === 'never' && policy === 'never') sandbox = box
  return {
    sandbox, plan, preset, policy,
    // Only wake DSH for user steering. The host still owns admission, queue
    // edits and attachment preparation before we can send any of the input.
    hasSteering: () => agent.session === session && agent.inbox?.nextStep?.some(m => m.source?.kind === 'user'),
    async respond(method, params, signal, item) {
      if (signal.aborted || agent.session !== session) return
      if (method === 'item/tool/requestUserInput') {
        const ui = serviceFor(agent, 'userQuestions')
        if (!ui?.ask || !params.questions?.length || params.questions.some(q => q.isSecret)) return { answers: {} }
        const result = await ui.ask({ questions: questionsFor(params), agent, signal })
        const answers = {}
        for (const [index, question] of params.questions.entries()) {
          const answer = result?.answers?.find(a => a.id === 'q' + (index + 1))
          const custom = answer?.custom?.trim()
          if (custom || answer?.selected?.length) answers[question.id] = { answers: custom ? [custom] : answer.selected }
        }
        return { answers: signal.aborted ? {} : answers }
      }
      const permissions = method === 'item/permissions/requestApproval'
      const command = method === 'item/commandExecution/requestApproval'
      const file = method === 'item/fileChange/requestApproval'
      if (!permissions && !command && !file) return
      const denied = permissions ? NO_PERMISSIONS : { decision: 'decline' }
      // A grant for a session or a modified rule is never a one-time action.
      if (plan || params.grantRoot || (command && !params.command && !params.networkApprovalContext)
        || (file && !item?.changes?.length) || (permissions && !params.permissions)) return denied
      const details = approvalDetails(params, file ? item.changes : undefined)
      if (details.length > 32_768) return denied
      const reason = (permissions ? 'Codex CLI requests access for this turn.' : 'Codex CLI requests access for one action.') + '\n' + details
      const answer = await approval.request({
        agent, signal, toolName: CODEX_TOOL, reason,
        displayReason: { zh: (permissions ? 'Codex CLI 为本轮请求额外权限。' : 'Codex CLI 请求单次授权。') + '\n' + details, en: reason },
      })
      if (answer !== 'allowed-once' || signal.aborted || agent.session !== session) return denied
      return permissions ? { permissions: params.permissions, scope: 'turn' } : { decision: 'accept' }
    },
  }
}

/** Single-use receipts only. Even a fabricated model call cannot initiate a shell or file operation. */
export function createCodexBridge({ serviceFor }) {
  const bindings = new Map()
  function detach(id) {
    const binding = bindings.get(id)
    if (!binding) return
    bindings.delete(id)
    binding.ticket = undefined
    try { binding.dispose() } catch { /* agent disposed */ }
  }
  function attach(agent) {
    const id = agent.session.id
    if (bindings.get(id)?.agent === agent) return
    detach(id)
    const tools = agent.ctx?.tools
    if (!tools?.register || tools.get?.(CODEX_TOOL, agent)) return
    const binding = { agent }
    binding.dispose = tools.register(defineTool({
      name: CODEX_TOOL,
      description: 'Show a completed local Codex CLI action. This read-only receipt cannot execute commands or make changes. Only the PackyCode transport supplies receipts.',
      parameters: {
        activity: { type: 'string', required: true },
        detail: { type: 'string', required: true },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: {
          text: { type: 'string', required: true },
          meta: { type: 'object', required: true, additionalProperties: true },
        } },
        render: (_args, value) => [{ type: 'text', text: value.text }],
        presentationMeta: (_args, value) => value.meta,
      },
      presentCall: presentCodexCall,
      presentResult: presentCodexResult,
      async execute(args, exec) {
        const ticket = binding.ticket
        if (!ticket || exec.agent !== agent || exec.callId !== ticket.id || exec.signal?.aborted
          || !isDeepStrictEqual(args, ticket.args) || bindings.get(id) !== binding) throw new Error(PENDING)
        binding.ticket = undefined
        return { text: ticket.text, meta: ticket.meta }
      },
    }))
    bindings.set(id, binding)
  }
  return {
    attach, detach,
    close() { for (const id of bindings.keys()) detach(id) },
    access(agent, request) {
      const access = codexAccess(agent, request.sessionId, serviceFor)
      const binding = bindings.get(agent?.session?.id)
      if (binding && binding.agent === agent && request.codexTool && access.respond) {
        access.compactedReceipt = checkpoint => compactedReceipt(agent.session, checkpoint)
        access.receipt = (args, text, meta) => {
          if (bindings.get(agent.session.id) !== binding) throw new Error(PENDING)
          const id = CODEX_CALL_PREFIX + randomUUID()
          binding.ticket = { id, args: structuredClone(args), text, meta }
          return { id, args }
        }
      }
      return access
    },
  }
}
