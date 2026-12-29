import { _electron as electron, expect, test } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { togglePanel } from './helpers/panels'

test('a saved profile restores only after explicit selection, without agent access', async () => {
  test.setTimeout(120000)
  const root = mkdtempSync(join(tmpdir(), 'oxe-profile-'))
  const repo = join(root, 'repo')
  mkdirSync(repo)
  const server = createServer((req,res)=>{
    res.setHeader('Content-Type','text/html')
    const cookie = req.headers.cookie?.includes('fixture=active')
    if(req.url==='/write') res.setHeader('Set-Cookie','fixture=active; Max-Age=300; Path=/; HttpOnly; SameSite=Strict')
    res.end('<!doctype html><title>'+(cookie?'Saved':'Fresh')+'</title><button>Open</button>')
  })
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  const address=server.address()
  if (!address || typeof address==='string') throw Error('Missing fixture port')
  const base='http://127.0.0.1:'+address.port
  try {
    for (const phase of ['write','reseller','restore','clear']) {
      const app = await electron.launch({
        args:[join(process.cwd(),'e2e/electron-main.cjs')],
        env:{...process.env,OXESPACE_LOCALE:'en-US',OXESPACE_DISABLE_SINGLE_INSTANCE:'1',OXESPACE_E2E_MOCK_NATIVE:'0',OXESPACE_DB_PATH:join(root,'db.sqlite3')}
      })
      try {
        const page=await app.firstWindow()
        if (phase==='write') {
          await page.getByTestId('btn-new-workspace').click()
          await page.getByTestId('wizard-dir-input').fill(repo)
          await page.getByTestId('wizard-launch-btn').click()
        } else await page.getByTestId('sidebar-workspace-item').click()
        await togglePanel(page,'Browser')
        const options=page.locator('.browser-options summary')
        await options.click()
        const keep=page.getByLabel('Keep login')
        await expect(keep).not.toBeChecked()
        await keep.click()
        await expect(keep).toBeChecked()
        const access=page.getByLabel('Agent documentation access')
        await expect(access).not.toBeChecked()
        const forget = page.getByRole('button',{name:'Forget '+base})
        const reopen = page.getByRole('button',{name:'Reopen '+base,exact:true})
        if (phase==='reseller') {
          const slot = page.getByRole('combobox',{name:'Login profile'})
          await expect(slot).toHaveValue('default')
          await slot.focus()
          await slot.press('ArrowDown')
          await expect(slot).toHaveValue('admin')
          await slot.selectOption('reseller')
          await expect(slot).toHaveValue('reseller')
          await expect(forget).toHaveCount(0)
          await expect(reopen).toHaveCount(0)
          await expect(access).not.toBeChecked()
        }
        if (phase==='restore') {
          await expect(forget).toBeVisible()
          await forget.click()
          await expect(forget).toHaveCount(0)
          await expect(reopen).toBeVisible()
          expect(await app.evaluate(({webContents},url)=>webContents.getAllWebContents()
            .some(item=>item.getURL().startsWith(url)),base)).toBe(false)
          await reopen.click()
        }
        if (phase==='clear') {
          await expect(forget).toBeVisible()
          await expect(reopen).toBeVisible()
          await page.getByRole('button',{name:'Clear profile'}).click()
          await page.getByRole('button',{name:'Confirm data removal'}).click()
          await expect(keep).not.toBeChecked()
          await keep.click()
          await expect(keep).toBeChecked()
          await expect(forget).toHaveCount(0)
          await expect(reopen).toHaveCount(0)
        }
        await options.click()
        const url=phase==='restore'?base+'/':base+'/'+phase
        const field=page.locator('.web-preview-address-input')
        if (phase!=='restore') {
          await field.fill(url)
          await field.press('Enter')
        }
        await expect.poll(()=>app.evaluate(({webContents},target)=>webContents.getAllWebContents()
          .find(item=>item.getURL()===target)?.getTitle(),url)).toBe(phase==='restore'?'Saved':'Fresh')
        await expect(access).not.toBeChecked()
        if (phase === 'write' || phase === 'restore') {
          await access.click()
          await page.getByRole('button',{name:'Allow access', exact:true}).click()
          await expect(access).toBeChecked()
          await options.click()
          if (phase==='write') {
            await page.getByRole('button',{name:'Save '+base+' for later'}).click()
            await expect(reopen).toBeVisible()
          }
          await page.getByRole('button',{name:/Remember routine actions/}).click()
          await expect(forget).toBeVisible()
        }
        if(phase==='write') await app.evaluate(async({webContents},target)=>{
          const guest=webContents.getAllWebContents().find(item=>item.getURL()===target)!
          await guest.session.cookies.flushStore()
        },url)
      } finally {await app.close()}
    }
  } finally {server.closeAllConnections();server.close()}
})

