import { expect, test } from '@playwright/test'
import { launchApp, layoutAtWidth, openDemoWorkspace } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'
import { factoryFixtures } from '../tests/fixtures/factory'

test('Factory opens the notified plan and restores the original Chat draft and timeline', async () => {
  test.setTimeout(120000)
  const { app, page, workspaceRoot } = await launchApp({realClock:true})
  try {
    await installThreadFixtures(app,workspaceRoot)
    await openDemoWorkspace(page,workspaceRoot)
    await registerThreadProject(app,page,workspaceRoot)
    await openThreadWithState(app,page,workspaceRoot,'conversation')
    await layoutAtWidth(app,page,1440,900)
    const draft = page.locator('[data-ui="composer"] textarea:visible').first()
    await draft.fill('Check offline orders after reconnect')
    const timeline = page.locator('[data-ui="chat-column"]:visible').first().locator('..')
    await timeline.evaluate(el => { el.scrollTop=42 })
    const original = await timeline.elementHandle()
    const scroll = await timeline.evaluate(el => el.scrollTop)
    await expect(page.getByRole('button',{name:'Factory',exact:true})).toBeVisible()
    await app.evaluate(({ipcMain,BrowserWindow},fixture)=>{
      const workspaceId = (globalThis as Record<string,unknown>).e2eWorkspaceId
      const plan = {...fixture,workspaceId}
      ipcMain.removeHandler('factory:get')
      ipcMain.handle('factory:get',(_event,key) => {
        if (key.workspaceId!==workspaceId || key.runId!==plan.runId) throw Error('Unexpected scope')
        return plan
      })
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send('factory:changed',{
        workspaceId,runId:plan.runId,revision:plan.revision
      })
    },factoryFixtures.proposed)
    const review = page.getByRole('button',{name:'Review plan',exact:true})
    await review.focus()
    await review.press('Enter')
    const panel = page.getByRole('dialog',{name:'Factory'})
    await expect(panel.getByText(factoryFixtures.proposed.title)).toBeVisible()
    await panel.getByRole('button',{name:'Flow',exact:true}).click()
    await panel.locator('[data-node="write"]').press('Space')
    await expect(panel.getByText('Back to overview')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(panel.locator('[data-node="write"]')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect(draft).toHaveValue('Check offline orders after reconnect')
    await expect(review).toBeFocused()
    expect(await timeline.evaluate((el,old)=>el===old,original)).toBe(true)
    expect(await timeline.evaluate(el=>el.scrollTop)).toBe(scroll)
    const zoom = (factor:number) => app.evaluate(({ BrowserWindow },value) => {
      const main = BrowserWindow.getAllWindows().find(win=>win.isVisible())!
      main.webContents.setZoomFactor(value)
      return main.webContents.getZoomFactor()
    },factor)
    const originalWidth = await page.evaluate(()=>innerWidth)
    expect(await zoom(2)).toBeCloseTo(2)
    try {
      await expect.poll(()=>page.evaluate(()=>innerWidth)).toBeLessThanOrEqual(originalWidth*0.52)
      await review.press('Enter')
      await panel.getByRole('button',{name:'Flow',exact:true}).click()
      const write = panel.locator('[data-node="write"]')
      await expect(write).toHaveAccessibleName(/write.*Control · isolate/)
      await expect.poll(()=>panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true)
      await write.press('Enter')
      const sheet = page.getByRole('dialog',{name:'write',exact:true})
      await expect(sheet).toBeVisible()
      await expect(sheet).toContainText('Attempt')
      await page.keyboard.press('Escape')
      await expect(sheet).toHaveCount(0)
      await expect(write).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(panel).toHaveCount(0)
      await expect(review).toBeFocused()
    } finally { await zoom(1) }
  } finally { await app.close() }
})
