import { expect, test } from '@playwright/test'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { modeButton } from './helpers/modes'
import { launchForPerf } from './helpers/perf-launch'

// Long unbroken tool output used to stall the main process when the media
// gallery was requested, including reads for an unrelated conversation.
function seed(file: string, ids: string[]) {
  const db = new DatabaseSync(file)
  try {
    const insert = db.prepare('INSERT INTO conversation_events(thread_id, seq, data_json, rev) VALUES (?, ?, ?, 1)')
    const touch = db.prepare('UPDATE conversation_threads SET history_version = 1, revision = revision + 1 WHERE id = ?')
    const encoded = 'AB12/CD34+EF'.repeat(1300)
    db.exec('BEGIN IMMEDIATE')
    for (const [index, id] of ids.entries()) {
      touch.run(id)
      for (let i = 0; i < 1200; i++) {
        const event = index === 0 && i >= 1175 && i < 1199
          ? { type: 'tool', name: 'Read', state: 'completed', attempt: 1, detail: 'sample', output: encoded + ' found.png' }
          : { type: 'message', role: i % 2 ? 'assistant' : 'user', text: 'Conversation ' + index + ' message ' + i }
        insert.run(id, i, JSON.stringify({ id: id + '-' + i, ...event }))
      }
    }
    db.exec('COMMIT')
  } finally { db.close() }
}

test('switches long histories while reading media from a large tool result', async () => {
  test.setTimeout(90_000)
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-gallery-switch-')))
  const file = join(root, 'app.sqlite3')
  const repo = join(root, 'repo')
  mkdirSync(repo)
  writeFileSync(join(repo, 'found.png'), 'fixture')
  const launch = () => launchForPerf({
    ...process.env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_DB_PATH: file, OXESPACE_E2E_MOCK_NATIVE: '0'
  })
  const setup = await launch()
  let ids: string[]
  try {
    const page = await setup.firstWindow()
    await page.getByTestId('btn-new-workspace').first().waitFor()
    ids = await page.evaluate(async path => {
      const api = window.oxe.thread!
      const { projectId } = await api.addProject(path)
      const first = await api.create({ projectId, provider: 'codex' })
      const second = await api.create({ projectId, provider: 'claude' })
      return [first.thread.id, second.thread.id]
    }, repo)
  } finally { await setup.close() }

  seed(file, ids)
  const app = await launch()
  try {
    const page = await app.firstWindow()
    await modeButton(page, 'thread').click()
    const timeline = page.locator('.thread-timeline:visible')
    const last = (i: number) => timeline.getByText('Conversation ' + i + ' message 1199', { exact: true })
    const samples: number[] = []
    for (let i = 0; i < 10; i++) {
      const target = i % 2
      const row = page.locator('[data-thread-row="' + ids[target] + '"] [data-list-item]').first()
      await expect(row).toBeVisible()
      const start = Date.now()
      const [found] = await Promise.all([
        page.evaluate(async id => {
          const items = await window.oxe.media!.threadGallery(id)
          return items.some(item => item.name === 'found.png')
        }, ids[0]),
        row.click()
      ])
      expect(found).toBe(true)
      await expect(last(target)).toBeInViewport()
      await expect(last(1 - target)).not.toBeVisible()
      samples.push(Date.now() - start)
    }
    console.log('[gallery-switch-ms]', JSON.stringify(samples))
  } finally { await app.close() }
})