test('disposable QA cannot throttle a normal tab and releases offline mode when switching tabs', async () => {
  test.setTimeout(60000)
  const root = mkdtempSync(join(tmpdir(), 'oxe-offline-'))
  const repo = join(root,'repo')
  mkdirSync(repo)
  const server = createServer((_req,res)=>res.end('fixture'))
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  const addr=server.address()
  if(!addr || typeof addr==='string')throw Error('No address')
  const url='http://127.0.0.1:'+addr.port+'/'
  const app=await electron.launch({args:[join(process.cwd(),'e2e/electron-main.cjs')],
    env:{...process.env,OXESPACE_LOCALE:'en-US',OXESPACE_DISABLE_SINGLE_INSTANCE:'1',OXESPACE_DB_PATH:join(root,'db.sqlite3')}})
  try {
    const page=await app.firstWindow()
    await page.getByTestId('btn-new-workspace').click()
    await page.getByTestId('wizard-dir-input').fill(repo)
    await page.getByTestId('wizard-launch-btn').click()
    await togglePanel(page,'Browser')
    const ownerKey=(await page.locator('.web-preview-panel').getAttribute('data-browser-owner'))!
    const session = () => page.evaluate(key=>window.oxe.browserPreview.session({ownerKey:key,action:'open'}),ownerKey)
    const tabId=(await session()).activeTabId
    const setOffline=()=>page.evaluate(({ownerKey,tabId})=>window.oxe.browserPreview.session({ownerKey,tabId,action:'network',mode:'offline'}),{ownerKey,tabId})
    await expect(setOffline()).rejects.toThrow()
    const options=page.locator('.browser-options summary')
    await options.click()
    const disposable = page.getByLabel('Disposable QA per tab')
    await disposable.click()
    await expect(disposable).toBeChecked()
    await options.click()
    const field=page.locator('.web-preview-address-input')
    await field.fill(url)
    await field.press('Enter')
    const probe=()=>app.evaluate(async({webContents},target)=>{
      const guest=webContents.getAllWebContents().find(item=>item.getURL()===target)
      if(!guest || guest.isLoading())return null
      return guest.executeJavaScript("fetch('/probe',{cache:'no-store'}).then(r=>r.ok,()=>false)")
    },url)
    await expect.poll(probe).toBe(true)
    await options.click()
    const network = page.getByRole('combobox', { name: 'Network', exact: true })
    await network.selectOption('slow')
    await expect.poll(async () => (await session()).networkMode).toBe('slow')
    const start = performance.now()
    expect(await probe()).toBe(true)
    expect(performance.now() - start).toBeGreaterThanOrEqual(480)
    await network.selectOption('offline')
    await expect.poll(async () => (await session()).networkMode).toBe('offline')
    await options.click()
    await expect.poll(probe).toBe(false)
    await page.evaluate(key=>window.oxe.browserPreview.session({ownerKey:key,action:'new'}),ownerKey)
    expect((await session()).networkMode).toBeUndefined()
    await page.evaluate(({ownerKey,tabId})=>window.oxe.browserPreview.session({ownerKey,tabId,action:'select'}),{ownerKey,tabId})
    await expect.poll(probe).toBe(true)
  } finally { await app.close(); server.closeAllConnections();server.close() }
})
