// Run the official CLI with a local GenAI fixture in disposable workspaces.
// The real DSH approval service applies the session policy; its UI answerer is scripted.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { arch, homedir, platform, release, tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { isolatedAntigravityEnvironment, locateAntigravity } from '../src/antigravity-binary.js'
import { antigravityAccess, createWindowsTerminalReview } from '../src/antigravity-transport.js'

const toolsRequire = createRequire(createRequire(import.meta.url).resolve('@deepseek-ai/dsh-tools'))
const { ApprovalService } = await import(pathToFileURL(toolsRequire.resolve('@deepseek-ai/dsh-user-approval')))

const windows = platform() === 'win32'
const pipeline = windows
  ? 'Get-ChildItem -Path . -Recurse | Select-Object Name, Length | Format-Table -AutoSize'
  : 'ls -R .'
const model = 'gemini-4-neon'
const effort = 'high'
const binary = process.env.AGY_PROBE_BINARY || locateAntigravity()
assert.ok(binary, 'The official Antigravity CLI is required')
const root = await realpath(await mkdtemp(join(process.env.RUNNER_TEMP || tmpdir(), 'agy-p-')))
const workspace = join(root, 'workspace')
function commandFor(name) {
  if (name === 'full-simple-shell') return windows ? 'Get-ChildItem -Name' : 'ls'
  if (name === 'full-absolute-shell') {
    const target = join(workspace, 'Localization')
    return windows
      ? 'Get-ChildItem -Path "' + target + '" -Recurse | Select-Object FullName, Length, LastWriteTime | Format-Table -AutoSize'
      : 'ls -R "' + target + '"'
  }
  return pipeline
}
const project = fileURLToPath(new URL('../', import.meta.url))
const marker = 'mission-' + randomUUID().slice(0, 10)
const file = join(workspace, 'Mission.csv')
const exec = promisify(execFile)
let trial

const review = createWindowsTerminalReview()
const events = []
const session = { id: 'windows-permission-fixture', header: { cwd: workspace }, get seq() { return events.length },
  eventAt: i => events[i], append: (type, data) => events.push({ type, data }) }
const agent = { session }
const specs = { 'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' }, 'workspace-write': { sandbox: 'workspace-write', approval: 'ask' } }
let selected = 'danger-full-access'
const approval = Object.create(ApprovalService.prototype)
Object.defineProperty(approval, 'ctx', { value: { waterfall(_scope, _event, request) {
  const args = JSON.parse(request.reason.split('\n').at(-1))
  return trial.allowExpected && args.CommandLine === commandFor(trial.name) ? 'allowed-once' : 'rejected'
} } })
const services = { approval, permissionPresets: { current: () => selected, resolve: name => specs[name] },
  sandboxPolicy: { resolve: () => ({ mode: specs[selected].sandbox }) }, planMode: { get: () => ({ active: false }) } }
const serviceFor = (_owner, key) => services[key]
function selectPreset(name) {
  selected = name
  session.append('permission/preset', { preset: name })
  session.append('sandbox/mode', { mode: specs[name].sandbox })
  session.append('approval/policy', { policy: specs[name].approval })
}
selectPreset(selected)

// Only the fixed call below is ever returned to the agent. No API credentials are needed.
function chooseTool(request) {
  const tools = (request.tools ?? []).flatMap(tool => tool.functionDeclarations ?? tool.function_declarations ?? [])
  const candidates = trial.action === 'read' ? ['view_file', 'read_file'] : ['run_command']
  const tool = tools.find(entry => candidates.includes(entry.name))
  assert.ok(tool, 'Native tool missing. Available names: ' + tools.map(item => item.name).join(','))
  const args = trial.action === 'read'
    ? { Path: file }
    : { CommandLine: commandFor(trial.name), WaitMsBeforeAsync: 5000, toolSummary: 'List the test project files' }
  return { functionCall: { name: tool.name, args } }
}

async function gateway(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1')
  const buffers = []
  for await (const chunk of req) buffers.push(chunk)
  let bytes = Buffer.concat(buffers)
  if (req.headers['content-encoding'] === 'gzip') bytes = gunzipSync(bytes)
  if (/countTokens/i.test(url.pathname)) {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ totalTokens: 10 }))
    return
  }
  assert.match(url.pathname, /generateContent/i)
  const envelope = JSON.parse(bytes)
  const request = envelope.request ?? envelope
  const responses = (request.contents ?? []).flatMap(content => content.parts ?? [])
    .map(part => part.functionResponse ?? part.function_response).filter(Boolean)
  if (responses.some(result => JSON.stringify(result).includes(marker))) trial.markerRead = true
  trial.requests++
  const first = request.tools?.length > 0 && !trial.toolSent
  if (first) trial.toolSent = true
  const part = first ? chooseTool(request) : { text: 'Fixture complete.' }
  const response = {
    candidates: [{ index: 0, content: { role: 'model', parts: [part] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 3, totalTokenCount: 13 },
  }
  const text = JSON.stringify(envelope.request ? { response } : response)
  if (url.searchParams.get('alt') === 'sse' || /event-stream/i.test(req.headers.accept ?? '')) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('data: ' + text + '\n\n')
  } else if (/streamGenerateContent/i.test(url.pathname)) {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('[' + text + ']')
  } else {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(text)
  }
}
const server = createServer((req, res) => gateway(req, res).catch(error => {
  if (trial) trial.gatewayError = error.message
  res.writeHead(500).end('Fixture protocol mismatch')
}))

