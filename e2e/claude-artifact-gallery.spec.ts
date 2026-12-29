import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { join } from 'node:path'
import { captureProviderWindow, launchApp, layoutAtWidth, openDemoWorkspace, resizeWindow } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'
import { readFileSync } from 'node:fs'
import type Catalog from '../shared/locales/en/thread.json'

const catalog = (lang: string) => JSON.parse(readFileSync(join('shared', 'locales', lang, 'thread.json'), 'utf8')) as typeof Catalog
const en = catalog('en')
const pt = catalog('pt-BR')

const originalId = 'e2e-thread'
const reportId = 'gallery-report'
const first = 'https://claude.ai/code/artifact/xingo?v=1&view=map%2Bchart#north'
const latest = 'https://claude.ai/public/artifacts/xingo?version=2&view=map%2Bchart#south'
const html = '<h2>Xingó</h2><p>Canindé de São Francisco</p>'
const reportTitle = 'Xingó'
const originalTitle = 'Atalaia'

type Fixture = {
  applyThreadState: (state: unknown) => void
  e2eExtraThreads: unknown[]
  e2eThreadSends: string[]
  __oxeOpenedExternal?: { url: string; opened: boolean }[]
  galleryCopies: string[]
  galleryReads: [string, number][]
}

const observations = (app: ElectronApplication) => app.evaluate(() => {
  const state = globalThis as unknown as Fixture
  return { sends: state.e2eThreadSends, copies: state.galleryCopies, reads: state.galleryReads, opens: state.__oxeOpenedExternal ?? [] }
})

// The standard fixture owns creation, the thread list and send recording. Extend its
// single snapshot with a second Claude conversation whose older replies are paged.
async function seedHistory(app: ElectronApplication, page: Page, failOnce: boolean) {
  await app.evaluate((_electron, title) => {
    const state = globalThis as unknown as Fixture
    state.applyThreadState({
      status: 'idle', provider: 'claude', title,
      events: [
        { type: 'message', id: 'user-note', role: 'user', text: 'https://claude.ai/artifact/user-only' },
        { type: 'message', id: 'answer-note', role: 'assistant', text: 'Atalaia' },
        { type: 'completed', status: 'completed' }
      ]
    })
  }, originalTitle)
  await expect(page.locator('[data-ui="chat-title"]')).toHaveText(originalTitle)
  const original = await page.evaluate(id => window.oxe.thread!.read(id), originalId)
  expect(original.thread.provider).toBe('claude')

  await app.evaluate(({ ipcMain, BrowserWindow }, args) => {
    const state = globalThis as unknown as Fixture
    const { original, reportId, first, latest, html, reportTitle } = args
    const report = {
      ...original.thread, id: reportId, title: reportTitle, updatedAt: original.thread.updatedAt - 10_000
    }
    state.e2eExtraThreads = [report]
    state.galleryCopies = []
    state.galleryReads = []
    const reply = (id: string, text: string) => ({ type: 'message', role: 'assistant', id, text })
    const events = [
      { type: 'message', role: 'user', id: 'request', text: 'Xingó' },
      reply('current', '[Xingó](' + latest + ')\n\n~~~html:map.html\n' + html + '\n~~~'),
      { type: 'completed', status: 'completed' }
    ]
    const total = events.length + 2
    for (const channel of ['thread:read', 'thread:history', 'clipboard:write-text']) ipcMain.removeHandler(channel)
    ipcMain.handle('thread:read', (_event, id: string) => {
      if (id === original.thread.id) return original
      if (id !== reportId) throw Error('Unexpected gallery conversation')
      return { thread: report, events, page: { before: 2, hasMore: true, total } }
    })
    let stalled = args.failOnce
    ipcMain.handle('thread:history', (_event, id: string, before: number) => {
      state.galleryReads.push([id, before])
      if (id !== reportId) throw Error('Unexpected history owner')
      if (stalled) {
        stalled = false
        return { events: [], before, hasMore: true, total }
      }
      if (before === 2) return { events: [reply('echo', '`' + first + '`')], before: 1, hasMore: true, total }
      if (before === 1) return { events: [reply('initial', first)], hasMore: false, total }
      throw Error('Unexpected history cursor')
    })
    // Never overwrite the desktop clipboard. External opens use launchApp's existing native recorder.
    ipcMain.handle('clipboard:write-text', (_event, text: string) => { state.galleryCopies.push(text); return true })
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('thread:changed', { threadId: reportId })
  }, { original, reportId, first, latest, html, reportTitle, failOnce })
}

