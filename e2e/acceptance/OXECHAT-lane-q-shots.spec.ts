import { test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FIXED_NOW, launchApp, layoutAtWidth, openDemoWorkspace } from '../helpers/launch'
import { installThreadFixtures, registerThreadProject, sendOpeningMessage } from '../helpers/thread-fixtures'
import { modeButton } from '../helpers/modes'

/**
 * Lane Q (OXE-556) side-by-side shots: the states of "OxeChat feio" (oxechatfeio.mp4) rebuilt from e2e fixtures, so
 * the same spec shoots main and the lane's branch. An evaluation, not a gate: every step is soft and lands in
 * test-results/. pt-BR and dark at 1280x800, like the product owner's recording. No provider is ever called.
 * This spec lives on the shots branch only (from oxechat-ux-benchmark) and never goes to main.
 */

const NOW = FIXED_NOW
const SIZE = { w: 1280, h: 800 }

function kit(page: Page, slug: string) {
  const notes: { errors: string[]; [key: string]: unknown } = { errors: [] }
  const shot = async (name: string, locator?: Locator) => {
    const file = test.info().outputPath(`${slug}-${name}.png`)
    try {
      if (locator) await locator.first().screenshot({ path: file, timeout: 5_000, animations: 'disabled' })
      else await page.screenshot({ path: file, animations: 'disabled' })
    } catch (error) { notes.errors.push(`${name}: shot failed: ${String(error instanceof Error ? error.message : error).slice(0, 240)}`) }
  }
  const step = async (name: string, fn: () => Promise<void>) => {
    try { await fn() } catch (error) {
      notes.errors.push(`${name}: ${String(error instanceof Error ? error.message : error).slice(0, 400)}`)
      await page.keyboard.press('Escape').catch(() => undefined)
    }
  }
  const save = () => writeFileSync(test.info().outputPath(`notes-${slug}.json`), JSON.stringify(notes, null, 2))
  return { shot, step, notes, save }
}

async function apply(app: ElectronApplication, state: { status: string; events: unknown[]; turns?: unknown[]; extra?: Record<string, unknown> }): Promise<void> {
  await app.evaluate((_context, payload) => { (globalThis as unknown as Record<string, (s: unknown) => void>).applyThreadState(payload) }, { title: 'oi', provider: 'claude', ...state })
  await new Promise(resolve => setTimeout(resolve, 900))
}

const user = (id: string, text: string) => ({ type: 'message', id, role: 'user', text })
const answer = (id: string, text: string) => ({ type: 'message', id, role: 'assistant', text })
const thought = (id: string, from: number, to: number) => ({ type: 'reasoning', id, text: 'Vou olhar os dois repositórios: estrutura, releases e comunidade.', startedAt: from, completedAt: to })
const bash = (id: string, command: string, description: string, state: 'completed' | 'running' = 'completed', startedAt = NOW - 100_000) => ({ type: 'tool', id, name: 'Bash', state, detail: JSON.stringify({ command, description }, null, 2), startedAt, ...(state === 'completed' ? { completedAt: startedAt + 2_000, exitCode: 0, output: 'ok' } : {}) })
const agentCall = (id: string, description: string) => ({ type: 'tool', id, name: 'Agent', state: 'completed', detail: JSON.stringify({ description, prompt: `${description}: estrutura, stack, releases, comunidade e qualidade.`, subagent_type: 'general-purpose', run_in_background: true }, null, 2), startedAt: NOW - 90_000, completedAt: NOW - 89_000 })
const task = (taskId: string, action: 'Background agent' | 'Background command', prompt: string, state: 'running' | 'completed', startedAt: number, extra: Record<string, unknown> = {}) => ({
  type: 'subagent', id: `claude-task:native:${taskId}`, action, state, receiverThreadIds: [taskId],
  agents: [{ threadId: taskId, status: state, ...(extra.message ? { message: extra.message } : {}) }], prompt, startedAt, signalAt: NOW - 1_000,
  ...(state === 'completed' ? { completedAt: startedAt + Number(extra.ran ?? 7_000) } : {})
})

