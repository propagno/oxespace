/**
 * OXE-P · WebGL terminals keep their glyphs across workspace switches, OxeCode ↔ OxeChat trips, LRU reclaim past
 * MAX_WEBGL_CONTEXTS and a forced WebGL context loss.
 *
 * The bug (1.6.3 RC, video of 29/11): @xterm/addon-webgl shares one glyph atlas between terminals with the same font,
 * theme and DPR. Each renderer caches, per cell, where its glyph sits in that atlas. `clearTextureAtlas()` on ONE
 * terminal wipes and repacks the shared atlas but only resets that terminal's cell cache, so every other live WebGL
 * terminal keeps drawing its unchanged cells from the old positions: the layout and colours are right, the glyphs are
 * wrong, until the cell changes. 1.6.3 called it on every WebGL creation (warm-pool reveal, return to OxeCode, LRU).
 *
 * Oracle, per visible WebGL pane after each step (nothing here clears the atlas, so the probe never causes what it
 * measures):
 *  - stale cells: printable cells in the renderer's model whose glyph is no longer in the atlas cache (only a clear
 *    removes one, so each is drawn from a position that now holds another glyph or nothing);
 *  - pixels: the frame as the pane draws it now, against the frame after that pane alone rebuilds its cell cache
 *    from the current atlas (renderer._clearModel, no atlas change). A pane is corrupt when either check fails.
 * Output: `[ATLAS] …` lines and test-results/atlas/results.txt, a screenshot of the first corrupt steps.
 * Runs on CI through manual-ops.yml `acceptance`: product_ref=main reproduces, the fix branch passes.
 */
import { _electron as electron, test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { launchForPerf, packagedExecutable } from '../helpers/perf-launch'

const OUT = join(process.cwd(), 'test-results', 'atlas')
const RESULTS = join(OUT, 'results.txt')
const INHERITED = /^(OXESPACE_|AI_MEMORY_)/i
const ROUNDS = Number(process.env.ATLAS_ROUNDS ?? 3)
/** 16 panes in all: more than MAX_WEBGL_CONTEXTS (14), so the warm pool reclaims contexts while the user moves around. */
const WORKSPACES: Array<{ name: string; panes: number }> = [
  { name: 'atlas-alfa', panes: 2 }, { name: 'atlas-bravo', panes: 2 }, { name: 'atlas-charlie', panes: 4 },
  { name: 'atlas-delta', panes: 4 }, { name: 'atlas-echo', panes: 4 }
]

const lines: string[] = []
const T0 = Date.now()
const log = (line: string): void => { const out = `${line} t=+${((Date.now() - T0) / 1000).toFixed(2)}s`; lines.push(out); console.log(out) }

function cleanEnv(root: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !INHERITED.test(key)) env[key] = value
  return { ...env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: join(root, 'oxespace.sqlite3'),
    CLAUDE_CONFIG_DIR: join(root, 'claude-home'), CODEX_HOME: join(root, 'codex-home'), GIT_CEILING_DIRECTORIES: root }
}

async function killApp(app: ElectronApplication): Promise<void> {
  const pid = app.process().pid
  await Promise.race([app.close().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 8_000))])
  if (!pid) return
  try { process.kill(pid, 0) } catch { return }
  try { if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(pid, 'SIGKILL') } catch { /* gone */ }
}

const shownHost = (page: Page) => page.locator('.workspace-host:not(.workspace-host-hidden)')

async function createWorkspace(page: Page, dir: string, panes: number): Promise<void> {
  mkdirSync(dir, { recursive: true })
  await page.getByTestId('btn-new-workspace').click()
  await page.getByTestId('wizard-dir-input').fill(dir)
  await page.getByTestId(`wizard-layout-card-${panes}`).click()
  await page.getByTestId('wizard-launch-btn').click()
  await expect(shownHost(page).getByTestId('terminal-pane')).toHaveCount(panes, { timeout: 60_000 })
}

async function selectWorkspace(page: Page, name: string): Promise<void> {
  await page.getByTestId('sidebar-workspace-item').filter({ hasText: name }).getByTestId('sidebar-workspace-select').click({ timeout: 5_000 })
  await expect(shownHost(page).getByTestId('terminal-pane').first()).toBeVisible({ timeout: 10_000 })
}

async function visiblePaneIds(page: Page): Promise<string[]> {
  return await shownHost(page).getByTestId('terminal-pane').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-pane-id') ?? '').filter(Boolean))
}