async function openGallery(page: Page, copy: typeof en | typeof pt) {
  const more = page.locator('[data-ui="chat-header"]').getByRole('button', { name: copy.header.moreActions, exact: true })
  await more.press('Enter')
  const entry = page.getByRole('menuitem', { name: copy.gallery.title, exact: true })
  await expect(entry).toBeVisible()
  // Radix moves focus on a timer. Check each enabled item before sending the next key.
  const items = page.locator('[role="menu"]:visible [role^="menuitem"]:not([aria-disabled="true"])')
  const count = await items.count()
  for (let n = 0; n < count; n++) {
    await expect(items.nth(n)).toBeFocused()
    if (await entry.evaluate(node => node === document.activeElement)) break
    await page.keyboard.press('ArrowDown')
  }
  await expect(entry).toBeFocused()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: copy.gallery.title, exact: true })
  await expect(dialog).toBeVisible()
  return { dialog, more }
}

async function checkWidth(dialog: Locator) {
  await expect(dialog).toBeInViewport({ ratio: 0.99 })
  await expect.poll(() => dialog.evaluate(node =>
    [node, ...node.querySelectorAll('[data-dialog-body], article, .thread-artifact-card, button, select')]
      .every(element => element.scrollWidth <= element.clientWidth + 1)
  )).toBe(true)
}

