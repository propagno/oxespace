import { _electron as electron, expect, test } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { packagedLauncher, registerMaturityFlows } from './maturity-flows'
import { registerPackagedSmoke } from './packaged-smoke'
import { registerPackagedMemory } from './packaged-memory'
import { registerPackagedFuses } from './packaged-fuses'

// Windows counterpart of packaged-linux.spec.ts. Until this existed, the NSIS
// build — the artifact that actually ships today — was the only packaged output
// never launched by CI, so a broken asarUnpack or extraResource would have been
// found by users rather than by the pipeline.
//
// A larger boot budget than Linux is deliberate: the GitHub Windows runner is
// slower off cold start, with Defender scanning the freshly written binary.
registerPackagedSmoke({
  platform: 'win32',
  label: 'Windows',
  bootBudgetMs: 15_000
})

// The same 1.0 maturity flows as the unpackaged E2E (window hardening, stable database version,
// first-run card, file tree), against the shipped binary.
registerMaturityFlows({
  label: 'Windows packaged',
  platform: 'win32',
  packaged: true,
  launch: packagedLauncher()
})

// Shared Project Memory ships off: the shipped binary must say so. With OXESPACE_PACKAGED_MEMORY=1 and the two
// official executables (OXESPACE_MEMORY_BIN_210 / _262) it also proves install, upgrade and rollback.
registerPackagedMemory({ label: 'Windows', platform: 'win32' })

// B13: RunAsNode is off in this binary (T2), closing a terminal neither starts a second OXESpace nor leaves its tree
// behind (T3), and the MCP bridge the app writes runs on the system node (T4). The fuses themselves: check-fuses.mjs.
registerPackagedFuses({ platform: 'win32', label: 'Windows' })
test('packaged Windows Codex runs Astra and delivers a queued follow-up once', async () => {
  test.skip(process.platform !== 'win32' || process.env.OXESPACE_PACKAGED_CODEX !== '1', 'Requires a local Codex subscription')
  test.setTimeout(180_000)
  const executablePath = process.env.OXESPACE_PACKAGED_EXECUTABLE
  expect(executablePath).toBeTruthy()
  const root = mkdtempSync(join(tmpdir(), 'oxe-packaged-codex-'))
  const projectRoot = join(root, 'project')
  mkdirSync(projectRoot)
  const app = await electron.launch({
    executablePath,
    args: [`--user-data-dir=${join(root, 'profile')}`],
    env: { ...process.env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1' }
  })
  try {
    expect(await app.evaluate(({ app }) => app.getVersion())).toBe(process.env.OXESPACE_PACKAGED_VERSION ?? '1.6.17')
    const page = await app.firstWindow()
    await page.waitForFunction(() => Boolean(window.oxe?.thread?.models))
    const model = 'gpt-6.3-astra'
    const id = await page.evaluate(async projectRoot => {
      const project = await window.oxe.thread!.addProject(projectRoot)
      return (await window.oxe.thread!.create({ projectId: project.projectId, provider: 'codex' })).thread.id
    }, projectRoot)
    const read = () => page.evaluate(id => window.oxe.thread!.read(id), id)
    const models = await page.evaluate(id => window.oxe.thread!.models!(id, true), id)
    expect(models.models.map(entry => entry.id)).toContain(model)
    await page.evaluate(async ({ id, model }) => {
      const thread = (await window.oxe.thread!.read(id)).thread
      await window.oxe.thread!.configure!(id, { model, reasoningEffort: 'medium' }, thread.configurationRevision ?? 0)
    }, { id, model })
    const followUp = 'Reply with only OXE_QUEUE_OK. Do not use tools.'
    await page.evaluate(async ({ id, followUp }) => {
      await window.oxe.thread!.send(id, 'Reply with only OXE_FIRST_OK. Do not use tools.')
      await window.oxe.thread!.send(id, followUp)
    }, { id, followUp })
    expect((await read()).thread.queue).toMatchObject([{ text: followUp, state: 'queued' }])
    await expect.poll(async () => (await read()).turns?.filter(turn => turn.status === 'completed').length, {
      timeout: 120_000
    }).toBe(2)
    const final = await read()
    expect(final.thread.model).toBe(model)
    expect(final.thread.queue).toEqual([])
    expect(final.events.filter(event => event.type === 'message' && event.role === 'user' && event.text === followUp)).toHaveLength(1)
    for (const marker of ['OXE_FIRST_OK', 'OXE_QUEUE_OK']) {
      expect(final.events).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'message', role: 'assistant', text: expect.stringContaining(marker) })
      ]))
    }
  } finally {
    await app.close()
  }
})
