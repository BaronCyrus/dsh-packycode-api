/** Evidence scoped to one Codex prompt. No prompts, tool output or native IDs enter diagnostics. */
import { randomUUID } from 'node:crypto'
import { isCodexAction } from './codex-tool-presentation.js'
import { classifyClientPolicy, classifyGatewayFailure, classifyTestMessagePolicy } from './failures.js'
import { redactSecrets } from './secret-redactor.js'

const CONNECTIONS = ['httpConnectionFailed', 'responseStreamConnectionFailed', 'responseStreamDisconnected']
const HTTP_ERRORS = [...CONNECTIONS, 'responseTooManyFailedAttempts']
const info = error => error?.codexErrorInfo ?? error?.data?.codexErrorInfo
const httpStatus = n => Number.isInteger(n) && n >= 400 && n < 600

function structuredStatus(error) {
  const data = info(error)
  for (const name of HTTP_ERRORS) {
    const status = data?.[name]?.httpStatusCode
    if (httpStatus(status)) return status
  }
}

function details(error, previous, key) {
  return redactSecrets([error?.message, error?.additionalDetails, error?.data?.additionalDetails,
    previous?.message, previous?.additionalDetails, previous?.data?.additionalDetails]
    .filter(value => typeof value === 'string').join('\n'), [key])
}

/** The terminal frame can be generic even when the error notification names the HTTP failure. */
export function codexFailureFacts(error, key, previous) {
  const detail = details(error, previous, key)
  const status = structuredStatus(error) ?? structuredStatus(previous)
    ?? Number(/(?:^|\b(?:status|http)(?:\s+code)?[\s:=]+)([45]\d\d)\b/imu.exec(detail)?.[1])
  // Only the gateway's ULID is useful to support. Do not project free-form diagnostic text.
  const requestId = /\b(?:[Rr]equest|REQUEST)[ _-]*[Ii][Dd][\s:=]+([0-7][0-9A-HJKMNP-TV-Z]{25})\b/u.exec(detail)?.[1]
  return {
    policy: classifyClientPolicy(detail),
    ...(classifyTestMessagePolicy(detail) ? { testMessage: true } : {}),
    ...(/usage_not_included|usage not included in your plan/iu.test(detail) ? { planAccess: true } : {}),
    ...(httpStatus(status) ? { status } : {}),
    ...(requestId && !key?.includes(requestId) ? { requestId } : {}),
  }
}

/** Only a failed native turn may qualify. Never retry a refusal, a rejected RPC or an unknown error. */
export function transientCodexFailure(error, previous, key) {
  const detail = details(error, previous, key)
  if (classifyGatewayFailure(detail) || classifyClientPolicy(detail) || classifyTestMessagePolicy(detail)
    || /\b4\d\d\b|forbidden|unauthorized|usage[_ ]not[_ ]included/iu.test(detail)) return false
  let transient = false
  for (const frame of [error, previous]) {
    const data = info(frame)
    if (data == null || data === 'other') {
      // 0.178 reports these two transport failures as "other", without an HTTP status.
      if (/^stream disconnected before completion: (?:error sending request\b|stream closed before response\.completed\b)/iu.test(frame?.message)) transient = true
      continue
    }
    const kind = CONNECTIONS.find(name => data[name] != null)
    if (!kind || typeof data[kind] !== 'object' || Object.keys(data).length !== 1) return false
    const status = data[kind].httpStatusCode
    if (status !== null && ![502, 503, 504].includes(status)) return false
    transient = true
  }
  return transient
}

/** A willRetry notice concerns the CLI's current model request, before it
 * backs off. Never start a new turn for an HTTP refusal. */
export function allowNativeRetry(error, key, facts, progress) {
  const text = details(error, undefined, key)
  if (facts.testMessage || facts.planAccess || classifyGatewayFailure(text)) return false
  if (facts.status === 403) {
    // The intermittent standard-Codex message also includes a generic
    // redistribution warning. That warning on its own is not sufficient.
    return facts.policy && progress.canRetryRequest
      && /请使用标准\s*codex\s*客户端/iu.test(text)
      && !/反滥用|anti-abuse|only accessible via|only accepts requests from|\b(?:401|402|429)\b/iu.test(text)
  }
  // The CLI owns the in-turn retry budget. The plugin's empty-input fallback
  // is disabled after the first notice, independently of later native attempts.
  if (facts.policy || !progress.canContinue || /\b4\d\d\b|forbidden|unauthorized/iu.test(text)) return false
  return [502, 503, 504].includes(facts.status) || transientCodexFailure(error, undefined, key)
}

/** Register before the RPC write. A steer response confirms admission only.
 * Both item notifications may echo the same input, including before the RPC response. */
export function codexProgress({ sandbox, observeSteering }, lateCount) {
  const clientUserMessageId = randomUUID()
  const pending = new Map()
  const running = new Set()
  let recorded = false, confirmed = 0
  let blocked = false, readOnly = true
  // A rejected HTTP request has no response to replay. A broken stream
  // might already have delivered output, so only read-only work qualifies.
  const settled = () => recorded && !blocked && !pending.size && !running.size
  if (lateCount) pending.set(clientUserMessageId, lateCount)
  function report(ended = false) {
    const submitted = confirmed + [...pending.values()].reduce((n, count) => n + count, 0)
    if (!submitted) return
    const outcome = pending.size === 0 ? 'confirmed' : ended ? 'unconfirmed' : 'pending'
    observeSteering?.({ submitted, confirmed, outcome })
  }
  function item(method, value) {
    if (!value) return
    if (value.type === 'userMessage') {
      if (value.clientId === clientUserMessageId) recorded = true
      const count = pending.get(value.clientId)
      if (count) {
        pending.delete(value.clientId)
        confirmed += count
        report()
      }
    } else if (isCodexAction(value.type) && value.id) {
      if (value.type !== 'commandExecution' || sandbox !== 'read-only') readOnly = false
      if (method === 'item/started') running.add(value.id)
      else {
        running.delete(value.id)
        if (value.status !== 'completed' || (value.type === 'commandExecution' && value.exitCode !== 0)) blocked = true
      }
    } else if (value.type === 'agentMessage') {
      readOnly = false
      if (method === 'item/completed' && value.phase === 'commentary') running.delete(value.id)
      else running.add(value.id)
    } else if (value.type !== 'reasoning') {
      blocked = true
    }
  }
  return {
    clientUserMessageId,
    submit(count) {
      const id = randomUUID()
      pending.set(id, count)
      return id
    },
    declined: id => pending.delete(id),
    report,
    get unconfirmed() { return pending.size > 0 },
    get canContinue() { return readOnly && settled() },
    get canRetryRequest() { return settled() },
    block() { blocked = true },
    observe(method, params) {
      if (method === 'item/started' || method === 'item/completed') item(method, params.item)
      if (method === 'item/agentMessage/delta' || method === 'item/fileChange/patchUpdated') {
        readOnly = false
        running.add(params.itemId)
      }
      if (method === 'turn/completed') {
        for (const value of params.turn.items ?? []) item('item/completed', value)
      }
    },
  }
}
