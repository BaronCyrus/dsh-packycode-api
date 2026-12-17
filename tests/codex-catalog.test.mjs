import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { codexConfiguration } from '../src/codex-app-server.js'
import { codexCatalogPath, codexProviderCatalog, writeCodexCatalog } from '../src/codex-catalog.js'

const sol = 'gpt-6.2-sol'
const astra = 'gpt-6.3-astra'
const source = { models: [sol, astra].map(slug => ({
  slug, context_window: 272_000, max_context_window: 872_000, effective_context_window_percent: 95,
  model_messages: { instructions_template: 'native ' + slug }, base_instructions: 'obsolete',
  supported_reasoning_levels: [{ effort: 'low', description: 'Low' }],
  service_tiers: [{ id: 'priority' }], use_responses_lite: true, tool_mode: 'code_mode_only', apply_patch_tool_type: 'freeform',
})) }

for (const model of [sol, astra]) test(model + ' local catalog keeps CLI instructions, direct tools and the chosen window', async t => {
  const home = await mkdtemp(join(tmpdir(), 'codex catalog test-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const spec = { model, binary: join(home, 'codex.exe'), tools: true, apiKey: 'private-test-only' }
  const env = { HOME: home, CODEX_HOME: home, PATH: '/bin', DSH_CODEX_PROVIDER_TOKEN: spec.apiKey }
  for (const contextWindow of [272_000, 400_000, 1_050_000]) {
    const settings = { ...spec, contextWindow }
    const file = codexCatalogPath(settings, home)
    const config = codexConfiguration(settings, home, env)
    assert.ok(config.includes('model_context_window = ' + contextWindow))
    assert.ok(!config.includes(spec.apiKey))
    assert.ok(config.includes('model_catalog_url = "https://cf.api.fan/v1/models"'))
    if (contextWindow === 272_000) {
      assert.equal(file, undefined)
      assert.doesNotMatch(config, /model_catalog_json/)
      await writeCodexCatalog(settings, home, () => assert.fail('No catalog export needed at 272K'))
      continue
    }
    assert.equal(JSON.parse(/^model_catalog_json = (.+)$/mu.exec(config)[1]), file)
    assert.ok(config.indexOf('model_catalog_json') < config.indexOf('[model_providers.'))
    let called = false
    await writeCodexCatalog(settings, home, async (program, args, opts) => {
      called = true
      assert.equal(program, spec.binary)
      assert.deepEqual(args, ['debug', 'models', '--bundled'])
      assert.equal(opts.cwd, home)
      assert.equal(opts.env.CODEX_HOME, home)
      assert.equal(opts.env.DSH_CODEX_PROVIDER_TOKEN, undefined)
      assert.equal(opts.env.OPENAI_API_KEY, undefined)
      assert.equal(opts.windowsHide, true)
      assert.equal(opts.shell, false)
      assert.ok(opts.maxBuffer > 0 && opts.timeout > 0)
      return { stdout: JSON.stringify(source) }
    })
    assert.ok(called)
    const raw = await readFile(file, 'utf8')
    assert.ok(!raw.includes(spec.apiKey))
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o077, 0)
    const { models } = JSON.parse(raw)
    assert.equal(models.length, 1)
    const selected = models[0]
    assert.equal(selected.slug, model)
    assert.equal(selected.context_window, contextWindow)
    assert.equal(selected.max_context_window, 1_050_000)
    assert.equal(selected.auto_compact_token_limit, contextWindow === 400_000 ? 360_000 : 922_000)
    assert.equal(selected.model_messages.instructions_template, 'native ' + model)
    assert.equal(selected.base_instructions, undefined)
    assert.equal(selected.tool_mode, 'direct')
    assert.equal(selected.apply_patch_tool_type, 'freeform')
    assert.equal(codexProviderCatalog({ ...settings, tools: false }, source).models[0].apply_patch_tool_type, undefined)
    assert.ok(!selected.use_responses_lite)
    assert.deepEqual(selected.service_tiers, [{ id: 'priority' }])
    assert.deepEqual(selected.input_modalities, ['text', 'image'])
    await rm(file)
  }
})

test('long windows reject missing, wrong or broken CLI catalogs without exposing process output', async t => {
  const home = await mkdtemp(join(tmpdir(), 'codex-failed-export-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const spec = { model: astra, contextWindow: 400_000, binary: join(home, 'codex.exe') }
  const unsafe = 'private fixture text'
  for (const stdout of [undefined, unsafe, '{}', JSON.stringify({ models: [source.models[0]] }), JSON.stringify({ models: [{ slug: astra }] })]) {
    await assert.rejects(writeCodexCatalog(spec, home, async () => {
      if (stdout === undefined) throw Error(unsafe)
      return { stdout }
    }), e => e.message.includes('272K') && !e.message.includes(unsafe))
    assert.ok(!existsSync(codexCatalogPath(spec, home)))
  }
  assert.throws(() => codexProviderCatalog({ ...spec, contextWindow: 2_000_000 }, source))
  assert.throws(() => codexProviderCatalog({ ...spec, model: 'not-a-model' }, source))
  assert.equal(codexProviderCatalog(spec, { models: [{ slug: astra, base_instructions: 'original' }] }).models[0].base_instructions, 'original')
  await assert.rejects(writeCodexCatalog({ ...spec, signal: AbortSignal.abort() }, home), { name: 'AbortError' })
})