/** window.__atlas: finds a pane's xterm through the TerminalView's refs (React fiber), fills it, and checks its glyphs. */
async function installAtlasProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    type Renderer = {
      _glyphRenderer?: { value?: unknown }
      _charAtlas?: { _cacheMap?: { get: (a: number, b: number, c: number, d: number) => unknown } }
      _model?: { cells: Uint32Array }
      _clearModel?: (clearGlyphRenderer: boolean) => void
    }
    type Term = {
      rows: number; cols: number; options: Record<string, unknown>
      write: (data: string) => void; refresh: (start: number, end: number) => void
      buffer: { active: { viewportY: number; getLine: (y: number) => { translateToString: (trim?: boolean) => string } | undefined } }
      _core?: { _renderService?: { _renderer?: { value?: Renderer } } }
    }
    const isTerm = (o: unknown): o is Term => { const t = o as Term | null; return !!t && typeof t === 'object' && typeof t.rows === 'number' && typeof t.refresh === 'function' && !!t.buffer?.active }
    const find = (paneId: string): Term | null => {
      const pane = document.querySelector(`[data-testid="terminal-pane"][data-pane-id="${paneId}"]`)
      if (!pane) return null
      const nodes = [pane.querySelector('.xterm'), ...Array.from(pane.querySelectorAll('div')).slice(0, 40)].filter(Boolean) as Element[]
      for (const node of nodes) {
        const key = Object.keys(node).find(k => k.startsWith('__reactFiber$'))
        if (!key) continue
        let fiber = (node as unknown as Record<string, unknown>)[key] as { memoizedState?: unknown; return?: unknown } | undefined
        for (let depth = 0; fiber && depth < 60; depth++) {
          let hook = fiber.memoizedState as { memoizedState?: unknown; next?: unknown } | null | undefined
          for (let i = 0; hook && typeof hook === 'object' && i < 80; i++) {
            const value = hook.memoizedState as { current?: unknown } | undefined
            if (isTerm(value)) return value
            if (value && typeof value === 'object' && isTerm(value.current)) return value.current
            hook = hook.next as typeof hook
          }
          fiber = fiber.return as typeof fiber
        }
      }
      return null
    }
    const webglRenderer = (term: Term): Renderer | null => {
      const r = term._core?._renderService?._renderer?.value
      return r && r._glyphRenderer && r._charAtlas && r._model ? r : null
    }
    const canvasOf = (paneId: string): HTMLCanvasElement | null =>
      document.querySelector(`[data-testid="terminal-pane"][data-pane-id="${paneId}"] .xterm-screen > canvas:not(.xterm-link-layer)`)
    const frame = (): Promise<void> => new Promise(resolve => requestAnimationFrame(() => resolve()))
    const textOf = (term: Term): string => {
      const out: string[] = []
      for (let y = 0; y < term.rows; y++) out.push(term.buffer.active.getLine(term.buffer.active.viewportY + y)?.translateToString(true) ?? '')
      return out.join('\n')
    }
    /** Redraws the pane and reads its WebGL drawing buffer in the same frame, after xterm's own render callback. */
    const readFrame = (term: Term, canvas: HTMLCanvasElement): Promise<{ w: number; h: number; px: Uint8Array } | null> => new Promise(resolve => {
      term.refresh(0, term.rows - 1)
      requestAnimationFrame(() => {
        const gl = canvas.getContext('webgl2')
        if (!gl || gl.isContextLost()) { resolve(null); return }
        const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight
        const px = new Uint8Array(w * h * 4)
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px)
        resolve({ w, h, px })
      })
    })
    const staleCells = (renderer: Renderer): number => {
      const cells = renderer._model!.cells
      const cache = renderer._charAtlas!._cacheMap
      if (!cache) return -1
      let stale = 0
      for (let i = 0; i + 3 < cells.length; i += 4) {
        const code = cells[i]
        if (code < 33 || code > 126) continue
        if (!cache.get(code, cells[i + 1], cells[i + 2], cells[i + 3])) stale++
      }
      return stale
    }
    const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789#$%&@*+=<>?/{}[]~^'
    const scope = window as unknown as Record<string, unknown>
    scope.__atlas = {
      found: (paneId: string) => find(paneId) !== null,
      /** Distinct text per pane (rotated alphabet, six colours), so a repacked atlas puts other glyphs where it read. */
      fill: (paneId: string, k: number) => {
        const term = find(paneId)
        if (!term) return false
        term.options.cursorBlink = false
        let text = '\x1b[2J\x1b[3J\x1b[H'
        for (let r = 0; r < Math.min(18, term.rows - 2); r++) {
          const start = (k * 11 + r * 7) % CHARS.length
          const row = (CHARS.slice(start) + CHARS.slice(0, start)).slice(0, Math.min(72, term.cols - 2))
          text += `\x1b[${31 + ((r + k) % 6)}m${row}\x1b[0m\r\n`
        }
        term.write(text)
        return true
      },
      check: async (paneIds: string[]) => {
        const entries = paneIds.map(paneId => ({ paneId, term: find(paneId), canvas: canvasOf(paneId) }))
        const before = new Map<string, { frame: Awaited<ReturnType<typeof readFrame>>; stale: number; text: string }>()
        // Every visible pane is read before any of them rebuilds, so one pane's rebuild cannot hide another's state.
        for (const e of entries) {
          const renderer = e.term ? webglRenderer(e.term) : null
          if (!e.term || !renderer || !e.canvas) continue
          before.set(e.paneId, { frame: await readFrame(e.term, e.canvas), stale: staleCells(renderer), text: textOf(e.term) })
        }
        const results: Array<{ paneId: string; state: string; stale: number; diff: number; ink: number }> = []
        for (const e of entries) {
          if (!e.term) { results.push({ paneId: e.paneId, state: 'missing', stale: 0, diff: 0, ink: 0 }); continue }
          const renderer = webglRenderer(e.term)
          const b = before.get(e.paneId)
          if (!renderer || !e.canvas || !b) { results.push({ paneId: e.paneId, state: 'dom', stale: 0, diff: 0, ink: 0 }); continue }
          renderer._clearModel!(true)
          await frame()
          const ref = await readFrame(e.term, e.canvas)
          if (!b.frame || !ref || b.frame.w !== ref.w || b.frame.h !== ref.h) { results.push({ paneId: e.paneId, state: 'unreadable', stale: b.stale, diff: 0, ink: 0 }); continue }
          if (textOf(e.term) !== b.text) { results.push({ paneId: e.paneId, state: 'changed', stale: b.stale, diff: 0, ink: 0 }); continue }
          const { px: a } = b.frame, { px: c, w, h } = ref
          // Background = the bottom-right pixel (the content never reaches it).
          const bg = (w * h - 1) * 4
          let diff = 0, ink = 0
          for (let i = 0; i < c.length; i += 4) {
            if (Math.abs(c[i] - c[bg]) + Math.abs(c[i + 1] - c[bg + 1]) + Math.abs(c[i + 2] - c[bg + 2]) > 48) ink++
            if (Math.abs(a[i] - c[i]) > 32 || Math.abs(a[i + 1] - c[i + 1]) > 32 || Math.abs(a[i + 2] - c[i + 2]) > 32) diff++
          }
          results.push({ paneId: e.paneId, state: 'webgl', stale: b.stale, diff, ink })
        }
        return results
      },
      loseContext: (paneId: string) => {
        const gl = canvasOf(paneId)?.getContext('webgl2')
        const ext = gl?.getExtension('WEBGL_lose_context')
        if (!ext) return false
        ext.loseContext()
        return true
      },
      webglCount: () => document.querySelectorAll('.xterm-screen > canvas:not(.xterm-link-layer)').length
    }
  })
}

