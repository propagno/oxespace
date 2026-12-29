import { expect, test } from '@playwright/test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { modeButton } from './helpers/modes'
import { launchForPerf } from './helpers/perf-launch'

// Long unbroken tool output used to stall the main process when the media
// gallery was requested, including reads for an unrelated conversation.
const endurance = process.env.OXE_GALLERY_ENDURANCE === '1'
const pressure = endurance || process.env.OXE_GALLERY_PRESSURE === '1'
const size = endurance ? 100_000 : pressure ? 20000 : 1200
function seed(file: string, ids: string[]) {
  const db = new DatabaseSync(file)
  try {
    const insert = db.prepare('INSERT INTO conversation_events(thread_id, seq, data_json, rev) VALUES (?, ?, ?, 1)')
    const touch = db.prepare('UPDATE conversation_threads SET history_version = 1, revision = revision + 1 WHERE id = ?')
    const encoded = 'AB12/CD34+EF'.repeat(1300)
    db.exec('BEGIN IMMEDIATE')
    if (pressure) {
      const add = db.prepare('INSERT OR IGNORE INTO thread_project_contexts(project_id,root_path) SELECT id, ? FROM thread_projects LIMIT 1')
      for (let i = 0; i < 116; i++) {
        const dir = join(file, '..', 'root-' + i)
        mkdirSync(dir)
        add.run(dir)
      }
    }
    for (const [index, id] of ids.entries()) {
      touch.run(id)
      for (let i = 0; i < size; i++) {
        const event = index === 0 && i >= size - 25 && i < size - 1
          ? { type: 'tool', name: 'Read', state: 'completed', attempt: 1, detail: 'sample', output: encoded + ' found.png' + (pressure ? ' missing-' + (i % 12) + '.png' : '') }
          : { type: 'message', role: i % 2 ? 'assistant' : 'user', text: 'Conversation ' + index + ' message ' + i }
        if (endurance && index === 0 && i >= size - 125 && i < size - 25 && i % 2 === 1) {
          const offset = (i - size + 125) * 5
          event.text = Array.from({ length: 10 }, (_, n) => '![proof](image-' + (offset + n) + '.png)').join('\n')
        }
        insert.run(id, i, JSON.stringify({ id: id + '-' + i, ...event }))
      }
    }
    db.exec('COMMIT')
  } finally { db.close() }
}

