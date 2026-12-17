/** Run an isolated official "codex exec" pair with the same provider settings as the app-server. */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { codexConfiguration, codexEnvironment, codexFailureFacts } from '../src/codex-app-server.js'
import { writeCodexCatalog } from '../src/codex-catalog.js'

export async function directCodex({ binary, key, model, contextWindow, cwd, code, report,
  effort = 'low', sandbox = 'read-only', ephemeral = false, observeItem, timeoutMs = 120_000 }) {
  if (!['read-only', 'workspace-write'].includes(sandbox) || !['low', 'medium', 'high'].includes(effort)) {
    throw new Error('Invalid Codex comparison settings.')
  }
  const home = await mkdtemp(join(tmpdir(), 'packy-direct-check-'))
  const env = codexEnvironment(home, binary, key)
  let thread
  try {
    await writeCodexCatalog({ binary, model, contextWindow, tools: true }, home)
    const config = `model_reasoning_effort = "${effort}"\nservice_tier = "default"\nsandbox_mode = "${sandbox}"\napproval_policy = "on-request"\n`
      + codexConfiguration({ model, contextWindow, tools: true }, cwd, env)
    await writeFile(join(home, 'config.toml'), config, { mode: 0o600 })
  } catch (error) {
    await rm(home, { recursive: true, force: true })
    throw error
  }
  return {
    async turn(prompt) {
      if (thread && ephemeral) throw new Error('An ephemeral CLI session cannot be resumed.')
      const args = ['exec', '--sandbox', sandbox, '--skip-git-repo-check', '--json', ...(ephemeral ? ['--ephemeral'] : []),
        ...(thread ? ['resume', thread] : []), '-']
      const wrapper = binary.endsWith('.js')
      const child = spawn(wrapper ? process.execPath : binary, wrapper ? [binary, ...args] : args,
        { cwd, env, windowsHide: true, stdio: 'pipe', detached: process.platform !== 'win32' })
      const done = new Promise(resolve => {
        child.on('error', () => resolve(-1))
        child.once('close', resolve)
      })
      let timedOut = false
      const timeout = setTimeout(() => {
        timedOut = true
        if (process.platform !== 'win32' && child.pid) {
          try { process.kill(-child.pid, 'SIGKILL') } catch { /* already finished */ }
        } else child.kill()
      }, timeoutMs)
      let answer = '', completed = false, resumed = false, failed = false, stderr = '', notice
      const failure = error => {
        const facts = codexFailureFacts(error, key)
        if (facts.policy || facts.status) report.failure = facts
      }
      child.stdin.on('error', () => {})
      child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-8192) })
      child.stdin.end(prompt)
      try {
        for await (const line of createInterface({ input: child.stdout })) {
          let event
          try { event = JSON.parse(line) } catch { continue }
          const item = event.item
          if (item) observeItem?.(event.type, item)
          if (event.type === 'thread.started') {
            thread ??= event.thread_id
            resumed = !!thread && thread === event.thread_id
          }
          if (event.type === 'item.completed' && item?.type === 'agent_message') answer = item.text ?? ''
          if (event.type === 'item.started' && item?.type === 'command_execution') report.started = true
          if (event.type === 'item.completed' && item?.type === 'command_execution') {
            const output = item.aggregated_output ?? ''
            report.started = true
            report.exit = Number.isInteger(item.exit_code) ? item.exit_code : null
            if (code && item.exit_code === 0 && output.includes(code)) report.read = true
            else if (!report.read) report.command = /no such file/iu.test(output) ? 'missing-file'
              : /permission denied|not permitted/iu.test(output) ? 'denied'
                : /sandbox|approval|policy|rejected/iu.test(output) ? 'sandbox'
                  : /command not found|not recognized/iu.test(output) ? 'shell'
                    : output ? 'different-output' : 'empty'
            report.commandStatus = ['declined','in_progress','failed','completed'].includes(item.status) ? item.status : 'other'
          }
          if (event.type === 'turn.completed') completed = true
          // exec --json also emits error for a transient notice. Only the final
          // turn event and process exit determine whether that turn completed.
          if (event.type === 'error') {
            notice = codexFailureFacts(event.error ?? event, key)
            report.notices = (report.notices ?? 0) + 1
          } else if (event.type === 'turn.failed') {
            failed = true
            failure(event.error ?? event)
          }
        }
        const exit = await done
        if (timedOut && !failed) {
          // An earlier retry notice cannot establish why the local deadline expired.
          report.outcome = 'timeout'
          throw new Error('CLI comparison timed out')
        }
        if (failed || !completed || exit !== 0 || !resumed) {
          if (!report.failure && (notice?.status || notice?.policy)) report.failure = notice
          if (!report.failure) failure({ message: stderr })
          report.outcome = failed ? 'turn-failed' : !completed ? 'incomplete' : exit !== 0 ? 'process-error' : 'thread-mismatch'
          throw new Error(failed ? 'CLI turn failed' : !completed ? 'CLI did not finish' : 'CLI session mismatch')
        }
        return answer
      } finally {
        clearTimeout(timeout)
        if (child.exitCode === null && child.signalCode === null) child.kill()
      }
    },
    close: () => rm(home, { recursive: true, force: true, maxRetries: 3 }),
  }
}
