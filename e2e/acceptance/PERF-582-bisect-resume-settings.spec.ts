/**
 * OXE-582 / OXE-583 bisect probe (not an acceptance gate): the two tag blockers measured on one product per run, many
 * launches, so main's merges can be bisected in parallel (manual-ops acceptance overlays this file on each candidate).
 *  - "/resume: open resumed thread": e2e/perf-resume.spec.ts's flow (Claude Code transcripts fixture, /resume <uuid>,
 *    OxeChat, click the imported conversation → its last answer visible), once per launch, the fixture written once.
 *  - "Settings, first open": e2e/perf-benchmark.spec.ts's "modal surfaces" flow (launch, workspace, Open settings →
 *    .settings-center present), once per launch.
 * Lines: [BISECT] <metric> values=[…] median=<ms>.
 */
import { test } from '@playwright/test'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { launchForPerf } from '../helpers/perf-launch'
import { createWorkspace, killApp, launchApp, timeDomToggle } from '../helpers/perf-harness'

const LAUNCHES = Number(process.env.BISECT_LAUNCHES ?? 9)
const MODEL = 'claude-sonnet-4-5'
const TITLE = 'Big perf transcript'
const MARKER = 'Final answer of the big perf transcript'

const median = (xs: number[]): number => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : NaN }
function report(metric: string, values: number[]): void {
  console.log(`[BISECT] ${metric} values=${JSON.stringify(values.map(v => Math.round(v * 10) / 10))} median=${median(values).toFixed(1)}`)
}

function writeTranscript(file: string, sessionId: string, cwd: string, megabytes: number, title?: string): void {
  writeFileSync(file, '')
  const filler = 'x'.repeat(8_000)
  let parent: string | null = null
  let written = 0, turn = 0, batch: string[] = [], batchBytes = 0
  const push = (value: Record<string, unknown>): void => {
    const line = JSON.stringify(value) + '\n'
    batch.push(line); batchBytes += line.length; written += line.length
    if (batchBytes > 4 * 1024 * 1024) { appendFileSync(file, batch.join('')); batch = []; batchBytes = 0 }
  }
  if (title) push({ type: 'custom-title', customTitle: title, sessionId })
  while (written < megabytes * 1024 * 1024) {
    const user = randomUUID(), assistant = randomUUID()
    push({ type: 'user', sessionId, cwd, uuid: user, parentUuid: parent, timestamp: new Date(Date.now() - 1e6 + turn).toISOString(),
      message: { role: 'user', content: turn === 0 ? `Review the change, turn ${turn}` : [{ type: 'tool_result', tool_use_id: `t${turn}`, content: `${turn} ${filler}` }] } })
    push({ type: 'assistant', sessionId, cwd, uuid: assistant, parentUuid: user, timestamp: new Date(Date.now() - 1e6 + turn).toISOString(),
      message: { role: 'assistant', model: MODEL, content: [{ type: 'text', text: `Answer ${turn}. ${'detail '.repeat(40)}` }],
        usage: { input_tokens: 1200 + turn % 50, cache_creation_input_tokens: 300, cache_read_input_tokens: 90_000, output_tokens: 400 } } })
    parent = assistant; turn++
  }
  push({ type: 'user', sessionId, cwd, uuid: 'u-final', parentUuid: parent, timestamp: new Date().toISOString(), message: { role: 'user', content: 'One last question' } })
  push({ type: 'assistant', sessionId, cwd, uuid: 'a-final', parentUuid: 'u-final', timestamp: new Date().toISOString(),
    message: { role: 'assistant', model: MODEL, content: [{ type: 'text', text: MARKER }], usage: { input_tokens: 1500, cache_creation_input_tokens: 500, cache_read_input_tokens: 100_000, output_tokens: 600 } } })
  if (batch.length) appendFileSync(file, batch.join(''))
}

