import { _electron as electron, expect, test } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { modeButton } from './helpers/modes'

// Valid 4x4 bright teal PNG (real decodable image so Chromium naturalWidth === 4)
const PNG_4X4_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGP4z8DAwMDAxAAABQMB/1p0aOAAAAAASUVORK5CYII='

test('end-to-end real Electron verification: Channels+OxeAgents, oxe-media:// + Lightbox + PathLink, Archived clearAll, Personal Agent Terminal', async () => {
  test.setTimeout(180_000)
  const SHOTS_DIR = test.info().outputPath('e2e-shots')
  mkdirSync(SHOTS_DIR, { recursive: true })

  const root = mkdtempSync(join(tmpdir(), 'oxe-real-e2e-'))
  const wsDir = join(root, 'demo-workspace')
  mkdirSync(join(wsDir, 'shots'), { recursive: true })
  mkdirSync(join(wsDir, 'renders'), { recursive: true })

  const pngPath = join(wsDir, 'shots', 'demo-banner.png')
  const mp4Path = join(wsDir, 'renders', 'demo-clip.mp4')
  writeFileSync(pngPath, Buffer.from(PNG_4X4_BASE64, 'base64'))
  // Minimal fake MP4 payload (4096 bytes) to verify HTTP 206 byte-range streaming
  const mp4Buf = Buffer.alloc(4096, 0x41)
  Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]).copy(mp4Buf, 0)
  writeFileSync(mp4Path, mp4Buf)

  const consoleErrors: string[] = []
  const pageErrors: string[] = []

  const app = await electron.launch({
    args: [join(process.cwd(), 'e2e/electron-main.cjs')],
    env: {
      ...process.env,
      OXESPACE_DISABLE_SINGLE_INSTANCE: '1',
      HOME: root,
      USERPROFILE: root,
      OXESPACE_LOCALE: 'pt-BR',
      OXESPACE_DB_PATH: join(root, 'db.sqlite3')
    }
  })

  let createdAgentSlug: string | null = null
  try {
    const page = await app.firstWindow()
    page.on('console', msg => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    page.on('pageerror', err => pageErrors.push(String(err)))

    await page.waitForURL(/index\.html/)
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setSize(1440, 920)
      win.show()
      win.focus()
    })
    await page.getByTestId('btn-new-workspace').waitFor({ state: 'visible', timeout: 30_000 })

    // 1. Channels beta is enabled by default without env flag
    const channelState = await page.evaluate(() => window.oxe.channel!.state())
    expect(channelState.enabled).toBe(true)

    // 2. Register real temp workspace & check personal OxeAgents
    const addedWs = await page.evaluate(async (dir: string) => {
      const created = await window.oxe.workspace.create({ name: 'Demo Workspace', rootPath: dir })
      if (!('id' in created)) throw new Error('Workspace creation refused')
      return created
    }, wsDir)
    expect(addedWs.id).toBeTruthy()

    let agents = await page.evaluate(() => window.oxe.oxeAgents!.list())
    if (agents.length === 0) {
      const created = await page.evaluate(() => window.oxe.oxeAgents!.create({
        name: 'Design Reviewer',
        provider: 'claude',
        brief: 'Reviews UI layouts and visual media.'
      }))
      createdAgentSlug = created.slug
      agents = await page.evaluate(() => window.oxe.oxeAgents!.list())
    }
    expect(agents.length).toBeGreaterThan(0)
    const targetAgent = agents.find(a => a.name.includes(' ')) ?? agents[0]

    // Switch to OxeChat mode
    await modeButton(page, 'thread').click()
    await page.waitForTimeout(300)

    // 3. ChannelsDialog: create channel, change accessMode live, add OxeAgent with spaces in name (bug fix!), add 2nd member, set lead, verify sidebar listAll
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('oxe:open-channels', { detail: { focusCreate: true } }))
    })
    const channelsDialog = page.getByTestId('channels-dialog')
    await expect(channelsDialog).toBeVisible()

    // Fill channel name & create with default 'ask'
    await channelsDialog.locator('input[placeholder*="design-review"]').fill('design-review')
    await channelsDialog.locator('form button[type="submit"]').first().click()

    const panel = channelsDialog.getByTestId('channel-panel')
    await expect(panel).toBeVisible()
    await expect(panel.getByRole('heading', { name: 'design-review' })).toBeVisible()

    // Change channel accessMode live from 'ask' -> 'full'
    const channelAccessSelect = panel.getByLabel(/Permissão do canal|Channel access/i)
    await expect(channelAccessSelect).toHaveValue('ask')
    await channelAccessSelect.selectOption('full')
    await expect(channelAccessSelect).toHaveValue('full')

    // Pick real OxeAgent (with spaces in display name, e.g., "OXE Frontend Prototyper")
    const agentSelect = panel.getByLabel(/OxeAgent/i)
    await agentSelect.selectOption(targetAgent.slug)
    const handleInput = panel.getByLabel(/Nome \(usado depois do @\)|Name \(used after @\)/i)
    const autoHandle = await handleInput.inputValue()
    expect(autoHandle).toMatch(/^[A-Za-z0-9_.-]{1,32}$/)
    expect(autoHandle).not.toContain(' ')

    // Pick member permission 'full' and click Add member
    await panel.getByLabel(/^Permissão$|^Access$/i).selectOption('full')
    await panel.getByRole('button', { name: /Adicionar membro|Add member/i }).click()

    // The first member unlocks the composer. Open the roster to verify the saved handle.
    await expect(panel.getByRole('button', { name: 'Escrever para @' + autoHandle, exact: true })).toBeVisible()
    const members = panel.getByRole('button', { name: /^1 (membro|member)$/i })
    await expect(members).toHaveAttribute('aria-expanded', 'false')
    await members.click()
    await expect(members).toHaveAttribute('aria-expanded', 'true')
    await expect(panel.locator('strong', { hasText: `@${autoHandle}` })).toBeVisible()
    await expect(channelsDialog.locator('[data-intent="danger"]')).toHaveCount(0)

    // Add a 2nd custom member with spaces typed manually -> must sanitize automatically
    await agentSelect.selectOption('')
    await handleInput.fill('Backend Specialist')
    await panel.getByRole('button', { name: /Adicionar membro|Add member/i }).click()
    await expect(panel.locator('strong', { hasText: '@Backend-Specialist' })).toBeVisible()

    // Screenshot #1: ChannelsDialog with real OxeAgent + custom member + editable accessMode
    // Also assert ZERO horizontal overflow inside channel panel!
    const channelOverflow = await panel.evaluate(el => ({
      scrollW: el.scrollWidth,
      clientW: el.clientWidth
    }))
    expect(channelOverflow.scrollW).toBeLessThanOrEqual(channelOverflow.clientW + 2)
    await page.screenshot({ path: join(SHOTS_DIR, '01-channels-oxeagents-real.png') })

    // Channels live in Agent. Open the saved channel from its sidebar before returning to Chat.
    await page.keyboard.press('Escape')
    await expect(channelsDialog).toBeHidden()
    await page.locator('button[data-app-mode="agent"]').click()
    const channelRow = page.locator('button.agent-row').filter({ hasText: 'design-review' })
    await expect(channelRow).toBeVisible()
    await channelRow.click()
    await expect(channelRow).toHaveAttribute('aria-current', 'true')
    await expect(page.getByTestId('channel-panel')).toBeVisible()
    await modeButton(page, 'thread').click()

    // 4. Media protocol (oxe-media://) + CSP + HTTP 200 image + HTTP 206 range video + outside-scope block
    const pngFileUrl = pathToFileURL(pngPath).href
    const mp4FileUrl = pathToFileURL(mp4Path).href

    const outsidePath = process.platform === 'win32' ? 'C:\\Windows\\System32\\drivers\\etc\\hosts' : '/etc/hosts'
    const mediaCheck = await page.evaluate(
      async ({ pngUrl, mp4Url, wsId, blockedPath }) => {
        const media = window.oxe.media!
        const resImg = await media.resolve({ target: pngUrl, workspaceId: wsId })
        const resBare = await media.resolve({ target: 'demo-banner.png', workspaceId: wsId })
        const resVid = await media.resolve({ target: mp4Url, workspaceId: wsId })
        const resBlocked = await media.resolve({ target: blockedPath, workspaceId: wsId })
        return { resImg, resBare, resVid, resBlocked }
      },
      { pngUrl: pngFileUrl, mp4Url: mp4FileUrl, wsId: addedWs.id, blockedPath: outsidePath }
    )

    expect(mediaCheck.resImg.ok).toBe(true)
    expect(mediaCheck.resImg.mediaUrl).toMatch(/^oxe-media:\/\//)
    expect(mediaCheck.resBare.ok).toBe(true)
    expect(mediaCheck.resBare.name).toBe('demo-banner.png')
    expect(mediaCheck.resVid.ok).toBe(true)
    expect(mediaCheck.resBlocked.ok).toBe(false)
    expect(mediaCheck.resBlocked.outsideScope).toBe(true)

    // Verify real oxe-media:// protocol handler directly via Electron session.defaultSession.fetch (HTTP 200 image + HTTP 206 byte-range video)
    const protoCheck = await app.evaluate(
      async ({ session }, { imgUrl, vidUrl }) => {
        const imgResp = await session.defaultSession.fetch(imgUrl)
        const vidResp = await session.defaultSession.fetch(vidUrl, { headers: { Range: 'bytes=0-63' } })
        return {
          imgStatus: imgResp.status,
          imgType: imgResp.headers.get('content-type') ?? '',
          vidStatus: vidResp.status,
          vidRange: vidResp.headers.get('content-range') ?? ''
        }
      },
      { imgUrl: mediaCheck.resImg.mediaUrl!, vidUrl: mediaCheck.resVid.mediaUrl! }
    )
    expect(protoCheck.imgStatus).toBe(200)
    expect(protoCheck.imgType).toContain('image/png')
    expect(protoCheck.vidStatus).toBe(206)
    expect(protoCheck.vidRange).toBe('bytes 0-63/4096')

    // 5. Real Thread with Markdown file:// MediaCard + inline PathLink -> MediaLightbox
    const { templateThreadId, projectId } = await page.evaluate(
      async ({ rootPath }) => {
        const threadApi = window.oxe.thread!
        const project = await threadApi.addProject(rootPath)
        const snap = await threadApi.create({
          projectId: project.projectId,
          rootPath,
          provider: 'claude'
        })
        return { templateThreadId: snap.thread.id, projectId: project.projectId }
      },
      { rootPath: wsDir }
    )

    // Clone a fresh uncached thread row + real user/assistant messages into SQLite so ThreadOrchestrator reads them natively!
    const seededThreadId = 'thread-media-e2e'
    {
      const db = new DatabaseSync(join(root, 'db.sqlite3'))
      const row = db.prepare('SELECT * FROM conversation_threads WHERE id = ?').get(templateThreadId) as Record<string, unknown>
      const now = Date.now()
      const threadData = { ...JSON.parse(String(row.data_json)), id: seededThreadId, title: 'Preview de Mídia Real', createdAt: now, updatedAt: now }
      const nextRow: Record<string, unknown> = {
        ...row,
        id: seededThreadId,
        data_json: JSON.stringify(threadData),
        events_json: '[]',
        history_version: 1,
        epoch: 'e2e-epoch',
        revision: 1
      }
      const cols = Object.keys(nextRow)
      db.prepare(`INSERT INTO conversation_threads (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
        .run(...cols.map(c => nextRow[c] as string | number | null))
      const turnId = 'turn-media-1'
      const userEvt = JSON.stringify({
        id: turnId,
        type: 'message',
        role: 'user',
        text: 'Gere um banner PNG e me mostre aqui',
        createdAt: now - 1000
      })
      const assistantText = `Aqui está a imagem gerada:\n\n[demo-banner.png](${pngFileUrl})\n\nVocê também pode clicar direto no nome inline \`demo-banner.png\` para abrir o viewer.`
      const assistantEvt = JSON.stringify({
        id: 'evt-media-1',
        type: 'message',
        role: 'assistant',
        text: assistantText,
        createdAt: now
      })
      db.prepare('INSERT INTO conversation_events (thread_id, seq, turn_id, data_json, rev) VALUES (?, ?, ?, ?, ?)').run(seededThreadId, 0, turnId, userEvt, 1)
      db.prepare('INSERT INTO conversation_events (thread_id, seq, turn_id, data_json, rev) VALUES (?, ?, ?, ?, ?)').run(seededThreadId, 1, turnId, assistantEvt, 1)
      db.close()
    }

    // Reload to ensure real SQLite hydration + select the thread
    await page.reload()
    await page.waitForURL(/index\.html/)
    await modeButton(page, 'thread').waitFor({ state: 'visible', timeout: 30_000 })
    await modeButton(page, 'thread').click()
    await page.getByText('Preview de Mídia Real').first().click()

    // Verify MediaCard rendered real image over oxe-media:// (CSP + protocol + naturalWidth > 0!)
    const mediaCard = page.getByTestId('media-card').first()
    await expect(mediaCard).toBeVisible({ timeout: 15_000 })
    const imgEl = mediaCard.locator('img')
    await expect(imgEl).toBeVisible({ timeout: 10_000 })
    await expect.poll(() => imgEl.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBe(4)

    // Screenshot #2: MediaCard rendered inline in real OxeChat conversation
    await page.screenshot({ path: join(SHOTS_DIR, '02-media-card-real.png') })

    // Open MediaLightbox from MediaCard, test zoom, capture screenshot #3, close with Escape
    await imgEl.click()
    const lightbox = page.getByTestId('media-lightbox')
    await expect(lightbox).toBeVisible()
    const closePreview = lightbox.getByRole('button', { name: /^(Fechar|Close)$/ })
    const controls = await lightbox.locator('header button').evaluateAll(buttons =>
      buttons.map(button => button.getBoundingClientRect().top))
    expect(Math.min(...controls)).toBeGreaterThanOrEqual(36)
    await expect(closePreview).toBeVisible()
    expect(await closePreview.evaluate(button => button.getBoundingClientRect().right < window.innerWidth / 2)).toBe(true)
    await lightbox.getByRole('button', { name: /Aumentar zoom|Zoom in/i }).click()
    await expect(lightbox).toContainText('125%')
    await page.screenshot({ path: join(SHOTS_DIR, '03-media-lightbox-real.png') })
    await page.keyboard.press('Escape')
    await expect(lightbox).toBeHidden()
    await imgEl.click()
    await closePreview.click()
    await expect(lightbox).toBeHidden()
    await expect(imgEl).toBeVisible()

    // Click bare inline code PathLink `demo-banner.png` -> must open fullscreen MediaLightbox directly!
    await page.locator('.path-link', { hasText: 'demo-banner.png' }).click()
    await expect(page.getByTestId('media-lightbox')).toBeVisible({ timeout: 10_000 })
    // Verify MediaLightbox is portaled to body and covers full viewport (not trapped inside message column!)
    const lightboxBox = await page.getByTestId('media-lightbox').boundingBox()
    expect(lightboxBox?.width).toBeGreaterThan(1200)
    expect(lightboxBox?.height).toBeGreaterThan(700)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('media-lightbox')).toBeHidden()

    // 6. ArchivedThreadsDialog + clearArchived IPC
    const archivedIds = await page.evaluate(
      async ({ projId, rootPath }) => {
        const threadApi = window.oxe.thread!
        const a = await threadApi.create({ projectId: projId, rootPath, provider: 'claude' })
        const b = await threadApi.create({ projectId: projId, rootPath, provider: 'claude' })
        await threadApi.command!(a.thread.id, '/rename Arquivada 1')
        await threadApi.command!(b.thread.id, '/rename Arquivada 2')
        await threadApi.command!(a.thread.id, '/archive confirm')
        await threadApi.command!(b.thread.id, '/archive confirm')
        return [a.thread.id, b.thread.id]
      },
      { projId: projectId, rootPath: wsDir }
    )
    expect(archivedIds).toHaveLength(2)

    const openArchivedBtn = page.getByTestId('open-archived-dialog-btn')
    await expect(openArchivedBtn).toBeVisible({ timeout: 10_000 })
    await openArchivedBtn.click()

    const archivedDialog = page.getByTestId('archived-threads-dialog')
    await expect(archivedDialog).toBeVisible()
    await expect(archivedDialog).toContainText('Arquivada 1')
    await expect(archivedDialog).toContainText('Arquivada 2')

    // Screenshot #4: ArchivedThreadsDialog
    await page.screenshot({ path: join(SHOTS_DIR, '04-archived-dialog-real.png') })

    // Clear all archived via real thread:clear-archived IPC
    await archivedDialog.getByTestId('clear-archived-btn').click()
    await page.getByRole('button', { name: /Excluir tudo|Delete all/i }).click()
    await expect.poll(async () => {
      const list = await page.evaluate(() => window.oxe.thread!.list())
      return list.filter(t => t.archived).length
    }).toBe(0)
    await page.keyboard.press('Escape')

    // 7. Personal OxeAgent Terminal (§2.10 bugfix: hidden oxeagent:* project must NOT fail with "Project directory is unavailable")
    const terminalCheck = await page.evaluate(async (agent: { slug: string; homePath?: string }) => {
      const personalProjectId = `oxeagent:${agent.slug}`
      const snap = await window.oxe.thread!.create({
        projectId: personalProjectId,
        rootPath: agent.homePath || '',
        provider: 'claude'
      })
      const paneId = `term-e2e-${snap.thread.id}`
      try {
        await window.oxe.terminal.start({ paneId, workspaceId: personalProjectId })
        await window.oxe.terminal.stop({ paneId }).catch(() => {})
        return { ok: true, error: '' }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }, targetAgent)

    expect(terminalCheck.error).not.toMatch(/Project directory is unavailable/i)

    // 8. Delete the channel via UI confirm dialog to verify full CRUD lifecycle
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('oxe:open-channels'))
    })
    await expect(channelsDialog).toBeVisible()
    await channelsDialog.getByRole('button', { name: /Excluir canal #design-review|Delete channel #design-review/i }).click()
    await page.getByRole('button', { name: /^Excluir canal$|^Delete channel$/i }).click()
    await expect.poll(async () => {
      const all = await page.evaluate(() => window.oxe.channel!.listAll!())
      return all.length
    }).toBe(0)

    expect(pageErrors).toEqual([])
    expect(consoleErrors).toEqual([])
  } finally {
    if (createdAgentSlug) {
      const win = app.windows()[0]
      if (win) await win.evaluate((slug: string) => window.oxe.oxeAgents!.delete(slug), createdAgentSlug).catch(() => {})
    }
    await app.close()
    try { rmSync(root, { recursive: true, force: true }) } catch { /* Windows SQLite lock release */ }
  }
})