test('switches long histories while reading media from a large tool result', async () => {
  test.setTimeout(endurance ? 1_800_000 : pressure ? 240_000 : 90_000)
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-gallery-switch-')))
  try {
    await exerciseGallery(root)
  } finally {
    if (realpathSync.native(root) === root) rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
})

async function exerciseGallery(root: string) {
  // A packaged build always uses this basename inside --user-data-dir.
  const file = join(root, 'oxespace.sqlite3')
  const repo = join(root, 'repo')
  mkdirSync(repo)
  const launch = () => launchForPerf({
    ...process.env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_DB_PATH: file, OXESPACE_E2E_MOCK_NATIVE: '0'
  })
  const setup = await launch()
  let ids: string[]
  try {
    const page = await setup.firstWindow()
    await page.getByTestId('btn-new-workspace').first().waitFor()
    // Even the short run must exercise a real image in the first document.
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 1024
      canvas.height = 512
      canvas.getContext('2d')!.fillRect(0, 0, 1024, 512)
      return canvas.toDataURL().split(',')[1]
    })
    const bytes = Buffer.from(png, 'base64')
    writeFileSync(join(repo, 'found.png'), bytes)
    if (endurance) for (let i = 0; i < 500; i++) writeFileSync(join(repo, 'image-' + i + '.png'), bytes)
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
    const last = (i: number) => timeline.getByText('Conversation ' + i + ' message ' + (size - 1), { exact: true })
    const samples: number[] = []
    const responses: number[] = []
    const terminal = process.env.OXE_GALLERY_TERMINAL === '1'
    const paneId = 'thread-shell:' + ids[0] + ':1'
    if (terminal) {
      const started = Date.now()
      await page.evaluate(async ({ id, paneId }) => {
        const { thread } = await window.oxe.thread!.read(id)
        await window.oxe.terminal.start({ workspaceId: thread.workspaceId, paneId, cols: 100, rows: 24 })
      }, { id: ids[0], paneId })
      console.log('[gallery-shell-start-ms]', Date.now() - started)
    }
    const echo = async (index: number) => {
      const token = 'OXE_GALLERY_' + index + '_READY'
      const start = Date.now()
      await page.evaluate(({ paneId, token }) => window.oxe.terminal.write({ paneId, data: 'echo ' + token + '\r' }), { paneId, token })
      const written = Date.now()
      let polls = 0
      let replayLength = 0
      let sawToken = false
      await expect.poll(async () => {
        const replay = await page.evaluate(async paneId => (await window.oxe.terminal.attach({ paneId })).replay, paneId)
        polls++
        replayLength = replay.length
        sawToken ||= replay.includes(token)
        // A command echoed by the line editor is not a shell response.
        return stripVTControlCharacters(replay).split(/[\r\n]+/).some(line => line.trim() === token)
      }, { timeout: 5000, intervals: [50, 100, 200] }).toBe(true).catch(error => {
        // No replay content, command text, user path or terminal identifier.
        console.log('[gallery-shell-timeout]', JSON.stringify({
          index, writeMs: written - start, waitMs: Date.now() - written, polls, replayLength, sawToken
        }))
        throw error
      })
      responses.push(Date.now() - start)
    }
    const galleryReads: number[] = []
    const paints: number[] = []
    const inputTimes: number[] = []
    for (let i = 0; i < (endurance ? 500 : pressure ? 40 : 10); i++) {
      const target = i % 2
      const row = page.locator('[data-thread-row="' + ids[target] + '"] [data-list-item]').first()
      await expect(row).toBeVisible()
      const start = Date.now()
      const switching = Promise.all([
        page.evaluate(async id => {
          const items = await window.oxe.media!.threadGallery(id)
          return items.some(item => item.name === 'found.png')
        }, ids[0]).then(found => {
          galleryReads.push(Date.now() - start)
          return found
        }),
        row.click().then(async () => {
          await expect(last(target)).toBeInViewport()
          paints.push(Date.now() - start)
        })
      ])
        .then(async ([found]) => {
          expect(found).toBe(true)
          await expect(last(target)).toBeInViewport()
          await expect(last(1 - target)).not.toBeVisible()
          samples.push(Date.now() - start)
        })
      await Promise.all([switching, terminal ? echo(i) : undefined])
      if (endurance && i % 50 === 0) console.log('[switch]', i, paints.at(-1))
      if (pressure) {
        const composer = page.locator('.thread-composer textarea:visible').first()
        await composer.focus()
        await page.evaluate(() => {
          const input = document.activeElement!
          input.addEventListener('input', () => {
            const at = performance.now()
            requestAnimationFrame(() => requestAnimationFrame(() => {
              input.setAttribute('data-test-time', String(performance.now() - at))
            }))
          }, { once: true })
        })
        await composer.press('x')
        await expect(composer).toHaveAttribute('data-test-time', /[0-9]/)
        inputTimes.push(await composer.evaluate(el => {
          const value = el.getAttribute('data-test-time')
          el.removeAttribute('data-test-time')
          return Number(value)
        }))
        await composer.press('Backspace')
        await expect(composer).toHaveValue('')
      }
    }
    console.log('[gallery-read-ms]', JSON.stringify(galleryReads))
    console.log('[gallery-switch-ms]', JSON.stringify(samples))
    if (terminal) {
      console.log('[gallery-shell-ms]', JSON.stringify(responses))
      await page.evaluate(paneId => window.oxe.terminal.stop({ paneId }), paneId)
    }
    if (pressure) {
      console.log('[gallery-input-ms]', JSON.stringify(inputTimes))
      console.log('[gallery-visible-ms]', JSON.stringify(paints))
    }
    page.on('response', response => {
      if (response.request().resourceType() === 'image') console.log('[gallery-image-status]', response.status())
    })
    page.on('requestfailed', req => {
      if (req.resourceType() === 'image') console.log('[gallery-image-failed]', req.failure()?.errorText)
    })
    const imageSize = await page.evaluate(async id => {
      const items = await window.oxe.media!.threadGallery(id)
      const image = new Image()
      const url = items.find(item => item.name === 'found.png')?.thumbUrl
      if (!url) throw new Error('Gallery fixture has no thumbnail URL')
      image.src = url
      await image.decode()
      return [image.naturalWidth, image.naturalHeight]
    }, ids[0])
    expect(imageSize).toEqual([160, 80])
    if (endurance) {
      const images = await page.evaluate(async id => (await window.oxe.media!.threadGallery(id))
        .filter(item => item.name.startsWith('image-')).length, ids[0])
      console.log('[gallery-images]', images)
      expect(images).toBe(500)
      expect(paints[0]).toBeLessThan(2000)
    }
  } finally { await app.close() }
}