const TABLE = [
  'Os dois levantamentos de código (T3 Code e OXESpace) ainda estão rodando em segundo plano. Assim que terminarem, eu junto tudo numa avaliação só.',
  '',
  'O que já dá para adiantar sobre comunidade e atividade:',
  '',
  '| | T3 Code | OXESpace |',
  '|---|---|---|',
  '| Estrelas | ~83,6 mil | 0 |',
  '| Forks | ~14,7 mil | 0 |',
  '| Contribuidores | mais de 200 | 3 |',
  '| PRs mesclados de 22 a 28/11 | ~1.964 | 257 |',
  '| Último release estável | v0.1.13, em 26/11 | v1.6.2, em 26/11 |',
  '| Downloads do último release | ~1,22 milhão | — |',
  '| Builds noturnos | vários por dia | — |',
  '| Plataformas publicadas | macOS (arm64 e x64), Windows (x64 e arm64), Linux (AppImage e .deb, x64 e arm64), CLI `t3` e app Android beta | Windows x64, Linux (AppImage e .deb) e APK Android; nenhum build para macOS |',
  '',
  '| Métrica | Ontem | Hoje | Variação |',
  '|---|---:|---:|---:|',
  '| PRs abertos | 12 | 9 | -25% |',
  '| Issues | 140 | 151 | 7,9% |'
].join('\n')

const PROMPT = 'faça uma avaliação completa em relação ao t3 code e ao oxespace'

/** The running turn of f010: thoughts and commands, two Agent calls with their background agents, prose, a live command. */
function runningTurn() {
  return [
    user('u1', PROMPT),
    thought('r1', NOW - 110_000, NOW - 101_000),
    bash('b1', 'git -C ../t3code log --oneline | head', 'Read the T3 Code history'),
    bash('b2', 'git log --oneline | head', 'Read the OXESpace history', 'completed', NOW - 98_000),
    thought('r2', NOW - 96_000, NOW - 89_000),
    agentCall('call-a', 'Analyze T3 Code repo'),
    task('a42b54b6b3f5c5c90', 'Background agent', 'Analyze T3 Code repo', 'running', NOW - 88_000),
    agentCall('call-b', 'Analyze OXESpace repo'),
    task('a3bfb7a0958fbd021', 'Background agent', 'Analyze OXESpace repo', 'running', NOW - 87_000),
    task('b340hkkku', 'Background command', 'Gather community metrics for T3 Code', 'completed', NOW - 70_000, { ran: 36_700, message: 'stars 83.6k · forks 14.7k · contributors 200+' }),
    task('bwphtr3dz', 'Background command', 'Count merged PRs since 22/11', 'completed', NOW - 60_000, { ran: 7_000, message: '1964 / 257' }),
    thought('r3', NOW - 50_000, NOW - 48_000),
    answer('a1', 'Enquanto os dois levantamentos rodam, vou buscar os números de comunidade e atividade dos dois repositórios.'),
    thought('r4', NOW - 40_000, NOW - 33_000),
    bash('b3', 'gh api repos/pingdotgg/t3code', 'Read the T3 Code numbers', 'completed', NOW - 30_000),
    bash('b4', 'gh api repos/propagno/oxespace', 'Read the OXESpace numbers', 'completed', NOW - 26_000),
    thought('r5', NOW - 22_000, NOW - 20_000),
    answer('a2', 'Já tenho os números do GitHub; falta a atividade de releases.'),
    bash('b5', 'gh release list -R pingdotgg/t3code', 'Gather community and activity metrics for both repos', 'running', NOW - 5_000)
  ]
}

/** The finished turn of f024/f046: the table answer, with the two background agents still running. */
function waitingTurn() {
  const events = runningTurn().filter(event => (event as { id?: string }).id !== 'b5')
  return [...events, answer('a3', TABLE), { type: 'completed', status: 'completed' }]
}

