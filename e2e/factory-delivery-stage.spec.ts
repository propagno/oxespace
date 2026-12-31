import { test, expect } from '@playwright/test'
import { factoryTestEnv } from './helpers/factory-test-env'
import { launchApp } from './helpers/launch'
import { modeButton } from './helpers/modes'
import { factoryFixtures } from '../tests/fixtures/factory'
import { removeTempDir } from '../tests/helpers/removeTempDir'

for (const locale of ['en', 'pt-BR']) test('delivery progress in Chat ' + locale, async () => {
  test.setTimeout(150000)
  const pt = locale === 'pt-BR'
  const { app, page, root, workspaceRoot } = await launchApp({
    locale, appearance: pt ? 'dark' : 'light', realClock: true,
    env: factoryTestEnv
  })
  try {
    const { workspaceId, id } = await page.evaluate(async rootPath => {
      const ws = await window.oxe.workspace.create({ rootPath, layoutPreset: 1, autoStart: false })
      if (!('id' in ws)) throw Error('Workspace missing')
      const { projectId } = await window.oxe.thread!.addProject(rootPath)
      const { thread } = await window.oxe.thread!.create({ projectId, rootPath, provider: 'codex', access: 'read-only' })
      return { workspaceId: ws.id, id: thread.id }
    }, workspaceRoot)
    await page.reload()
    await modeButton(page, 'thread').click()
    await page.locator('[data-thread-row="' + id + '"] [data-list-item]').first().click()
    await page.locator('[data-ui="composer"] textarea:visible').last().waitFor()
    const run = { ...structuredClone(factoryFixtures.proposed), workspaceId }
    const publish = async () => {
      run.revision++
      await app.evaluate(({ ipcMain, BrowserWindow }, snapshot) => {
        ipcMain.removeHandler('factory:get')
        ipcMain.handle('factory:get', (_event, key) => {
          if (key.workspaceId !== snapshot.workspaceId || key.runId !== snapshot.runId) throw Error('Wrong scope')
          return snapshot
        })
        for (const win of BrowserWindow.getAllWindows()) win.webContents.send('factory:changed',
          { workspaceId: snapshot.workspaceId, runId: snapshot.runId, revision: snapshot.revision })
      }, run)
    }
    await publish()
    await page.getByRole('button', { name: pt ? 'Revisar plano' : 'Review plan', exact: true }).click()
    const panel = page.getByRole('dialog', { name: 'Factory', exact: true })
    await panel.getByRole('button', { name: pt ? 'Evidências' : 'Evidence', exact: true }).click()
    const stage = async (reasonCode: string, english: string, portuguese: string) => {
      run.queue.reasonCode = reasonCode
      await publish()
      await expect(panel.locator('[aria-live="polite"] [data-tone]').first()).toHaveText(pt ? portuguese : english)
    }
    const active = structuredClone(factoryFixtures.ciPending)
    active.allowedActions = []
    active.gates[0].reasons = []
    for (const node of active.nodes) {
      if (node.kind === 'push') node.state = 'ready'
      if (node.kind === 'pr') node.state = 'waiting'
    }
    const delivery = active.delivery!
    Object.assign(run, active, { workspaceId, runId: run.runId, revision: run.revision, delivery: undefined })
    await stage('PUSH_REQUIRED', 'Awaiting push approval', 'Aguardando aprovação do push')
    await panel.screenshot({ path: test.info().outputPath('push-' + locale + '.png') })
    run.nodes.find(n => n.kind === 'push')!.state = 'passed'
    run.nodes.find(n => n.kind === 'pr')!.state = 'ready'
    run.delivery = { ...delivery, pr: undefined, checks: 'unknown' }
    await stage('PR_REQUIRED', 'Awaiting PR creation', 'Aguardando abertura da PR')
    run.nodes.find(n => n.kind === 'pr')!.state = 'passed'
    run.delivery = delivery
    await stage('CI_PENDING', 'CI in progress', 'CI em andamento')
    // Preserve the local gate as the keyboard anchor while remote state changes.
    await panel.getByRole('button', { name: pt ? 'Fluxo' : 'Flow', exact: true }).click()
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setMinimumSize(300, 360)
      win.setContentSize(390, 844)
    })
    const gate = panel.locator('[data-node="local"]')
    await gate.focus()
    await gate.evaluate(el => el.scrollIntoView({ block: 'center' }))
    const status = panel.locator('[aria-live="polite"] [data-tone]').first()
    await expect(status).toBeInViewport({ ratio: 1 })
    await expect(status).toHaveAttribute('data-tone', 'CI_PENDING')
    delivery.merge = 'unknown'
    await stage('REMOTE_UNKNOWN', 'Unable to confirm', 'Não foi possível confirmar')
    await expect(status).toHaveAttribute('data-tone', 'unknown')
    await expect(status).toBeInViewport({ ratio: 1 })
    await expect(gate).toBeFocused()
    await expect(gate).toBeInViewport({ ratio: 1 })
    delivery.merge = 'pending'
    delivery.checks = 'passed'
    await stage('CHECKS_OR_REVIEW_REQUIRED', 'Awaiting review', 'Aguardando revisão')
    delivery.review = 'approved'
    delivery.queued = true
    await stage('QUEUED', 'In merge queue', 'Na fila de merge')
    delivery.queued = false
    await stage('HUMAN_MERGE_REQUIRED', 'Awaiting merge', 'Aguardando merge')
    Object.assign(run, factoryFixtures.merged, { workspaceId, runId: run.runId, revision: run.revision })
    await stage('', 'Merged', 'Integrado')
    await expect(status).toBeInViewport({ ratio: 1 })
    await expect(status).toHaveAttribute('data-tone', 'merged')
    await expect(gate).toBeFocused()
  } finally {
    try { await app.close() } finally { removeTempDir(root) }
  }
})