type PaneResult = { paneId: string; state: string; stale: number; diff: number; ink: number }

test('WebGL terminals keep their glyphs across switches, OxeChat trips, LRU reclaim and context loss', async () => {
  test.setTimeout(30 * 60_000)
  const link = join(process.cwd(), 'e2e', 'out')
  if (!existsSync(link)) { try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ } }
  const root = mkdtempSync(join(tmpdir(), 'oxe-atlas-'))
  const env = cleanEnv(root)
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true }); mkdirSync(env.CODEX_HOME, { recursive: true })
  mkdirSync(OUT, { recursive: true })
  // Linux runners have no GPU: Chromium only gives WebGL on SwiftShader with this switch (as bench-terminal-renderer does).
  const app = process.platform === 'linux' && !packagedExecutable()
    ? await electron.launch({ args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', join(process.cwd(), 'e2e', 'electron-main.cjs')], env })
    : await launchForPerf(env)
  let corruptSteps = 0, webglChecks = 0, shots = 0
  const corruptByStep: Record<string, number> = {}
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setSize(1500, 900) })
    for (const ws of WORKSPACES) await createWorkspace(page, join(root, ws.name), ws.panes)
    await page.waitForTimeout(4_000) // the shells print their banners and prompts first
    await installAtlasProbe(page)

    // Fill every pane, the hidden ones included (they render on reveal).
    let k = 0
    for (const ws of WORKSPACES) {
      await selectWorkspace(page, ws.name)
      await page.waitForTimeout(400)
      for (const paneId of await visiblePaneIds(page)) {
        const ok = await page.evaluate(({ paneId, k }) => (window as unknown as { __atlas: { fill: (id: string, k: number) => boolean } }).__atlas.fill(paneId, k), { paneId, k: k++ })
        if (!ok) log(`[ATLAS] fill: pane ${paneId} not found`)
      }
    }

    const check = async (step: string): Promise<void> => {
      const ids = await visiblePaneIds(page)
      const results = await page.evaluate((ids) => (window as unknown as { __atlas: { check: (ids: string[]) => Promise<PaneResult[]> } }).__atlas.check(ids), ids)
      const contexts = await page.evaluate(() => (window as unknown as { __atlas: { webglCount: () => number } }).__atlas.webglCount())
      let corrupt = 0
      for (const r of results) {
        const bad = r.state === 'webgl' && (r.stale > 0 || (r.diff > 40 && r.diff > r.ink * 0.01))
        if (r.state === 'webgl') webglChecks++
        if (bad) corrupt++
        log(`[ATLAS] step=${step} pane=${r.paneId.slice(0, 8)} state=${r.state} stale=${r.stale} diff=${r.diff} ink=${r.ink} corrupt=${bad}`)
      }
      log(`[ATLAS] step=${step} panes=${results.length} webgl-canvases=${contexts} corrupt=${corrupt}`)
      if (corrupt > 0) {
        corruptSteps++
        const kind = step.replace(/^r\d+-/, '').replace(/-atlas-\w+$/, '').replace(/-\d+$/, '')
        corruptByStep[kind] = (corruptByStep[kind] ?? 0) + 1
        if (shots < 4) { shots++; await page.screenshot({ path: join(OUT, `corrupt-${shots}-${step}.png`) }).catch(() => undefined) }
      }
    }

    for (let round = 1; round <= ROUNDS; round++) {
      // Workspace switches inside OxeCode (warm pool, LRU reclaim past the context budget).
      for (const ws of WORKSPACES) {
        await selectWorkspace(page, ws.name)
        await page.waitForTimeout(900)
        await check(`r${round}-switch-${ws.name}`)
      }
      // Back and forth between two workspaces: warm reveals right after another pane's WebGL creation.
      for (const name of ['atlas-alfa', 'atlas-echo', 'atlas-bravo', 'atlas-alfa']) {
        await selectWorkspace(page, name)
        await page.waitForTimeout(600)
        await check(`r${round}-pingpong-${name}`)
      }
      // OxeCode → OxeChat → OxeCode, several times on 2- and 4-pane workspaces (the PO's second video, f056–f060):
      // leaving OxeCode releases the hidden panes' contexts at idle, and the return creates them again.
      for (const [trip, name] of ['atlas-alfa', 'atlas-alfa', 'atlas-delta', 'atlas-bravo', 'atlas-alfa'].entries()) {
        await selectWorkspace(page, name)
        await page.waitForTimeout(600)
        await page.locator('button[data-app-mode="thread"]').click()
        await page.waitForTimeout(trip % 2 === 0 ? 2_600 : 900)
        await page.locator('button[data-app-mode="code"]').click()
        await expect(shownHost(page).getByTestId('terminal-pane').first()).toBeVisible({ timeout: 10_000 })
        await page.waitForTimeout(1_500)
        await check(`r${round}-chat-trip-${trip}-${name}`)
      }
      for (const name of ['atlas-charlie', 'atlas-alfa']) {
        await selectWorkspace(page, name)
        await page.waitForTimeout(900)
        await check(`r${round}-after-trip-${name}`)
      }
      // Forced context loss on one visible pane: xterm waits 3 s for a restore, then the pane falls back to DOM; its
      // WebGL comes back on the next reveal.
      const [victim] = await visiblePaneIds(page)
      const lost = await page.evaluate((id) => (window as unknown as { __atlas: { loseContext: (id: string) => boolean } }).__atlas.loseContext(id), victim)
      log(`[ATLAS] r${round} lose-context pane=${victim.slice(0, 8)} ok=${lost}`)
      await page.waitForTimeout(3_800)
      await check(`r${round}-after-loss`)
      await selectWorkspace(page, 'atlas-delta')
      await page.waitForTimeout(700)
      await selectWorkspace(page, 'atlas-alfa')
      await page.waitForTimeout(900)
      await check(`r${round}-loss-reveal`)
    }
  } finally {
    log(`[ATLAS-SUMMARY] platform=${process.platform} webgl-checks=${webglChecks} corrupt-steps=${corruptSteps} by-step=${JSON.stringify(corruptByStep)}`)
    mkdirSync(dirname(RESULTS), { recursive: true })
    writeFileSync(RESULTS, `${lines.join('\n')}\n`)
    await killApp(app)
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
  expect(webglChecks, 'the probe saw WebGL panes').toBeGreaterThan(0)
  expect(corruptSteps, 'no step leaves a WebGL pane drawing stale glyphs').toBe(0)
})