const RUNNING_TURNS = [{ id: 'u1', sequence: 1, status: 'running', startedAt: NOW - 112_000, configuration: { model: 'claude-opus-5-5' } }]
const DONE_TURNS = [{ id: 'u1', sequence: 1, status: 'completed', startedAt: NOW - 112_000, completedAt: NOW - 3_000, configuration: { model: 'claude-opus-5-5' } }]
const CONNECTED = { connection: { state: 'connected', attempt: 0, changedAt: NOW - 112_000, lastNativeSignalAt: NOW } }

async function openThread(app: ElectronApplication, page: Page, root: string): Promise<void> {
  await installThreadFixtures(app, root)
  await openDemoWorkspace(page, root)
  await registerThreadProject(app, page, root)
  await modeButton(page, 'thread').click()
  await page.getByRole('button', { name: /^Nova conversa em|^New conversation in/ }).first().click()
  await page.locator('[data-ui="new-conversation-title"]').waitFor()
  await sendOpeningMessage(app, page)
  await page.locator('.thread-timeline').waitFor()
}

async function viewMode(page: Page): Promise<string> {
  return page.evaluate(() => {
    const live = document.querySelector<HTMLElement>('[data-ui="live-activity"]')
    if (live?.dataset.mode) return live.dataset.mode
    return document.querySelector('.thread-activity-group, .thread-activity-single') ? 'verbose-like' : 'normal-like'
  })
}