test('OXE-582 bisect: /resume, open the resumed conversation', async () => {
  test.setTimeout(1_500_000)
  // BISECT_FIXTURE: one fixture for every ref of a multi-ref job (written once, reused, never removed here).
  const shared = process.env.BISECT_FIXTURE
  const root = shared ?? mkdtempSync(join(tmpdir(), 'oxe-bisect-'))
  const repo = join(root, 'repo'), home = join(root, 'home'), claudeHome = join(home, '.claude')
  mkdirSync(repo, { recursive: true }); mkdirSync(claudeHome, { recursive: true })
  const real = realpathSync.native(repo)
  const projectDir = join(claudeHome, 'projects', real.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(projectDir, { recursive: true })
  const marker = join(root, 'big-id.txt')
  const bigId = shared && existsSync(marker) ? readFileSync(marker, 'utf8').trim() : randomUUID()
  if (!shared || !existsSync(marker)) {
    writeTranscript(join(projectDir, `${bigId}.jsonl`), bigId, real, 200, TITLE)
    for (let i = 0; i < 12; i++) { const id = randomUUID(); writeTranscript(join(projectDir, `${id}.jsonl`), id, real, 10) }
    if (shared) writeFileSync(marker, bigId)
  }
  const values: number[] = []
  try {
    for (let launch = 0; launch < LAUNCHES; launch++) {
      const dataDir = mkdtempSync(join(root, 'data-'))
      const env = Object.fromEntries(Object.entries({ ...process.env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: join(dataDir, 'oxespace.sqlite3'),
        CLAUDE_CONFIG_DIR: claudeHome, HOME: home, USERPROFILE: home, CODEX_HOME: join(home, '.codex') }).filter(([k, v]) => v !== undefined && (!k.startsWith('OXESPACE_') || ['OXESPACE_DISABLE_SINGLE_INSTANCE', 'OXESPACE_E2E_MOCK_NATIVE', 'OXESPACE_DB_PATH', 'OXESPACE_LOCALE'].includes(k)))) as Record<string, string>
      const app = await launchForPerf(env)
      try {
        const page = await app.firstWindow()
        await page.getByTestId('btn-new-workspace').click()
        await page.getByTestId('wizard-dir-input').fill(repo)
        await page.getByTestId('wizard-layout-card-1').click()
        await page.getByTestId('wizard-launch-btn').click()
        await page.waitForSelector('[data-testid="workspace-grid"], [data-testid="workspace-split-grid"]', { state: 'visible' })
        const summary = await page.evaluate(async rootPath => window.oxe.thread!.addProject!(rootPath), repo)
        const context = { projectId: summary.projectId, rootPath: summary.contexts[0]?.rootPath ?? repo }
        const workspaceId = await page.evaluate(async () => (await window.oxe.workspace.list())[0].id)
        await page.evaluate(async value => window.oxe.session!.list(value), { workspaceId, workspaceRootPath: context.rootPath, provider: 'claude' as const })
        await page.evaluate(async ({ projectId, rootPath, id }) => {
          const created = await window.oxe.thread!.create({ provider: 'claude', projectId, rootPath }) as unknown as { thread?: { id: string }; id?: string }
          await window.oxe.thread!.command!((created.thread?.id ?? created.id)!, `/resume ${id}`)
        }, { projectId: context.projectId, rootPath: context.rootPath, id: bigId })
        await page.locator('button[data-app-mode="thread"]').click()
        const entry = page.getByText(TITLE).first()
        await entry.waitFor({ state: 'visible', timeout: 30_000 })
        const started = Date.now()
        await entry.click()
        await page.locator('.thread-virtual-space').getByText(MARKER).first().waitFor({ state: 'visible', timeout: 60_000 })
        values.push(Date.now() - started)
      } catch (error) {
        console.log(`[BISECT] resume launch ${launch + 1} failed ${String(error).split('\n')[0]}`)
      } finally {
        const pid = app.process().pid
        await killApp(app, pid)
      }
    }
  } finally {
    report('/resume: open resumed thread', values)
    if (!shared) { try { rmSync(root, { recursive: true, force: true }) } catch { /* the runner cleans its temp */ } }
  }
})

test('OXE-583 bisect: Settings, first open', async () => {
  test.setTimeout(900_000)
  const values: number[] = []
  for (let launch = 0; launch < LAUNCHES; launch++) {
    const { app, page, pid } = await launchApp()
    try {
      await createWorkspace(page)
      values.push(await timeDomToggle(page, () => page.getByRole('button', { name: 'Open settings' }).click(), '.settings-center', true))
    } catch (error) {
      console.log(`[BISECT] settings launch ${launch + 1} failed ${String(error).split('\n')[0]}`)
    } finally {
      await killApp(app, pid)
    }
  }
  report('Settings, first open', values)
})
