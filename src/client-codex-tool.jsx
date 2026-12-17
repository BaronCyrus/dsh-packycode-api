/** Render persisted native receipts without asking the host to read a path or rerun a tool. */
import * as react from 'react'
import { toolResultText } from './claude-tool-presentation.js'
import { codexPatchLines } from './codex-tool-presentation.js'
import { fill } from './client-balance.jsx'

function useLocalDisclosure() {
  const [expanded, setExpanded] = react.useState(false)
  return { expanded, toggle: () => setExpanded(value => !value) }
}

function FilePatch({ file, openFile, t }) {
  const lines = codexPatchLines(file)
  const name = file.movedTo ? file.path + ' → ' + file.movedTo : file.path
  const path = file.movedTo ?? file.path
  const label = file.movedTo ? 'codexMoved' : file.type === 'add' ? 'codexAdded' : file.type === 'delete' ? 'codexDeleted' : 'codexModified'
  const open = openFile && file.type !== 'delete' && path && !/[\r\n\0]/u.test(path) && !/^[a-z][a-z+.-]+:/iu.test(path)
  return <div className="pkc-patch" aria-label={t('cliAppliedDiff')}>
    <div className="pkc-form">
      <b>{t(label)}</b>
      <span className="pkc-mono">{name}</span>
      {open && <button type="button" className="pkc-btn" onClick={() => openFile(path)}>{t('cliOpenFile')}</button>}
    </div>
    {lines.length > 0 && <pre>{lines.map((line, index) => <span key={index}
      className={line.startsWith('@@') ? 'pkc-patch-range' : undefined}
      data-change={line[0]}>{line}{'\n'}</span>)}</pre>}
  </div>
}

export function CodexToolCard({ block, phase, inspect, openFile, useDisclosure = useLocalDisclosure, t }) {
  const { expanded, toggle } = useDisclosure()
  const settled = phase === 'result' || block?.kind === 'tool-result'
  const raw = (settled ? block?.call : block)?.argsRaw
  const args = react.useMemo(() => {
    try { return JSON.parse(raw) } catch { return undefined }
  }, [raw])
  const meta = block?.meta?.kind === 'codex-activity' ? block.meta : undefined
  const output = settled ? toolResultText(block?.content) : ''
  // Old receipts persisted the outcome as the first line of plain text.
  const legacy = !meta && /^(completed|failed|declined|cancelled|interrupted|unknown)(?: · exit (-?\d+))?(?:\n|$)/u.exec(output)
  const status = meta?.status ?? legacy?.[1]
  const exit = meta?.exitCode ?? (legacy?.[2] === undefined ? undefined : Number(legacy[2]))
  const denied = status === 'declined'
  const stopped = block?.error?.code === 'interrupted' || ['cancelled', 'canceled', 'interrupted'].includes(status)
  const failed = block?.isError || status === 'failed' || (exit !== undefined && exit !== 0)
  const state = stopped ? 'cliToolStopped' : denied ? 'codexDenied' : failed ? 'cliToolFailed'
    : settled ? (status === 'unknown' ? 'codexRecorded' : 'cliToolDone') : phase === 'preparing' ? 'cliToolPreparing' : 'cliToolRunning'
  const files = !failed && status === 'completed' && Array.isArray(meta?.changes)
    ? meta.changes.filter(file => typeof file?.path === 'string' && typeof file.diff === 'string') : []
  const command = args?.activity === 'commandExecution'
  const title = files.length > 1 ? fill(t('codexFiles'), { count: files.length }) : args?.detail || 'Codex CLI'
  const caption = [t(state), exit == null ? '' : fill(t('codexExit'), { code: exit }),
    meta?.durationMs == null ? '' : meta.durationMs + ' ms'].filter(Boolean).join(' · ')
  // An imageView receipt can consist of its path alone, with no status or output.
  const body = command && meta ? output.replace(/^[^\n]*(?:\n|$)/u, '')
    : status === 'unknown' && output === 'unknown' ? '' : output
  return <div className="pkc-mirror">
    <button className="pkc-mirror-toggle" type="button" aria-expanded={expanded} onClick={toggle}>
      <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
      <span className="pkc-meta">{command ? t('codexCommand') : files.length ? t('codexChange')
        : args?.activity === 'imageView' ? t('codexImageView') : 'Codex'}</span>
      <span className="pkc-mirror-title">{title}</span>
      <span className={failed || denied ? 'pkc-error' : 'pkc-meta'}>{caption}</span>
    </button>
    {!expanded && (failed || denied) && body && <div className="pkc-error">{body.split('\n')[0].slice(0, 160)}</div>}
    {expanded && <div className="pkc-mirror-body">
      {command && <pre>{args.detail}</pre>}
      {meta?.cwd && <div className="pkc-mono">{meta.cwd}</div>}
      {files.map((file, index) => <FilePatch key={index} file={file} openFile={openFile} t={t} />)}
      {!files.length && body && <pre>{body}</pre>}
      {meta?.truncated && <p className="pkc-note">{t('codexTruncated')}</p>}
      {inspect && <div className="pkc-actions"><button type="button" className="pkc-btn" onClick={inspect}>{t('cliInspectCall')}</button></div>}
    </div>}
  </div>
}
