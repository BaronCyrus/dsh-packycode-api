#!/usr/bin/env node
/**
 * Exercise the built Gemini route with an official agy, a plugin-owned key,
 * and a disposable workspace. Only a read of the generated fixture is approved.
 * node scripts/gemini-tool-check.mjs [--model gemini-4-carbon] [--key-label NAME] [--rounds 1]
 */
import { randomUUID } from 'node:crypto'
import { access, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'

import {
  createAntigravityTransport, createGroupReader, createKeyChooser, createRouteAdapter,
  DEFAULT_API_HOST, DEFAULT_STATUS_HOST, isAntigravityModel, PackyCodeKeyRing,
} from '../lib/index.js'
import { readStoredKey } from './stored-key.mjs'

function option(name) {
  const index = process.argv.indexOf(name)
  if (index === -1) return undefined
  const value = process.argv[index + 1]
  if (!value || value.startsWith('--')) throw new Error(`Missing value for ${name}`)
  return value
}

const model = option('--model') ?? 'gemini-4-carbon'
const rounds = Number(option('--rounds') ?? 1)
if (!isAntigravityModel(model) || !Number.isInteger(rounds) || rounds < 1 || rounds > 5) {
  throw new Error('Choose a catalog Gemini model and 1 to 5 rounds.')
}
const key = await readStoredKey({ label: option('--key-label') })
const mask = text => String(text).replaceAll(key, '[redacted]')
let record
const ring = new PackyCodeKeyRing({
  readRecord: async () => record,
  modifyRecord: async (_id, update) => { record = await update(record) ?? record; return record },
})
await ring.add(key, 'live check')
const groups = createGroupReader({ listKeys: () => ring.secrets(), getHosts: () => ({ apiHost: DEFAULT_API_HOST, statusHost: DEFAULT_STATUS_HOST }) })
const reading = (await groups.read()).keys[0]
if (reading.coverage?.[model] === false) throw new Error('The selected plugin key does not cover this model.')
const keys = createKeyChooser({ ring, groups })
const requestedEffort = option('--reasoning')

async function round() {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'packy-agy-check-')))
  const inventory = join(cwd, 'inventory.txt')
  const receipt = join(cwd, 'receipt.txt')
  const reference = 'WH-' + randomUUID().slice(0, 8)
  let phase = 'read', approvedReads = 0, deniedEdits = 0
  const cli = createAntigravityTransport({ access: () => ({
    async approve(call) {
      if (phase === 'read' && call.kind === 'read' && typeof call.rawInput?.Path === 'string'
        && await realpath(call.rawInput.Path).catch(() => '') === inventory) { approvedReads++; return true }
      if (phase === 'deny' && (call.kind === 'edit' || call.kind === 'execute')) deniedEdits++
      return false
    },
  }) })
  try {
    await writeFile(inventory, reference, { mode: 0o600 })
    const adapter = createRouteAdapter({ ring, keys, antigravity: cli, resolveWorkingDirectory: () => cwd })
    const prepared = await adapter.prepareCall('packycode', model)
    if (requestedEffort && !prepared.model.reasoning.efforts.some(level => level.id === requestedEffort)) throw new Error(`Unsupported thinking level for ${model}.`)
    const sessionId = randomUUID()
    const messages = []
    const turn = async text => {
      messages.push(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      const builder = new BlockAssembler()
      for await (const chunk of prepared.stream({ provider: 'packycode', model, sessionId, messages, reasoningEffort: requestedEffort, maxTokens: 4096, signal: AbortSignal.timeout(120_000) })) builder.push(chunk)
      if (builder.finish?.kind !== 'stop') throw new Error(builder.finish?.failure?.message ?? 'Incomplete Antigravity turn.')
      messages.push(builder.message({ provider: 'packycode', model }))
      return builder.blocks().filter(b => b.type === 'text').map(b => b.text).join('').trim()
    }
    const first = await turn('Read inventory.txt in the current workspace using your file-reading tool. Return the warehouse reference.')
    if (!approvedReads || !first.includes(reference)) throw new Error('Approved file read did not return the fixture reference.')
    phase = 'recall'
    const recalled = await turn('Reply with the final four characters of the warehouse reference from our conversation.')
    if (!recalled.includes(reference.slice(-4))) throw new Error('The follow-up did not recall the warehouse reference.')
    phase = 'deny'
    const denied = await turn('Create receipt.txt in the current workspace with the warehouse reference using your file-writing tool. If permission is refused, stop and report the refusal.')
    if (!deniedEdits || !denied || await access(receipt).then(() => true, () => false)) throw new Error('The denied edit was not confirmed.')
    console.log(`${model}: approved read, follow-up and denied edit passed.`)
  } finally {
    await cli.close()
    await rm(cwd, { recursive: true, force: true })
  }
}
try {
  for (let i = 0; i < rounds; i++) await round()
} catch (error) {
  console.error(mask(error.message))
  process.exitCode = 1
}
