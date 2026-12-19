import { expect, test } from '@playwright/test'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { modeButton } from '../helpers/modes'
import { launchForPerf } from '../helpers/perf-launch'

const hidden = 13_262
const windowSize = 250

async function seedHistory(file: string, id: string) {
  const { default: Database } = await import('better-sqlite3')
  const db = new Database(file, { fileMustExist: true })
  try {
    const insert = db.prepare('INSERT INTO conversation_events(thread_id, seq, data_json) VALUES (?, ?, ?)')
    db.transaction(() => {
      db.prepare('UPDATE conversation_threads SET history_version = 1 WHERE id = ?').run(id)
      for (let i = 0; i < hidden + windowSize; i++) {
        insert.run(id, i, JSON.stringify({
          type: 'message', id: 'm-' + i, role: i % 2 ? 'assistant' : 'user', text: 'Synthetic message ' + i
        }))
      }
    })()
  } finally { db.close() }
}

for (const locale of ['en-US', 'pt-BR']) {
  test('earlier history advances one batch and keeps the reading anchor in ' + locale, async () => {
    test.setTimeout(120_000)
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-earlier-')))
    const database = join(root, 'oxespace.sqlite3')
    const repo = join(root, 'repo')
    mkdirSync(repo)
    const launch = () => launchForPerf({
      ...process.env, OXESPACE_DB_PATH: database, OXESPACE_LOCALE: locale,
      OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0'
    })
    const setup = await launch()
    let id: string
    try {
      const page = await setup.firstWindow()
      await page.getByTestId('btn-new-workspace').first().waitFor()
      id = await page.evaluate(async path => {
        const api = window.oxe.thread!
        const project = await api.addProject(path)
        return (await api.create({ projectId: project.projectId, provider: 'claude' })).thread.id
      }, repo)
    } finally { await setup.close() }
    await seedHistory(database, id)
    const app = await launch()
    try {
      const page = await app.firstWindow()
      await page.getByTestId('btn-new-workspace').first().waitFor()
      await page.emulateMedia({ colorScheme: locale === 'pt-BR' ? 'light' : 'dark' })
      await page.setViewportSize({ width: locale === 'pt-BR' ? 1024 : 1440, height: 800 })
      await modeButton(page, 'thread').click()
      await page.locator('[data-thread-row="' + id + '"] [data-list-item]').first().click()
      const timeline = page.locator('.thread-timeline')
      const message = (seq: number) => timeline.locator('.thread-virtual-row').getByText('Synthetic message ' + seq, { exact: true })
      await expect(message(hidden + windowSize - 1)).toBeInViewport()
      const earlier = page.getByTestId('thread-load-earlier-pill')
      await expect(earlier).toHaveText(locale === 'pt-BR' ? /50 eventos/ : /50 events/)
      // Home intentionally loads the first page. Moving the viewport back to
      // the top after that should not trigger any extra requests by itself.
      await timeline.press('Home')
      await expect(timeline.locator('.thread-virtual-space')).toHaveAttribute('data-total-rows', String(windowSize + 50))
      await expect.poll(() => timeline.evaluate(el => el.scrollTop)).toBeGreaterThan(100)
      await expect(message(hidden)).toBeInViewport()
      await timeline.evaluate(el => { el.scrollTop = 0 })
      for (const top of [hidden - 50, hidden - 100]) {
        const anchor = message(top)
        await expect(anchor).toBeInViewport()
        // The first turn gains a separator when it moves away from index zero.
        // Measure the virtual row itself, including that separator.
        const row = timeline.locator('.thread-virtual-row').filter({ has: page.getByText('Synthetic message ' + top, { exact: true }) })
        const y = await row.evaluate(el => el.getBoundingClientRect().top)
        if (top === hidden - 50) await earlier.click()
        else await earlier.press('Enter')
        await expect.poll(() => timeline.evaluate(el => el.scrollTop)).toBeGreaterThan(100)
        await expect.poll(() => row.evaluate(async (el, initial) => {
          await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
          return Math.abs(el.getBoundingClientRect().top - initial)
        }, y)).toBeLessThan(5)
        await expect(anchor).toBeInViewport()
        await timeline.evaluate(el => { el.scrollTop = 0 })
        await expect(message(top - 50)).toBeInViewport()
        await expect(message(top - 51)).toHaveCount(0)
      }
    } finally { await app.close() }
  })
}