async function setupTransport(endpoint) {
  // Keep the product ACP implementation, flags and permission rules byte-for-byte.
  // Its fixed provider URL is supplied by a test-only constants module in this copy.
  const directory = join(root, 'bridge')
  await mkdir(directory)
  const manifest = JSON.parse(await readFile(join(project, 'package.json'), 'utf8'))
  await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module', name: manifest.name, version: manifest.version }))
  for (const name of ['antigravity-acp.js', 'antigravity-binary.js', 'antigravity-models.js', 'locate.js', 'secret-redactor.js']) {
    await cp(join(project, 'src', name), join(directory, name))
  }
  await writeFile(join(directory, 'constants.js'), 'export const DEFAULT_API_HOST = ' + JSON.stringify(endpoint))
  return import(pathToFileURL(join(directory, 'antigravity-acp.js')))
}

async function runCase(bridge, name, action, sandboxedTools, allowExpected) {
  const preset = sandboxedTools ? 'danger-full-access' : 'workspace-write'
  if (selected !== preset) selectPreset(preset)
  session.append('turn/start', {})
  const access = antigravityAccess(agent, session.id, serviceFor, review)
  assert.equal(access.sandboxedTools, sandboxedTools)
  trial = { name, action, sandboxedTools, allowExpected, offeredBefore: review.offer(agent, serviceFor), requests: 0, markerRead: false, asked: 0, allowed: 0 }
  const signal = AbortSignal.timeout(45_000)
  const cli = await bridge.openAntigravitySession({
    binary, apiKey: 'loopback-fixture-only', model, effort, maxOutputTokens: 2048, cwd: workspace,
    toolsEnabled: true, sandboxedTools: access.sandboxedTools, signal,
  })
  try {
    const result = await cli.prompt([{ type: 'text', text: 'Inspect the test Mission table in the current project.' }], {
      signal, effort, plan: false,
      update(event) {
        if (event.sessionUpdate === 'tool_call' && event.kind) trial.toolKind = event.kind
      },
      async approve(call) {
        trial.asked++
        const allowed = await access.approve(call, signal)
        if (allowed) trial.allowed++
        return allowed
      },
    })
    trial.stop = result.stopReason
  } finally {
    await cli.close()
    trial.offeredAfter = review.offer(agent, serviceFor)
    session.append('turn/end', {})
    console.log('AGY_CASE ' + JSON.stringify(trial))
  }
  assert.ifError(trial.gatewayError)
  assert.ok(trial.requests > 0, 'Local fixture did not see a model request')
  if (sandboxedTools && windows && trial.asked && action === 'shell') assert.ok(trial.offeredAfter, 'terminal rejection should offer the session switch')
  if (!sandboxedTools) assert.equal(trial.offeredBefore, false, 'hide the switch once the session uses Workspace Write')
  if (allowExpected) {
    assert.equal(trial.allowed, 1, 'Strict mode must receive the single expected approval')
    assert.equal(trial.markerRead, true, 'The approved operation must read the generated marker')
  } else if (trial.asked) {
    assert.equal(trial.markerRead, false, 'The refused operation must not read the generated marker')
  } else {
    assert.equal(sandboxedTools, true, 'Strict control must request approval')
    assert.equal(trial.markerRead, true, 'The native operation must read the generated marker')
  }
}

try {
  await mkdir(join(workspace, 'Localization'), { recursive: true })
  await writeFile(file, 'id,nameKey\nM1001,' + marker + '\n')
  await writeFile(join(workspace, 'Localization', marker + '.csv'), 'key,text\n' + marker + ',Survey\n')
  await writeFile(join(workspace, marker + '.txt'), 'Directory listing control')
  const testEnv = isolatedAntigravityEnvironment(root)
  const ver = await exec(binary, ['--version'], { cwd: root, env: testEnv, timeout: 8000, windowsHide: true })
  const profileRelative = relative(homedir(), workspace)
  const underProfile = !isAbsolute(profileRelative) && !profileRelative.startsWith('..')
  console.log('AGY_ENV ' + JSON.stringify({ underProfile, cliArchitecture: process.env.AGY_PROBE_ARCH || arch(), platform: platform(), arch: arch(), osRelease: release(),
    agy: /\b\d+\.\d+\.\d+\b/.exec(ver.stdout + ver.stderr)?.[0], preflight: review.offer(agent, serviceFor) }))
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  if (process.env.EXPECT_GEMINI_PREFLIGHT) {
    assert.equal(review.offer(agent, serviceFor), process.env.EXPECT_GEMINI_PREFLIGHT === 'yes', 'first-turn composer recommendation')
  }
  const bridge = await setupTransport('http://127.0.0.1:' + server.address().port)
  const cases = [
    ['full-workspace-shell', 'shell', true, false],
    ['full-simple-shell', 'shell', true, false],
    ['full-absolute-shell', 'shell', true, false],
    ['full-workspace-read', 'read', true, false],
    ['strict-deny-control', 'shell', false, false],
    ['strict-allow-once-control', 'shell', false, true],
  ]
  const failures = []
  for (const args of cases) {
    try { await runCase(bridge, ...args) } catch (error) { failures.push(args[0] + ': ' + error.message) }
  }
  if (failures.length) throw new Error(failures.join('\n'))
} finally {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
