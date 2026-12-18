/** The CLI produces the changes. This projection is for DSH display only. */
import { toolResultText } from './claude-tool-presentation.js'

const MAX_OUTPUT = 32_768
const MAX_FILES = 64
const ACTIONS = new Set(['commandExecution', 'fileChange', 'webSearch', 'imageView', 'mcpToolCall'])
export const isCodexAction = type => ACTIONS.has(type)
const STATUSES = new Set(['completed', 'failed', 'declined', 'cancelled', 'canceled', 'interrupted', 'inProgress'])

/** Keep application results separate from proposed patches and from the model's tool input. */
export function codexActivity(item, redact) {
  const clean = value => redact(String(value ?? '')).replace(/\bsk-[\w-]{8,}|\bBearer\s+[\w.~/+=-]{8,}/giu, '[redacted]')
  const status = STATUSES.has(item.status) ? item.status : 'unknown'
  const meta = { kind: 'codex-activity', status }
  const command = item.type === 'commandExecution'
  const files = item.type === 'fileChange' && Array.isArray(item.changes) ? item.changes : []
  const detail = command ? item.command : files.slice(0, MAX_FILES).map(change => change?.path).join(', ') || item.query || item.path || item.tool
  const description = clean(detail || item.type)
  const args = { activity: item.type, detail: description.slice(0, 4096) }
  if (description.length > 4096) meta.truncated = true
  if (Number.isSafeInteger(item.durationMs) && item.durationMs >= 0) meta.durationMs = item.durationMs
  if (command && Number.isSafeInteger(item.exitCode)) meta.exitCode = item.exitCode
  if (command && typeof item.cwd === 'string') meta.cwd = clean(item.cwd).slice(0, 4096)
  const header = [status, meta.exitCode == null ? '' : 'exit ' + meta.exitCode].filter(Boolean).join(' · ')
  let text = header
  if (command && item.aggregatedOutput) {
    const output = clean(item.aggregatedOutput)
    if (output.length > MAX_OUTPUT) meta.truncated = true
    text += '\n' + output.slice(0, MAX_OUTPUT)
  }
  if (files.length && status === 'completed') {
    let left = MAX_OUTPUT
    meta.changes = []
    for (const change of files) {
      if (meta.changes.length >= MAX_FILES || left <= 0) { meta.truncated = true; break }
      const type = change?.kind?.type
      if (!['add', 'delete', 'update'].includes(type) || typeof change.path !== 'string' || typeof change.diff !== 'string') {
        meta.truncated = true
        continue
      }
      const path = clean(change.path)
      const move = change.kind.move_path ?? change.kind.movePath
      const movedTo = typeof move === 'string' && move ? clean(move) : undefined
      if (!path || path.length > 4096 || movedTo?.length > 4096) { meta.truncated = true; continue }
      // Codex also appends its move destination to the unified diff for older clients.
      const suffix = '\n\nMoved to: ' + movedTo
      const raw = clean(change.diff)
      const patch = movedTo && raw.endsWith(suffix) ? raw.slice(0, -suffix.length) : raw
      left -= path.length + (movedTo?.length ?? 0)
      if (left < 0) { meta.truncated = true; break }
      const diff = patch.slice(0, left)
      const cut = patch.length > left
      if (cut) meta.truncated = true
      meta.changes.push({ type, path, diff, ...(movedTo ? { movedTo } : {}), ...(cut ? { cut: true } : {}) })
      left -= diff.length
    }
    text += '\n' + meta.changes.map(file => file.movedTo ? file.path + ' → ' + file.movedTo : file.path).join('\n')
  }
  return { args, text, meta }
}

export function codexPatchLines(change) {
  const lines = change.diff.replace(/\r\n/gu, '\n').split('\n')
  if (lines.at(-1) === '') lines.pop()
  if (change.type === 'add') return lines.map(line => '+' + line)
  if (change.type === 'delete') return lines.map(line => '-' + line)
  return lines
}

/** Native DSH takes one before/after snippet per hunk. Do not invent missing context. */
export function codexDiffs(changes) {
  const diffs = []
  for (const change of changes) {
    if (change.cut) continue
    const path = change.movedTo ?? change.path
    if (change.type === 'add') diffs.push({ path, oldText: null, newText: change.diff })
    else if (change.type === 'delete') diffs.push({ path, oldText: change.diff, newText: '' })
    else {
      let hunk
      const finish = () => {
        if (!hunk || hunk.before.length !== hunk.oldCount || hunk.after.length !== hunk.newCount) return
        diffs.push({ path, oldText: hunk.before.join('\n'), newText: hunk.after.join('\n') })
      }
      for (const line of codexPatchLines(change)) {
        const match = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/u.exec(line)
        if (match) {
          finish()
          hunk = { before: [], after: [], oldCount: Number(match[1] ?? 1), newCount: Number(match[2] ?? 1) }
        } else if (hunk) {
          if (line.startsWith(' ') || line.startsWith('-')) hunk.before.push(line.slice(1))
          if (line.startsWith(' ') || line.startsWith('+')) hunk.after.push(line.slice(1))
        }
      }
      finish()
    }
  }
  return diffs
}

export function presentCodexCall(args) {
  if (args.activity === 'commandExecution') return { card: 'terminal', title: args.detail, description: 'Codex CLI' }
  const kind = args.activity === 'webSearch' ? 'search' : args.activity === 'imageView' ? 'read' : 'other'
  return { card: 'generic', title: 'Codex CLI · ' + args.detail, kind }
}

export function presentCodexResult(args, result) {
  if (args.activity === 'commandExecution') return { card: 'terminal', output: toolResultText(result?.content) }
  const meta = result?.meta
  if (!result?.isError && meta?.kind === 'codex-activity' && meta.status === 'completed' && meta.changes?.length) {
    const diffs = codexDiffs(meta.changes)
    if (diffs.length) return { card: 'diff', diffs }
  }
}
