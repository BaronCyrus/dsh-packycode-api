// Run the official CLI with a local GenAI fixture in disposable workspaces.
// The real DSH approval service applies the session policy; its UI answerer is scripted.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { access, cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { arch, homedir, platform, release, tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { isolatedAntigravityEnvironment, locateAntigravity } from '../src/antigravity-binary.js'
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import { DEFAULT_FILE_SEARCH_EXCLUDED_DIRECTORIES, WorkspaceFileSearch } from '@deepseek-ai/dsh-file-reference-local'
import { lookupTableFiles } from '../src/gemini-table-files.js'
import { createRouteAdapter } from '../src/route.js'
import { PackyCodeKeyRing } from '../src/key-ring.js'
import { createKeyChooser } from '../src/key-chooser.js'
import { reviewFixture } from '../tests/fixtures/gemini-auto-review.mjs'
import { continuedWorkspaceRequest } from '../tests/fixtures/gemini-session-recall.mjs'
import { GEMINI_REVIEW_TOOL } from '../src/antigravity-review.js'
import { antigravityAccess, createAntigravityTransport, createWindowsTerminalReview } from '../src/antigravity-transport.js'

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
  if (trial.action === 'cancel-write') {
    assert.ok(tools.some(tool => tool.name === 'write_file'))
    return { functionCall: { name: 'write_file', args: { Path: trial.path, Content: 'cancel fixture' } } }
  }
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
  let part = { text: 'Fixture complete.' }
  if (trial.action === 'discover') {
    const evidence = JSON.stringify(responses)
    for (const value of trial.secrets) if (evidence.includes(value)) trial.found.add(value)
    if (request.tools?.length && trial.readCount < trial.targets.length) {
      const path = trial.targets[trial.readCount++]
      // The user supplied no paths. Only an actual table index block can name this random directory.
      const inputs = request.contents.flatMap(content => content.parts ?? []).map(p => p.text ?? '').join('\n')
      assert.ok(inputs.includes('Workspace table lookup') && inputs.includes(path), 'indexed path missing at the local model endpoint')
      part = { functionCall: { name: 'read_file', args: { Path: join(trial.cwd, path) } } }
    } else if (trial.found.size === trial.secrets.length) {
      part = { text: 'Both test tables were read.' }
    }
  } else if (request.tools?.length > 0 && !trial.toolSent) {
    trial.toolSent = true
    part = chooseTool(request)
  }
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

async function checkTableDiscovery(bridge) {
  const cwd = join(root, 'table-discovery')
  const fragment = randomUUID().slice(0, 8)
  const targets = ['Content/' + fragment + '/MissionCatalog.csv', 'Strings/' + fragment + '/Localization/zh-CN.json']
  const secrets = [randomUUID(), randomUUID()]
  await mkdir(join(cwd, 'Content', fragment), { recursive: true })
  await mkdir(join(cwd, 'Strings', fragment, 'Localization'), { recursive: true })
  await writeFile(join(cwd, targets[0]), 'id,name_key\n' + secrets[0] + ',quest.demo\n')
  await writeFile(join(cwd, targets[1]), JSON.stringify({ 'quest.demo': secrets[1] }))
  const owner = { session: { id: 'table-fixture', header: { cwd } } }
  const index = new WorkspaceFileSearch(cwd, { maxResults: 20, maxEntries: 50000, excludedDirectories: DEFAULT_FILE_SEARCH_EXCLUDED_DIRECTORIES })
  const serviceFor = (_agent, name) => name === 'workingDirectory' ? { ensure: () => cwd }
    : { list: (agent, query, signal) => { assert.equal(agent, owner); return index.list(query, signal) } }
  trial = { action: 'discover', cwd, targets, secrets, found: new Set(), requests: 0, readCount: 0, asked: 0 }
  let searches = 0
  const cli = createAntigravityTransport({
    platform: 'win32', binary: () => binary, open: bridge.openAntigravitySession,
    access: () => ({ sandboxedTools: true, approvalPolicy: 'never', approve() { trial.asked++; return false } }),
    tableFiles(request, queries, signal) { searches++; return lookupTableFiles(owner, request, serviceFor, queries, signal) },
  })
  let record
  const ring = new PackyCodeKeyRing({ readRecord: async () => record, modifyRecord: async (_id, update) => (record = await update(record)) })
  try {
    await ring.add('loopback-fixture-only', 'local')
    const keys = createKeyChooser({ ring, groups: { hasReading: () => true, read: async () => {}, covers: () => true, groupsOf: () => ['gemini'] } })
    const route = createRouteAdapter({ ring, keys, antigravity: cli, resolveWorkingDirectory: () => cwd })
    const call = await route.prepareCall('packycode', model)
    const messages = [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '请自己找出项目里的任务表和本地化表，检查里面的任务文案。' }] })]
    const result = new BlockAssembler()
    for await (const chunk of call.stream({ provider: 'packycode', model, reasoningEffort: effort, sessionId: owner.session.id,
      messages, maxTokens: 2048, signal: AbortSignal.timeout(45000) })) result.push(chunk)
    assert.ifError(trial.gatewayError)
    assert.equal(result.finish?.kind, 'stop', result.finish?.failure?.message)
    assert.ok(result.blocks().some(b => b.type === 'text' && b.text.includes('Both test tables were read.')))
    assert.equal(searches, 1)
    assert.equal(trial.asked, 0)
    assert.equal(trial.found.size, 2)
    console.log('AGY_TABLE_DISCOVERY ' + JSON.stringify({ userSuppliedPaths: 0, indexLookups: searches, readFiles: trial.found.size, approvals: trial.asked }))
  } finally { index.dispose(); await cli.close() }
}