test('Lane Q shots: background rows, waiting line, folds, table, composer and the background panel (pt-BR, dark)', async () => {
  test.setTimeout(420_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'dark', locale: 'pt-BR' })
  const { shot, step, notes, save } = kit(page, 'q')
  try {
    writeFileSync(join(workspaceRoot, 'README.md'), '# demo\n')
    await layoutAtWidth(app, page, SIZE.w, SIZE.h)
    await openThread(app, page, workspaceRoot)
    const timeline = page.locator('.thread-timeline')
    const bottom = async () => { await timeline.evaluate(el => { el.scrollTop = el.scrollHeight }); await page.waitForTimeout(500) }

    // Composer at rest and focused, before any turn.
    await step('composer', async () => {
      await apply(app, { status: 'idle', events: [user('u0', 'oi'), answer('h1', 'Oi! Por onde você quer começar?'), { type: 'completed', status: 'completed' }], turns: [{ id: 'u0', sequence: 1, status: 'completed', startedAt: NOW - 20_000, completedAt: NOW - 5_000, configuration: {} }] })
      await page.mouse.move(5, 5)
      await shot('01-composer-rest', page.locator('[data-ui="composer"]'))
      await page.locator('textarea[data-thread-composer="true"]').click()
      await page.keyboard.type('faça uma avaliação completa em relação ao t3 code e ao oxespace')
      await page.waitForTimeout(300)
      await shot('02-composer-focus-typed', page.locator('[data-ui="composer"]'))
      await page.locator('textarea[data-thread-composer="true"]').fill('')
    })

    for (const pass of ['a', 'b'] as const) {
      // Pass a: the view the app opens in. Pass b: the next view (Ctrl+O), the one the PO recorded in (every tool call).
      if (pass === 'b') await step('next-view', async () => { await timeline.focus(); await page.keyboard.press('Control+o'); await page.waitForTimeout(500) })
      await step(`running-${pass}`, async () => {
        await apply(app, { status: 'running', events: runningTurn(), turns: RUNNING_TURNS, extra: CONNECTED })
        await page.mouse.move(5, 5)
        await bottom()
        notes[`mode-${pass}`] = await viewMode(page)
        await shot(`10${pass}-running-window`)
        await shot(`11${pass}-running-turn`, page.locator('[data-ui="turn"]').last())
        await shot(`12${pass}-running-live-line`, page.locator('[data-ui="live-activity"]'))
        await shot(`13${pass}-running-composer`, page.locator('[data-ui="composer"]'))
        await shot(`14${pass}-background-row`, page.locator('[data-ui="subagent-activity"]').first())
      })
      await step(`row-open-${pass}`, async () => {
        const row = page.locator('[data-ui="subagent-activity"]').first()
        await row.locator('summary, header').first().click({ timeout: 3_000 })
        await page.waitForTimeout(300)
        await shot(`15${pass}-background-row-open`, row)
      })
      await step(`waiting-${pass}`, async () => {
        await apply(app, { status: 'idle', events: waitingTurn(), turns: DONE_TURNS, extra: CONNECTED })
        await page.mouse.move(5, 5)
        await bottom()
        await shot(`20${pass}-waiting-window`)
        await shot(`21${pass}-waiting-live-line`, page.locator('[data-ui="live-activity"]'))
        await shot(`22${pass}-turn-footer`, page.locator('.thread-turn-timing').last())
        await shot(`23${pass}-table`, page.locator('.thread-table-scroll').first())
        await shot(`24${pass}-table-declared`, page.locator('.thread-table-scroll').nth(1))
        await timeline.evaluate(el => { el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 700) })
        await page.waitForTimeout(400)
        await shot(`25${pass}-waiting-turn-top`)
      })
    }

    await step('panel', async () => {
      await apply(app, { status: 'idle', events: waitingTurn(), turns: DONE_TURNS, extra: CONNECTED })
      // The header's "Mais painéis" menu lists the background panel as a check item (WorkbenchPanelMenu).
      await page.getByRole('button', { name: /^Mais painéis/ }).first().click({ timeout: 3_000 })
      await page.getByRole('menuitemcheckbox', { name: /Atividade em segundo plano/ }).first().click({ timeout: 3_000 })
      await page.waitForTimeout(800)
      await page.mouse.move(5, 5)
      await shot('30-panel-window')
      await shot('31-panel', page.locator('section[aria-label]').filter({ has: page.locator('[data-ui="subagent-activity"]') }).first())
    })

    // QA-Chat residuals (OXE-556/558/559): a failed task and one still running after a finished turn, the provider's
    // <task-notification>, a plan and a pending request on the side panel's tabs, and a wide table of tokens.
    await step('residuals', async () => {
      const failed = { ...task('bfail01', 'Background agent', 'Analyze OXESpace repo', 'completed', NOW - 88_000), state: 'failed', agents: [{ threadId: 'bfail01', status: 'failed', message: 'EADDRINUSE: port 5173' }] }
      const notice = user('n1', ['<task-notification>', '<task-id>a42b54b6b3f5c5c90</task-id>', '<status>completed</status>', '<summary>Agent "Analyze T3 Code repo" completed</summary>', '</task-notification>'].join('\n'))
      const tokens = ['| Quando | Região | Locale | Δ |', '|---|---|---|---:|', '| 2026-10-01T12:00:00Z | sa-east-1 | en-US | −451 |', '| 2026-10-02T08:30:00Z | us-east-2 | pt-BR | 1.842 |'].join('\n')
      const plan = { type: 'plan', id: 'plan-q', steps: [{ label: 'Levantar T3 Code', status: 'completed' }, { label: 'Levantar OXESpace', status: 'completed' }, { label: 'Tabela', status: 'completed' }, { label: 'Avaliação', status: 'inProgress' }] }
      await apply(app, { status: 'idle', events: [...runningTurn().filter(event => (event as { id?: string }).id !== 'b5' && (event as { id?: string }).id !== 'claude-task:native:a3bfb7a0958fbd021'), failed, plan, answer('a3', tokens), { type: 'completed', status: 'completed' }, notice, answer('a4', 'O levantamento do T3 Code terminou.')], turns: DONE_TURNS, extra: CONNECTED })
      await page.mouse.move(5, 5)
      await bottom()
      await shot('40-residuals-window')
      await shot('41-side-panel-tabs', page.locator('.thread-review-heading').first())
      await shot('42-token-table', page.locator('.thread-table-scroll').last())
      await shot('43-task-notice', page.locator('[role="note"]').last())
      await timeline.evaluate(el => { el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 600) })
      await page.waitForTimeout(400)
      await shot('44-residuals-turn')
    })
  } finally {
    save()
    await app.close()
  }
})