test.describe.configure({ mode: 'default' })
for (const locale of ['pt-BR', 'en-US'] as const) {
  for (const appearance of ['light', 'dark'] as const) {
    test(`Claude gallery in Chat · ${locale} · ${appearance}`, async () => {
      test.setTimeout(150_000)
      const brazil = locale === 'pt-BR'
      const copy = brazil ? pt : en
      const { gallery, markdown } = copy
      const failOnce = brazil && appearance === 'dark'
      const { app, page, root, workspaceRoot } = await launchApp({ locale, appearance, env: { OXESPACE_DISABLE_AUTO_UPDATE: '1' } })
      try {
        expect(await app.evaluate(({ app }) => [app.getPath('userData'), process.env.OXESPACE_DB_PATH, process.env.OXESPACE_E2E_MOCK_NATIVE]))
          .toEqual([join(root, 'user-data'), join(root, 'oxespace.sqlite3'), '1'])
        await resizeWindow(app, 1280, 900)
        await installThreadFixtures(app, workspaceRoot)
        await openDemoWorkspace(page, workspaceRoot)
        await registerThreadProject(app, page, workspaceRoot)
        await openThreadWithState(app, page, workspaceRoot, 'conversation')
        await expect(page.locator('html')).toHaveAttribute('lang', brazil ? 'pt-BR' : 'en')
        await expect(page.locator('html')).toHaveAttribute('data-mode', appearance)
        await seedHistory(app, page, failOnce)

        const composer = page.locator('[data-thread-composer]:visible')
        const selectChat = async (id: string, title: string) => {
          await page.locator(`[data-thread-row="${id}"] [data-list-item]`).click()
          await expect(page.locator('[data-ui="chat-title"]')).toHaveText(title)
        }
        const capture = async (stage: string) => {
          await captureProviderWindow(app, page, `claude-gallery-${locale}-${appearance}-${stage}`)
        }
        const prior = brazil ? 'Preserve a legenda.' : 'Keep the legend.'
        await composer.fill('Atalaia · 01')
        await selectChat(reportId, reportTitle)
        await expect(composer).toHaveValue('')
        await composer.focus()
        await composer.pressSequentially(prior)
        await expect(composer).toHaveValue(prior)
        expect(await observations(app)).toEqual({ sends: ['Start'], reads: [], copies: [], opens: [] })

        const { dialog } = await openGallery(page, copy)
        if (failOnce) {
          await expect(dialog.getByRole('alert')).toHaveText(gallery.partial)
          await expect(dialog.getByText(latest, { exact: true })).toBeVisible()
          await capture('partial')
          await dialog.getByRole('button', { name: gallery.retry }).press('Enter')
        }
        const remote = dialog.getByRole('article', { name: 'xingo', exact: true })
        const local = dialog.getByRole('article', { name: 'map.html', exact: true })
        const versions = remote.getByRole('combobox', { name: gallery.choose.replace('{{name}}', 'xingo') })
        await expect(versions).toHaveValue('1')
        await expect(versions.locator('option')).toHaveCount(2)
        await expect(dialog.getByRole('article')).toHaveCount(2)
        await expect(remote.getByText(gallery.publicLink, { exact: true })).toBeVisible()
        await expect(remote.getByText(latest, { exact: true })).toBeVisible()
        await expect(local).toContainText(gallery.local)
        expect((await observations(app)).reads).toEqual((failOnce ? [2, 2, 1] : [2, 1]).map(before => [reportId, before]))
        await checkWidth(dialog)
        await capture('gallery')

        await layoutAtWidth(app, page, 700, 920)
        await versions.press('Home')
        await expect(versions).toHaveValue('0')
        await expect(remote.getByText(gallery.unknown, { exact: true })).toBeVisible()
        await expect(remote.getByText(first, { exact: true })).toBeVisible()
        await local.getByRole('button', { name: gallery.open }).press('Enter')
        const preview = local.getByRole('region', { name: markdown.htmlPreview })
        await expect(preview.getByRole('heading', { name: 'Xingó' })).toBeVisible()
        await preview.scrollIntoViewIfNeeded()
        await checkWidth(dialog)
        await capture('narrow')
        await local.getByRole('button', { name: markdown.copyCode }).press('Space')
        await expect.poll(async () => (await observations(app)).copies).toEqual([html])
        await remote.getByRole('button', { name: markdown.copyLink }).press('Space')
        await expect.poll(async () => (await observations(app)).copies).toEqual([html, first])
        expect((await observations(app)).opens).toEqual([])
        await remote.getByRole('button', { name: brazil ? 'Abrir no seu navegador' : 'Open in your browser' }).press('Enter')
        const confirm = page.getByTestId('external-link-dialog')
        await expect(confirm.getByTestId('external-link-url')).toHaveText(first)
        await confirm.getByRole('button', { name: brazil ? 'Abrir' : 'Open', exact: true }).press('Enter')
        await expect.poll(async () => (await observations(app)).opens).toEqual([{ url: first, opened: true }])

        await layoutAtWidth(app, page, 1280, 900)
        await remote.getByRole('button', { name: gallery.draft }).press('Enter')
        await expect(dialog).toHaveCount(0)
        const expected = prior + '\n\n' + gallery.update.replace('{{url}}', first)
        await expect(composer).toHaveValue(expected)
        await expect(composer).toBeFocused()
        await capture('draft')

        await selectChat(originalId, originalTitle)
        await expect(composer).toHaveValue('Atalaia · 01')
        const { dialog: empty, more } = await openGallery(page, copy)
        await expect(empty.getByText(gallery.empty, { exact: true })).toBeVisible()
        await expect(empty.getByRole('article')).toHaveCount(0)
        await page.keyboard.press('Escape')
        await expect(more).toBeFocused()
        await selectChat(reportId, reportTitle)
        await expect(composer).toHaveValue(expected)
        expect((await observations(app)).sends).toEqual(['Start'])
      } finally {
        await app.close()
      }
    })
  }
}