async function checkAutoReview(bridge) {
  for (const [label, decision, human, expectedRun] of [
    ['automatic', {risk:'low',decision:'allow'}, 'rejected', true],
    ['human-rejects', {risk:'high',decision:'deny',reason:'Fixture requires confirmation.'}, 'rejected', false],
    ['human-allows-once', {risk:'high',decision:'deny',reason:'Fixture requires confirmation.'}, 'allowed-once', true],
  ]) {
    trial = { name: 'full-workspace-shell', action: 'shell', requests: 0, markerRead: false }
    const host = await reviewFixture({
      cwd: workspace, binary, open: bridge.openAntigravitySession, key: 'loopback-fixture-only',
      decide(action) {
        assert.equal(action.name, GEMINI_REVIEW_TOOL)
        assert.equal(action.arguments.workspace, workspace)
        assert.equal(action.arguments.nativeCall.rawInput.CommandLine, pipeline)
        return decision
      },
      manual: () => human,
    })
    try {
      const {text, recall} = await continuedWorkspaceRequest(workspace, host.session.id)
      host.start(text, recall)
      const first = await host.modelStep(AbortSignal.timeout(45000))
      assert.equal(first.finish.kind, 'tool-calls', first.finish.failure?.message)
      assert.equal(first.call.name, GEMINI_REVIEW_TOOL)
      const result = await host.runTool(first.call)
      assert.equal(result.isError, !expectedRun)
      assert.equal(trial.markerRead, false, 'approval alone must not execute the suspended action')
      const response = await host.modelStep(AbortSignal.timeout(45000))
      assert.equal(response.finish.kind, 'stop', response.finish.failure?.message)
      assert.ifError(trial.gatewayError)
      assert.equal(trial.markerRead, expectedRun)
      assert.equal(host.seen.reviews.length, 1)
      assert.equal(host.seen.manual, decision.decision === 'allow' ? 0 : 1)
      host.end()
      console.log('AGY_AUTO_REVIEW ' + JSON.stringify({label,continuedReference:true,officialReviews:host.seen.reviews.length,
        humanPrompts:host.seen.manual,nativeRead:trial.markerRead}))
    } finally { await host.close() }
  }
}

async function checkCancelledReview(bridge) {
  const path = join(workspace, 'cancelled-review.txt')
  trial = { name: 'cancelled', action: 'cancel-write', path, requests: 0, markerRead: false }
  const reviewing = Promise.withResolvers()
  const verdict = Promise.withResolvers()
  const host = await reviewFixture({
    cwd: workspace, binary, open: bridge.openAntigravitySession, key: 'loopback-fixture-only',
    decide() { reviewing.resolve(); return verdict.promise },
  })
  try {
    host.start('Create the named cancellation fixture.')
    const first = await host.modelStep(AbortSignal.timeout(45000))
    assert.equal(first.call?.name, GEMINI_REVIEW_TOOL)
    const abort = new AbortController()
    const executing = host.runTool(first.call, abort.signal)
    await reviewing.promise
    abort.abort()
    host.end()
    verdict.resolve({risk:'low', decision:'allow'})
    assert.equal((await executing).isError, true)
  } finally { verdict.resolve({risk:'low', decision:'allow'}); await host.close() }
  await assert.rejects(access(path), {code:'ENOENT'})
  console.log('AGY_AUTO_REVIEW ' + JSON.stringify({label:'cancelled-late-allow',humanPrompts:host.seen.manual,nativeWrite:false}))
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
  await checkTableDiscovery(bridge)
  await checkAutoReview(bridge)
  await checkCancelledReview(bridge)
} finally {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
