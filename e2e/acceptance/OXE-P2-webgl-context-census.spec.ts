/**
 * OXE-569 diagnostic · Who holds WebGL contexts in the renderer? QA-Code saw Chromium's "Too many active WebGL contexts"
 * 32-50 times per run with only 8 terminal canvases live. This census wraps getContext('webgl2') and
 * WEBGL_lose_context.loseContext, runs the QA J2 journey (12 switches, a burst of 8) and 4 OxeChat trips, and logs every
 * context created (with its caller), every loseContext, the live canvases and Chromium's warnings. A self-test then
 * creates 20 contexts, losing each, to see whether loseContext frees a slot in this Electron.
 * Output: `[CENSUS] ...` lines and test-results/webgl-census/results.txt.
 */
import { _electron as electron, test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { launchForPerf, packagedExecutable } from '../helpers/perf-launch'

const OUT = join(process.cwd(), 'test-results', 'webgl-census')
const RESULTS = join(OUT, 'results.txt')
const INHERITED = /^(OXESPACE_|AI_MEMORY_)/i
const WORKSPACES: Array<{ name: string; panes: number }> = [
  { name: 'cen-alfa', panes: 2 }, { name: 'cen-bravo', panes: 4 }, { name: 'cen-charlie', panes: 2 }, { name: 'cen-delta', panes: 4 }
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



test('WebGL context census across workspace switches and a burst', async () => {
  test.setTimeout(15 * 60_000)
  const link = join(process.cwd(), 'e2e', 'out')
  if (!existsSync(link)) { try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ } }
  const root = mkdtempSync(join(tmpdir(), 'oxe-census-'))
  const env = cleanEnv(root)
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true }); mkdirSync(env.CODEX_HOME, { recursive: true })
  mkdirSync(OUT, { recursive: true })
  const app = process.platform === 'linux' && !packagedExecutable()
    ? await electron.launch({ args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', join(process.cwd(), 'e2e', 'electron-main.cjs')], env })
    : await launchForPerf(env)
  let warnings = 0, lostEvents = 0, selfTestWarnings = 0
  let phase = 'boot'
  try {
    const page = await app.firstWindow()
    page.on('console', m => {
      const text = m.text()
      if (/Too many active WebGL contexts/.test(text)) { warnings++; if (phase === 'self-test') selfTestWarnings++; log(`[CENSUS] chromium-warning phase=${phase} n=${warnings}`) }
      if (/webglcontextlost event received/.test(text)) { lostEvents++; log(`[CENSUS] xterm-context-lost phase=${phase}`) }
    })
    await page.evaluate(() => {
      const scope = window as unknown as Record<string, unknown>
      const created: Array<{ at: number; stack: string }> = []
      let lost = 0
      const seen = new WeakSet<object>()
      const orig = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
        const ctx = (orig as (...a: unknown[]) => unknown).call(this, type, ...rest)
        if (ctx && (type === 'webgl2' || type === 'webgl') && !seen.has(ctx as object)) {
          seen.add(ctx as object)
          created.push({ at: Math.round(performance.now()), stack: (new Error().stack ?? '').split('\n').slice(2, 6).map(s => s.trim().replace(/\(.*\/(assets|src)\//, '(')).join(' < ') })
        }
        return ctx
      } as typeof orig
      const origExt = WebGL2RenderingContext.prototype.getExtension
      WebGL2RenderingContext.prototype.getExtension = function (this: WebGL2RenderingContext, name: string) {
        const ext = origExt.call(this, name) as { loseContext?: () => void; __wrapped?: boolean } | null
        if (name === 'WEBGL_lose_context' && ext && ext.loseContext && !ext.__wrapped) {
          const lose = ext.loseContext.bind(ext)
          ext.loseContext = () => { lost++; lose() }
          ext.__wrapped = true
        }
        return ext
      } as typeof origExt
      scope.__census = {
        stats: () => ({ created: created.length, lost, liveCanvases: document.querySelectorAll('.xterm-screen > canvas').length }),
        callers: () => { const by: Record<string, number> = {}; for (const c of created) by[c.stack] = (by[c.stack] ?? 0) + 1; return by },
        selfTest: () => {
          for (let i = 0; i < 20; i++) {
            const gl = document.createElement('canvas').getContext('webgl2')
            gl?.getExtension('WEBGL_lose_context')?.loseContext()
          }
        }
      }
    })
    const stats = async (label: string): Promise<void> => {
      const s = await page.evaluate(() => (window as unknown as { __census: { stats: () => unknown } }).__census.stats())
      log(`[CENSUS] ${label} ${JSON.stringify(s)} chromium-warnings=${warnings} xterm-lost=${lostEvents}`)
    }
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setSize(1500, 900) })
    for (const ws of WORKSPACES) await createWorkspace(page, join(root, ws.name), ws.panes)
    await stats('after-create')
    for (const ws of WORKSPACES) { await selectWorkspace(page, ws.name); await page.waitForTimeout(1_200) }
    await stats('after-J1')
    phase = 'J2'
    const order = ['cen-bravo', 'cen-alfa', 'cen-delta', 'cen-charlie', 'cen-alfa', 'cen-bravo', 'cen-delta', 'cen-alfa', 'cen-charlie', 'cen-bravo', 'cen-delta', 'cen-charlie']
    for (const name of order) { await selectWorkspace(page, name); await page.waitForTimeout(1_200); await stats(`switch-${name}`) }
    phase = 'burst'
    for (const name of ['cen-alfa', 'cen-delta', 'cen-bravo', 'cen-charlie', 'cen-alfa', 'cen-bravo', 'cen-delta', 'cen-alfa']) { await selectWorkspace(page, name); await page.waitForTimeout(150) }
    await page.waitForTimeout(1_200)
    await stats('burst-end')
    phase = 'after-burst'
    for (const ws of WORKSPACES) { await selectWorkspace(page, ws.name); await page.waitForTimeout(900); await stats(`after-burst-${ws.name}`) }
    phase = 'chat-trips'
    for (let i = 0; i < 4; i++) {
      await page.locator('button[data-app-mode="thread"]').click(); await page.waitForTimeout(2_600)
      await page.locator('button[data-app-mode="code"]').click(); await page.waitForTimeout(1_500)
    }
    await stats('after-chat-trips')
    const callers = await page.evaluate(() => (window as unknown as { __census: { callers: () => Record<string, number> } }).__census.callers())
    for (const [stack, n] of Object.entries(callers)) log(`[CENSUS] creator n=${n} ${stack.slice(0, 300)}`)
    phase = 'self-test'
    const before = warnings
    await page.evaluate(() => (window as unknown as { __census: { selfTest: () => void } }).__census.selfTest())
    await page.waitForTimeout(1_000)
    log(`[CENSUS] self-test: 20 contexts created and lost one by one -> chromium-warnings=${warnings - before}`)
    await stats('end')
  } finally {
    log(`[CENSUS-SUMMARY] platform=${process.platform} chromium-warnings=${warnings} (self-test ${selfTestWarnings}) xterm-lost=${lostEvents}`)
    mkdirSync(dirname(RESULTS), { recursive: true })
    writeFileSync(RESULTS, `${lines.join('\n')}\n`)
    await killApp(app)
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
})
