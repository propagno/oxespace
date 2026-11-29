import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { layoutAtWidth, openDemoWorkspace } from '../helpers/launch'
import { withoutLiveApp } from '../helpers/live-app-env'
import { installThreadFixtures, registerThreadProject, sendOpeningMessage } from '../helpers/thread-fixtures'
import { modeButton } from '../helpers/modes'
import { quitReal, realProfile } from './real-app'

/**
 * QA-Chat (OXESpace 1.6.3 visual QA): OxeChat used like a heavy user, journey by journey, with a video of every journey
 * and a screenshot at every step. An evaluation, not a gate: every step is soft, so a missing selector costs one shot and
 * a line in the notes, never the run. Everything lands in test-results/ (uploaded by the manual-ops acceptance job).
 * No provider is ever called: the conversations are the e2e fixtures (OXESPACE_E2E_MOCK_NATIVE) and, on Linux, a
 * stand-in `claude` on PATH that streams, asks for approval and starts background agents and commands.
 * The app runs in pt-BR (the owner's language) unless a journey says otherwise.
 * This spec lives on the qa-visual-chat branch only and never goes to main.
 */

const WIDE = { w: 1440, h: 900 }
const NARROW = { w: 900, h: 700 }
type Size = typeof WIDE
const slugOf = (size: Size) => size.w === WIDE.w ? 'wide' : 'narrow'

type Notes = { errors: string[]; [key: string]: unknown }

function kit(page: Page, slug: string) {
  let counter = 0
  const notes: Notes = { errors: [] }
  const shot = async (name: string, locator?: Locator) => {
    const file = test.info().outputPath(`${slug}-${String(++counter).padStart(3, '0')}-${name}.png`)
    try {
      if (locator) await locator.first().screenshot({ path: file, timeout: 5_000 })
      else await page.screenshot({ path: file })
    } catch (error) { notes.errors.push(`${name}: shot failed: ${String(error instanceof Error ? error.message : error).slice(0, 240)}`) }
  }
  const step = async (name: string, fn: () => Promise<void>) => {
    try { await fn() } catch (error) {
      notes.errors.push(`${name}: ${String(error instanceof Error ? error.message : error).slice(0, 400)}`)
      await shot(`ERR-${name}`)
      await page.keyboard.press('Escape').catch(() => undefined)
    }
  }
  const save = () => writeFileSync(test.info().outputPath(`notes-${slug}.json`), JSON.stringify(notes, null, 2))
  return { shot, step, notes, save }
}

interface Launched { app: ElectronApplication; page: Page; root: string; workspaceRoot: string; consoleErrors: string[]; stopRecording: () => Promise<number> }

/**
 * The journey's video: a CDP screencast of the window, one JPEG per painted frame (frames/NNNNN-<ms>.jpg), started only
 * once the page has loaded and never allowed to block the journey. Playwright's recordVideo stalled the first load of
 * the Electron window (run 46290123543), so the frames are assembled into a video off CI with ffmpeg.
 */
async function startRecording(page: Page, dir: string): Promise<() => Promise<number>> {
  mkdirSync(dir, { recursive: true })
  let count = 0
  try {
    const cdp = await page.context().newCDPSession(page)
    cdp.on('Page.screencastFrame', frame => {
      if (count < 6_000) writeFileSync(join(dir, `${String(++count).padStart(5, '0')}-${Date.now()}.jpg`), Buffer.from(frame.data, 'base64'))
      void cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => undefined)
    })
    await Promise.race([cdp.send('Page.startScreencast', { format: 'jpeg', quality: 65, maxWidth: 1440, maxHeight: 900, everyNthFrame: 2 }), new Promise(resolve => setTimeout(resolve, 3_000))])
    return async () => { await Promise.race([cdp.send('Page.stopScreencast').catch(() => undefined), new Promise(resolve => setTimeout(resolve, 2_000))]); await cdp.detach().catch(() => undefined); return count }
  } catch { return async () => count }
}

/** launchApp (e2e/helpers/launch.ts) with a video of the whole journey and a real clock, in pt-BR by default. */
async function launchQa(slug: string, options: { appearance: 'light' | 'dark'; locale?: string } = { appearance: 'dark' }): Promise<Launched> {
  const root = mkdtempSync(join(tmpdir(), 'oxe-qa-chat-'))
  const workspaceRoot = join(root, 'demo-repo')
  mkdirSync(workspaceRoot, { recursive: true })
  const app = await electron.launch({
    args: [join(process.cwd(), 'e2e', 'electron-main.cjs')],
    env: {
      ...withoutLiveApp(process.env),
      TZ: 'UTC',
      OXESPACE_DISABLE_SINGLE_INSTANCE: '1',
      OXESPACE_E2E_MOCK_NATIVE: '1',
      OXESPACE_DB_PATH: join(root, 'oxespace.sqlite3'),
      OXESPACE_LOCALE: options.locale ?? 'pt-BR'
    } as Record<string, string>
  })
  await app.evaluate(({ ipcMain }) => {
    const upToDate = { installed: true, version: '0.0.0', latestVersion: '0.0.0', updateAvailable: false, binDir: null, error: null, checking: false, updating: false, lastCheckedAt: 1_791_979_200_000 }
    for (const channel of ['rtk:get-status', 'rtk:check-for-update']) { ipcMain.removeHandler(channel); ipcMain.handle(channel, () => upToDate) }
  })
  const page = await app.firstWindow()
  const consoleErrors: string[] = []
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300)) })
  page.on('pageerror', e => consoleErrors.push(`pageerror: ${e.message.slice(0, 300)}\n${(e.stack ?? '').split('\n').slice(1, 4).join('\n')}`))
  await page.waitForLoadState('load', { timeout: 20_000 }).catch(error => consoleErrors.push(`first load: ${String(error).slice(0, 200)} url=${page.url()} windows=${app.windows().length}`))
  await page.evaluate(mode => localStorage.setItem('oxe-settings', JSON.stringify({ state: { appearance: mode, notificationsEnabled: true, visitedWorkspacesCap: 5 }, version: 3 })), options.appearance)
  await page.reload()
  await page.waitForLoadState('load')
  const stopRecording = await startRecording(page, test.info().outputPath(`frames-${slug}`))
  return { app, page, root, workspaceRoot, consoleErrors, stopRecording }
}

async function closeQa(launched: Launched, notes: Notes): Promise<void> {
  notes.consoleErrors = launched.consoleErrors.slice(0, 40)
  notes.videoFrames = await launched.stopRecording()
  writeFileSync(test.info().outputPath('notes-final.json'), JSON.stringify(notes, null, 2))
  await Promise.race([launched.app.close().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 20_000))])
}

async function apply(app: ElectronApplication, state: { status: string; title?: string; provider?: string; events: unknown[]; extra?: Record<string, unknown>; turns?: unknown[] }, settle = 700): Promise<void> {
  await app.evaluate((_context, payload) => { (globalThis as unknown as Record<string, (s: unknown) => void>).applyThreadState(payload) }, { title: 'Endurecer o cookie de sessão', provider: 'claude', ...state })
  await new Promise(resolve => setTimeout(resolve, settle))
}

async function openFixtureThread(app: ElectronApplication, page: Page, root: string): Promise<void> {
  writeFileSync(join(root, 'README.md'), '# demo\n')
  await installThreadFixtures(app, root)
  await openDemoWorkspace(page, root)
  await registerThreadProject(app, page, root)
  await modeButton(page, 'thread').click()
  await page.getByRole('button', { name: /^(New conversation in|Nova conversa em) repo$/ }).click()
  await page.locator('[data-ui="new-conversation-title"]').waitFor()
}

const user = (id: string, text: string) => ({ type: 'message', id, role: 'user', text })
const answer = (id: string, text: string) => ({ type: 'message', id, role: 'assistant', text })
const done = { type: 'completed', status: 'completed' }

/** WCAG contrast of the given elements against what is behind them. */
async function contrast(page: Page, items: Record<string, string>): Promise<unknown> {
  return page.evaluate(selectors => {
    const parse = (value: string): number[] => (value.match(/[\d.]+/g) ?? ['0', '0', '0', '1']).map(Number)
    const lum = ([r, g, b]: number[]) => { const c = [r, g, b].map(v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] }
    const bgOf = (el: Element | null): string => {
      for (let node = el; node; node = node.parentElement) { const bg = getComputedStyle(node).backgroundColor; const [, , , a = 1] = parse(bg); if (bg && a > 0.5 && bg !== 'transparent') return bg }
      return getComputedStyle(document.body).backgroundColor
    }
    const ratio = (fg: string, bg: string) => { const a = lum(parse(fg)), b = lum(parse(bg)); return Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100 }
    const out: Record<string, unknown> = {}
    for (const [key, selector] of Object.entries(selectors)) {
      const all = [...document.querySelectorAll(selector)].slice(0, 3)
      if (!all.length) { out[key] = null; continue }
      out[key] = all.map(el => { const cs = getComputedStyle(el); const fg = cs.color, bg = bgOf(el); return { text: (el.textContent ?? '').trim().slice(0, 40), fg, bg, ratio: ratio(fg, bg), size: cs.fontSize, weight: cs.fontWeight } })
    }
    return out
  }, items)
}

/** Every visible element whose box overflows its parent or overlaps a sibling, inside a root: misalignment evidence. */
async function layoutProblems(page: Page, rootSelector: string): Promise<unknown> {
  return page.evaluate(selector => {
    const root = document.querySelector(selector)
    if (!root) return 'no-root'
    const problems: string[] = []
    for (const el of root.querySelectorAll<HTMLElement>('*')) {
      if (!el.offsetParent || el.closest('svg')) continue
      const parent = el.parentElement
      if (!parent) continue
      const r = el.getBoundingClientRect(), p = parent.getBoundingClientRect()
      const cs = getComputedStyle(parent)
      if (cs.overflowX !== 'visible' || cs.overflow !== 'visible') continue
      if (r.width > 0 && (r.right > p.right + 2 || r.left < p.left - 2)) problems.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)} overflows ${parent.tagName.toLowerCase()}.${String(parent.className).slice(0, 40)} by ${Math.round(Math.max(r.right - p.right, p.left - r.left))}px "${(el.textContent ?? '').trim().slice(0, 30)}"`)
      if (el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).overflowX === 'hidden' && getComputedStyle(el).textOverflow !== 'ellipsis') problems.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)} clips ${el.scrollWidth - el.clientWidth}px "${(el.textContent ?? '').trim().slice(0, 30)}"`)
    }
    return problems.slice(0, 40)
  }, rootSelector)
}

// ---------------------------------------------------------------------------------------------------------------------
// J1 · A new conversation: provider/model pick, the first message, streaming, stop.
// ---------------------------------------------------------------------------------------------------------------------

for (const appearance of ['dark', 'light'] as const) {
  test(`QA1 new conversation, streaming and stop (${appearance})`, async () => {
    test.setTimeout(240_000)
    const launched = await launchQa(`j1-${appearance}`, { appearance })
    const { app, page, workspaceRoot } = launched
    const { shot, step, notes, save } = kit(page, `j1-${appearance}`)
    try {
      await layoutAtWidth(app, page, WIDE.w, WIDE.h)
      await openFixtureThread(app, page, workspaceRoot)
      await shot('01-new-conversation')
      await step('provider-picker', async () => {
        const pickers = page.locator('[data-testid="new-conversation"] [data-ui="context-picker"], [data-ui="context-picker"]')
        notes.pickers = await pickers.evaluateAll(list => list.map(el => `${el.getAttribute('data-picker-kind')} "${(el.textContent ?? '').trim().slice(0, 40)}" [${el.getAttribute('aria-label') ?? ''}]`))
        const count = await pickers.count()
        for (let index = 0; index < Math.min(count, 4); index++) {
          await pickers.nth(index).click({ timeout: 3_000 })
          await page.waitForTimeout(350)
          await shot(`02-picker-${index}`)
          await page.keyboard.press('Escape')
          await page.waitForTimeout(150)
        }
      })
      await step('composer-focus', async () => {
        const composer = page.locator('[data-ui="composer"] textarea').first()
        await composer.focus()
        await page.waitForTimeout(200)
        await shot('03-new-composer-focused', page.locator('[data-ui="composer"]'))
        await composer.fill('Endureça o cookie de sessão e explique cada mudança.\nUse **HttpOnly** e SameSite=Lax.')
        await shot('04-new-composer-typed', page.locator('[data-ui="composer"]'))
        notes.newComposer = await page.locator('[data-ui="composer"]').first().evaluate(el => { const cs = getComputedStyle(el); return { radius: cs.borderRadius, border: cs.border, shadow: cs.boxShadow, outline: cs.outline, bg: cs.backgroundColor, h: Math.round(el.getBoundingClientRect().height) } })
        await composer.fill('')
      })
      await step('narrow-new', async () => {
        await layoutAtWidth(app, page, NARROW.w, NARROW.h)
        await page.waitForTimeout(300)
        await shot('05-new-narrow')
        await layoutAtWidth(app, page, WIDE.w, WIDE.h)
      })
      await sendOpeningMessage(app, page)
      await page.locator('.thread-timeline').waitFor()
      await shot('06-after-first-send')
      const T = Date.now()
      const prompt = user('live-u', 'Endureça o cookie de sessão e explique cada mudança.')
      const turns = [{ id: 'live', sequence: 1, status: 'running', startedAt: T - 2_000, configuration: {} }]
      const extra = { connection: { state: 'connected', attempt: 0, changedAt: T, lastNativeSignalAt: T } }
      await step('preparing-connecting', async () => {
        await apply(app, { status: 'running', events: [prompt, { type: 'activity', id: 'act0', phase: 'preparing', at: T }], turns, extra: { connection: { state: 'starting', attempt: 0, changedAt: T } } }, 300)
        await shot('07-preparing')
        await apply(app, { status: 'running', events: [prompt, { type: 'activity', id: 'act0', phase: 'connecting', at: T }], turns, extra: { connection: { state: 'starting', attempt: 0, changedAt: T } } }, 300)
        await shot('08-connecting')
      })
      const thought = 'O cookie é definido no callback de autenticação. Primeiro verifico o parâmetro state, depois rotaciono o id e por fim ajusto as flags. Ler os helpers diz se rotate() já existe.'
      await step('reasoning', async () => {
        for (let frame = 1; frame <= 3; frame++) {
          await apply(app, { status: 'running', events: [prompt, { type: 'activity', id: 'act', phase: 'reasoning', at: T }, { type: 'reasoning', id: 'r', text: thought.slice(0, Math.round(thought.length * frame / 3)), startedAt: T }], turns, extra }, 350)
          await shot(`09-reasoning-${frame}`)
        }
      })
      const body = '## O que mudou\n\nO cookie agora é **HttpOnly** e **SameSite=Lax**, e o login rotaciona o id.\n\n1. Verifique o `state` antes de qualquer coisa.\n2. Rotacione o id da sessão no login.\n3. Ajuste `HttpOnly`, `Secure` e `SameSite=Lax`.\n\n```ts\nexport function issueSession(res: Response, id: string): void {\n  res.cookie("sid", rotate(id), { httpOnly: true, sameSite: "lax", secure: true })\n}\n```\n\nIsso fecha a brecha sem mudar o nome do cookie, então as sessões abertas continuam valendo depois do deploy. ' + 'Mais um parágrafo de explicação para a resposta ficar longa enquanto chega. '.repeat(8)
      const base = [prompt, { type: 'reasoning', id: 'r', text: thought, startedAt: T, completedAt: T + 4_000 }, { type: 'activity', id: 'act2', phase: 'responding', at: Date.now() }]
      await step('streaming', async () => {
        for (let frame = 1; frame <= 8; frame++) {
          await apply(app, { status: 'running', events: [...base, answer('a', body.slice(0, Math.round(body.length * frame / 10)))], turns, extra }, 300)
          await shot(`10-stream-${frame}`)
        }
        await shot('11-stop-button', page.locator('[data-ui="composer"]'))
        notes.stopButton = await page.locator('[data-ui="composer"] button').evaluateAll(list => list.map(b => `${(b.textContent ?? '').trim()} [${b.getAttribute('aria-label') ?? ''}|${b.getAttribute('title') ?? ''}]`))
      })
      await step('stop', async () => {
        await app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('thread:interrupt'); ipcMain.handle('thread:interrupt', () => { (globalThis as Record<string, unknown>).qaInterrupted = true }) })
        const stop = page.locator('[data-ui="composer"]').getByRole('button', { name: /^(Stop turn|Parar o turno|Parar)/ }).first()
        await stop.hover()
        await page.waitForTimeout(400)
        await shot('12-stop-hover')
        await stop.click({ timeout: 3_000 })
        await page.waitForTimeout(250)
        await shot('13-stopping')
        notes.interruptCalled = await app.evaluate(() => (globalThis as Record<string, unknown>).qaInterrupted ?? false)
        await apply(app, { status: 'interrupted', events: [...base, answer('a', body.slice(0, Math.round(body.length * 0.8))), { type: 'completed', status: 'interrupted' }], turns: [{ ...turns[0], status: 'interrupted', completedAt: Date.now() }], extra: { lastTurnStatus: 'interrupted' } })
        await shot('14-interrupted')
        await shot('15-interrupted-turn', page.locator('[data-ui="turn"]').last())
      })
      await step('second-turn-done', async () => {
        await apply(app, { status: 'idle', events: [...base, answer('a', body), done, user('u2', 'Obrigado, e os testes?'), answer('a2', 'Os testes de autenticação passam: **12 de 12**.'), done], turns: [{ ...turns[0], status: 'completed', completedAt: Date.now() }, { id: 't2', sequence: 2, status: 'completed', startedAt: Date.now() - 5_000, completedAt: Date.now(), configuration: {} }], extra: { lastTurnStatus: 'completed' } })
        await page.mouse.move(5, 5)
        await shot('16-completed')
        await page.locator('.thread-message-assistant').last().hover()
        await page.waitForTimeout(300)
        await shot('17-message-hover-actions', page.locator('.thread-message-assistant').last())
        await page.locator('.thread-message-user').last().hover()
        await page.waitForTimeout(300)
        await shot('18-user-hover-actions', page.locator('.thread-message-user').last())
      })
      await step('narrow-final', async () => {
        await layoutAtWidth(app, page, NARROW.w, NARROW.h)
        await page.waitForTimeout(300)
        await shot('19-narrow-completed')
      })
    } finally {
      save()
      await closeQa(launched, notes)
    }
  })
}

/** Opens the folded actions of the latest turn (the "N ações" row) and every folded group inside it. */
async function openFold(page: Page, _label: string): Promise<void> {
  const turn = page.locator('[data-ui="turn"]').last()
  for (let round = 0; round < 3; round++) {
    const closed = turn.locator('button[aria-expanded="false"]')
    const count = Math.min(await closed.count(), 8)
    for (let index = 0; index < count; index++) await closed.first().click({ timeout: 1_500 }).catch(() => undefined)
    await page.waitForTimeout(250)
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// J2 · A long agentic turn with background agents and background commands (Claude Code background tasks).
// ---------------------------------------------------------------------------------------------------------------------

function agentic(T: number, phase: 'running' | 'waiting' | 'stopping' | 'stopped' | 'finished') {
  const agentState = (index: number) => phase === 'finished' ? (index === 1 ? 'failed' : 'completed') : phase === 'stopped' ? 'interrupted' : 'running'
  const commandState = phase === 'finished' ? 'completed' : phase === 'stopped' ? 'interrupted' : 'running'
  const bg = (id: string, action: string, prompt: string, state: string, start: number, message?: string) => ({
    type: 'subagent', id: `claude-task:sess-1:${id}`, action, state, receiverThreadIds: [id], agents: [{ threadId: id, status: state, ...(message ? { message } : {}) }],
    prompt, startedAt: T - start, signalAt: T - 2_000, ...(state !== 'running' ? { completedAt: T - 1_000 } : {})
  })
  const summary1 = '## Análise do T3 Code\n\n- **Stars**: 4.812 · **Forks**: 311\n- Último release há 6 dias\n- 42 issues abertas, 7 com a etiqueta `bug`\n\nO repositório é ativo e responde issues em menos de 2 dias.'
  const events: unknown[] = [
    user('u0', 'Onde o cookie de sessão é definido?'),
    answer('a0', 'No callback de autenticação, `src/auth/callback.ts`.'),
    done,
    user('u1', 'Faça uma avaliação completa em relação ao t3 code e ao oxespace: analise os dois repositórios em paralelo, suba o servidor de dev e rode os testes.'),
    { type: 'reasoning', id: 'r1', text: 'Vou disparar dois agentes em segundo plano, um por repositório, e enquanto isso subo o servidor e rodo os testes.', startedAt: T - 120_000, completedAt: T - 111_000 },
    ...([['Read', 'README.md'], ['Grep', 'res.cookie'], ['Glob', 'src/auth/**/*.ts'], ['Read', 'src/auth/callback.ts'], ['Read', 'src/auth/session.ts'], ['Read', 'package.json']] as const).map(([name, detail], index) => ({
      type: 'tool', id: `x-${index}`, name, state: 'completed', detail, startedAt: T - 110_000 + index * 1_000, completedAt: T - 109_500 + index * 1_000
    })),
    { type: 'tool', id: 'ag-1', name: 'Agent', state: 'completed', detail: 'Analyze T3 Code repo', output: 'Async agent launched successfully. agentId: a42b54b6b3f5c5c90', startedAt: T - 100_000, completedAt: T - 99_000 },
    bg('a42b54b6b3f5c5c90', 'Background agent', 'Analise o repositório pingdotgg/t3code: estrelas, releases, issues abertas, tempo de resposta e atividade dos últimos 90 dias.', agentState(0), 100_000, agentState(0) === 'completed' ? summary1 : undefined),
    { type: 'reasoning', id: 'r2', text: 'Agora o segundo levantamento.', startedAt: T - 98_000, completedAt: T - 96_000 },
    { type: 'tool', id: 'ag-2', name: 'Agent', state: 'completed', detail: 'Analyze OXESpace repo', output: 'Async agent launched successfully. agentId: a3bfb7a0958fbd021', startedAt: T - 95_000, completedAt: T - 94_000 },
    bg('a3bfb7a0958fbd021', 'Background agent', 'Analise o repositório propagno/oxespace com os mesmos critérios.', agentState(1), 95_000, agentState(1) === 'failed' ? 'API Error: 529 Overloaded. O agente parou depois de 3 tentativas.' : undefined),
    { type: 'tool', id: 'dev', name: 'Bash', state: 'completed', detail: 'npm run dev', output: 'Command running in background with ID: b7c1e9a2f', startedAt: T - 90_000, completedAt: T - 89_500 },
    bg('b7c1e9a2f', 'Background command', 'Subir o servidor de dev (npm run dev)', commandState, 90_000, commandState === 'completed' ? 'exit 0' : undefined),
    { type: 'plan', id: 'plan', steps: [
      { label: 'Disparar os dois levantamentos em segundo plano', status: 'completed' },
      { label: 'Subir o servidor de dev', status: 'completed' },
      { label: 'Rodar os testes de autenticação', status: phase === 'running' ? 'inProgress' : 'completed' },
      { label: 'Comparar os dois repositórios', status: phase === 'finished' ? 'completed' : 'pending' }
    ] },
    ...['src/auth/callback.ts', 'src/auth/session.ts', 'tests/auth.test.ts', 'docs/comparativo-t3code-oxespace.md'].map((path, index) => ({
      type: 'tool', id: `f-${index}`, name: 'fileChange', state: 'completed', detail: path,
      files: [{ path, kind: index >= 2 ? 'add' : 'update', state: 'completed', source: 'native-patch', artifactId: `art-${index}`, additions: 6 + index * 9, deletions: index ? 0 : 2 }]
    })),
    { type: 'tool', id: 'ok', name: 'Bash', state: 'completed', detail: 'npm run typecheck', output: 'TypeScript checks passed', exitCode: 0, startedAt: T - 60_000, completedAt: T - 52_000 },
    { type: 'tool', id: 'bad', name: 'Bash', state: 'failed', detail: 'npm test -- auth', output: 'FAIL tests/auth.test.ts\n  rotates the session id on sign-in\n    expected a new id, received the old one\n      at tests/auth.test.ts:42:7\nTests: 1 failed, 11 passed, 12 total', exitCode: 1, startedAt: T - 50_000, completedAt: T - 42_000 },
    answer('a1', 'Enquanto os dois levantamentos rodam, vou buscar os números de comunidade e atividade dos dois repositórios.')
  ]
  if (phase === 'running') {
    events.push({ type: 'tool', id: 'metrics', name: 'Bash', state: 'running', detail: 'Gather community and activity metrics for both repos', startedAt: T - 3_000 })
  } else {
    events.push({ type: 'tool', id: 'metrics', name: 'Bash', state: 'completed', detail: 'Gather community and activity metrics for both repos', output: 'pingdotgg/t3code  4812 stars\npropagno/oxespace  1204 stars', exitCode: 0, startedAt: T - 30_000, completedAt: T - 25_000 })
    events.push({ type: 'turn-diff', id: 'td', turnId: 't1', files: ['src/auth/callback.ts', 'src/auth/session.ts', 'tests/auth.test.ts', 'docs/comparativo-t3code-oxespace.md'].map((path, index) => ({ path, kind: index >= 2 ? 'add' : 'update', state: 'completed', source: 'native-patch', artifactId: `art-${index}`, additions: 6 + index * 9, deletions: index ? 0 : 2 })) })
    events.push(answer('a2', 'Os números estão coletados. **Um teste de autenticação ainda falha**: a rotação mantém o id antigo. Os dois levantamentos continuam em segundo plano e eu aviso quando terminarem.'))
    events.push(done)
  }
  if (phase === 'finished') {
    events.push(user('u-notice', '<task-notification>a42b54b6b3f5c5c90 completed</task-notification>'))
    events.push(answer('a3', 'O levantamento do **T3 Code** terminou (4.812 estrelas, release há 6 dias). O do **OXESpace** falhou por sobrecarga da API; posso tentar de novo. O servidor de dev encerrou normalmente.\n\n| Repositório | Estrelas | Forks | Issues abertas | Resposta mediana |\n| --- | ---: | ---: | ---: | --- |\n| pingdotgg/t3code | 4.812 | 311 | 42 | 1,8 dia |\n| propagno/oxespace | 1.204 | 57 | 118 | 0,6 dia |'))
    events.push(done)
  }
  const running = phase === 'running'
  const turns = [{ id: 't0', sequence: 1, status: 'completed', startedAt: T - 200_000, completedAt: T - 190_000, configuration: {} },
    { id: 't1', sequence: 2, status: running ? 'running' : 'completed', startedAt: T - 121_000, ...(running ? {} : { completedAt: T - 20_000 }), configuration: {} },
    ...(phase === 'finished' ? [{ id: 't2', sequence: 3, status: 'completed', startedAt: T - 8_000, completedAt: T - 1_000, configuration: {} }] : [])]
  const bgRunning = phase === 'finished' || phase === 'stopped' ? 0 : 3
  return {
    status: running ? 'running' : 'idle', title: 'Avaliação t3 code vs oxespace', events, turns,
    extra: { lastTurnStatus: running ? undefined : 'completed', connection: { state: 'connected', attempt: 0, changedAt: T, lastNativeSignalAt: T - 2_000 }, ...(bgRunning ? { background: { running: bgRunning, since: T - 100_000 } } : { background: undefined }), capabilities: { features: { subagentLifecycle: { enabled: true } } } }
  }
}

for (const appearance of ['dark', 'light'] as const) {
  test(`QA2 long agentic turn with background agents and commands (${appearance})`, async () => {
    test.setTimeout(300_000)
    const launched = await launchQa(`j2-${appearance}`, { appearance })
    const { app, page, workspaceRoot } = launched
    const { shot, step, notes, save } = kit(page, `j2-${appearance}`)
    try {
      await layoutAtWidth(app, page, WIDE.w, WIDE.h)
      await openFixtureThread(app, page, workspaceRoot)
      await sendOpeningMessage(app, page)
      await page.locator('.thread-timeline').waitFor()
      await app.evaluate(({ ipcMain }) => {
        const g = globalThis as Record<string, unknown>
        g.qaStops = [] as string[]
        ipcMain.removeHandler('thread:stop-task')
        ipcMain.handle('thread:stop-task', (_event, _threadId: string, taskId: string) => { (g.qaStops as string[]).push(taskId) })
        ipcMain.removeHandler('thread:background')
        ipcMain.handle('thread:background', () => [
          { id: 'b7c1e9a2f', command: 'npm run dev', startedBy: 'agent', state: 'running', since: Date.now() - 90_000, tail: ['> demo@1.0.0 dev', '> vite', '  VITE v5.4.2  ready in 412 ms', '  ➜  Local:   http://localhost:5173/'], canStop: true },
          { id: 'oxe-watch', command: 'npm run watch -- --project tsconfig.app.json --preserveWatchOutput', startedBy: 'oxespace', state: 'stopped', exitCode: 1, since: Date.now() - 600_000, tail: ['error TS2307: Cannot find module ./session'], canStop: false }
        ])
      })
      const T = Date.now()
      await step('running', async () => {
        await apply(app, agentic(T, 'running'))
        await page.mouse.move(5, 5)
        await shot('01-running-bottom')
        const timeline = page.locator('.thread-timeline')
        await timeline.evaluate(el => { el.scrollTop = el.scrollHeight * 0.35 })
        await page.waitForTimeout(400)
        await shot('02-running-mid')
        await timeline.evaluate(el => { el.scrollTop = el.scrollHeight })
        notes.subagentCards = await page.locator('[data-ui="subagent-activity"]').evaluateAll(list => list.map(el => (el as HTMLElement).innerText.replace(/\s+/g, ' ').slice(0, 200)))
        await shot('03-subagent-card', page.locator('[data-ui="subagent-activity"]').first())
        await shot('04-live-activity', page.locator('[data-ui="live-activity"]'))
        await page.waitForTimeout(2_000)
        await shot('05-running-after-2s')
      })
      await step('expand-groups', async () => {
        const toggles = page.locator('[data-ui="turn"]').last().locator('button[aria-expanded="false"]')
        notes.collapsedToggles = await toggles.evaluateAll(list => list.map(b => (b.textContent ?? '').trim().slice(0, 60)))
        const count = Math.min(await toggles.count(), 6)
        for (let index = 0; index < count; index++) {
          await page.locator('[data-ui="turn"]').last().locator('button[aria-expanded="false"]').first().click({ timeout: 2_000 }).catch(() => undefined)
          await page.waitForTimeout(250)
        }
        await shot('06-expanded-all')
        await page.locator('[data-ui="subagent-activity"] details summary').first().click({ timeout: 2_000 }).catch(() => undefined)
        await page.waitForTimeout(250)
        await shot('07-instructions-open', page.locator('[data-ui="subagent-activity"]').first())
      })
      await step('waiting-background', async () => {
        await apply(app, agentic(T, 'waiting'))
        await page.locator('.thread-timeline').evaluate(el => { el.scrollTop = el.scrollHeight })
        await page.mouse.move(5, 5)
        await page.waitForTimeout(300)
        await shot('08-waiting-background')
        await shot('09-waiting-footer', page.locator('[data-ui="live-activity"]'))
        notes.waitingFooter = await page.locator('[data-ui="live-activity"]').evaluate(el => (el as HTMLElement).innerText).catch(() => null)
        notes.turnTiming = await page.locator('[data-ui="turn-line"], .thread-turn-timing').evaluateAll(list => list.map(el => (el as HTMLElement).innerText.replace(/\s+/g, ' ')))
        notes.stopWaitingStyle = await page.locator('.thread-live-activity-stop').evaluate(el => { const cs = getComputedStyle(el); return { font: cs.fontFamily.slice(0, 40), size: cs.fontSize, radius: cs.borderRadius, border: cs.border, bg: cs.backgroundColor, color: cs.color, h: Math.round(el.getBoundingClientRect().height) } }).catch(() => null)
        await page.waitForTimeout(3_000)
        await shot('10-waiting-after-3s')
        await openFold(page, 'waiting')
        await shot('10b-waiting-fold-open')
        await page.locator('.thread-timeline').hover()
        await page.mouse.wheel(0, -700)
        await page.waitForTimeout(400)
        await shot('10c-waiting-fold-open-up')
        notes.waitingFoldText = await page.locator('[data-ui="turn"]').last().evaluate(el => (el as HTMLElement).innerText.slice(0, 2500)).catch(() => null)
        await shot('11-sidebar-while-background', page.locator('aside').first())
        notes.contrastWaiting = await contrast(page, { liveLabel: '[data-ui="live-activity"] strong', liveMeta: '.thread-live-activity-meta span', stopWaiting: '.thread-live-activity-stop', subagentState: '.thread-subagent-state', subagentId: '[data-ui="subagent-activity"] code', subagentInstructions: '[data-ui="subagent-activity"] details summary', rowMeta: '[data-ui="row-meta"]' })
      })
      await step('background-panel', async () => {
        const header = page.locator('[data-ui="chat-header"]')
        await header.getByRole('button', { name: /^(Mais painéis|More panels)$/ }).click({ timeout: 3_000 })
        await page.waitForTimeout(300)
        await shot('12-panels-menu')
        await page.locator('[role^="menuitem"]').filter({ hasText: /Atividade em segundo plano|Background activity/ }).first().click({ timeout: 3_000 })
        await page.waitForTimeout(1_200)
        await shot('13-background-panel')
        await shot('14-background-panel-element', page.locator('[data-ui="aux-pane"]'))
        notes.backgroundPanel = await page.locator('[data-ui="aux-pane"]').evaluate(el => (el as HTMLElement).innerText.slice(0, 1500)).catch(() => null)
        notes.backgroundPanelLayout = await layoutProblems(page, '[data-ui="aux-pane"]')
      })
      await step('background-panel-narrow', async () => {
        await layoutAtWidth(app, page, NARROW.w, NARROW.h)
        await page.waitForTimeout(500)
        await shot('15-background-panel-narrow')
        await layoutAtWidth(app, page, WIDE.w, WIDE.h)
        await page.keyboard.press('Escape')
        await page.locator('[data-ui="aux-pane"]').getByRole('button', { name: /^(Fechar|Close)/ }).first().click({ timeout: 2_000 }).catch(() => undefined)
        await page.waitForTimeout(300)
      })
      await step('stop-waiting', async () => {
        await page.locator('.thread-timeline').evaluate(el => { el.scrollTop = el.scrollHeight })
        const button = page.locator('.thread-live-activity-stop')
        await button.hover()
        await page.waitForTimeout(300)
        await shot('16-stop-waiting-hover', page.locator('[data-ui="live-activity"]'))
        await button.focus()
        await page.waitForTimeout(150)
        await shot('17-stop-waiting-focus', page.locator('[data-ui="live-activity"]'))
        await button.click({ timeout: 3_000 })
        await page.waitForTimeout(200)
        await shot('18-stop-waiting-clicked')
        notes.stopCalls = await app.evaluate(() => (globalThis as Record<string, unknown>).qaStops)
        await apply(app, agentic(T, 'stopped'))
        await shot('19-stopped')
        await openFold(page, 'stopped')
        await shot('19b-stopped-fold-open')
        notes.stoppedFoldText = await page.locator('[data-ui="turn"]').last().evaluate(el => (el as HTMLElement).innerText.slice(0, 2500)).catch(() => null)
      })
      await step('per-card-stop', async () => {
        await apply(app, agentic(T, 'waiting'))
        const stop = page.locator('[data-ui="subagent-activity"] .thread-subagent-stop').first()
        notes.perCardStop = await stop.count()
        if (await stop.count()) {
          await stop.click({ timeout: 2_000 })
          await page.waitForTimeout(300)
          await shot('20-card-stop-clicked')
        }
      })
      await step('finished', async () => {
        await apply(app, agentic(Date.now(), 'finished'))
        await page.locator('.thread-timeline').evaluate(el => { el.scrollTop = el.scrollHeight })
        await page.mouse.move(5, 5)
        await shot('21-finished-bottom')
        const timeline = page.locator('.thread-timeline')
        await timeline.evaluate(el => { el.scrollTop = el.scrollHeight * 0.45 })
        await page.waitForTimeout(300)
        await shot('22-finished-mid')
        await openFold(page, 'finished')
        await shot('22b-finished-fold-open')
        await page.locator('.thread-timeline').hover()
        await page.mouse.wheel(0, -700)
        await page.waitForTimeout(400)
        await shot('22c-finished-fold-open-up')
        notes.finishedFoldText = await page.locator('[data-ui="turn"]').evaluateAll(list => list.map(el => (el as HTMLElement).innerText.slice(0, 2500)))
        notes.finishedCards = await page.locator('[data-ui="subagent-activity"]').evaluateAll(list => list.map(el => (el as HTMLElement).innerText.replace(/\s+/g, ' ').slice(0, 300)))
        const card = page.locator('[data-ui="subagent-activity"]').first()
        await card.scrollIntoViewIfNeeded().catch(() => undefined)
        await shot('23-finished-card', card)
        await card.locator('button').first().click({ timeout: 2_000 }).catch(() => undefined)
        await page.waitForTimeout(300)
        await shot('24-finished-card-open', card)
        notes.tables = await page.locator('.thread-markdown table').evaluateAll(list => list.map(t => [...t.querySelectorAll('th,td')].slice(0, 10).map(c => `${(c.textContent ?? '').trim()}|${getComputedStyle(c).textAlign}`)))
      })
      await step('narrow-finished', async () => {
        await layoutAtWidth(app, page, NARROW.w, NARROW.h)
        await page.waitForTimeout(400)
        await page.locator('.thread-timeline').evaluate(el => { el.scrollTop = el.scrollHeight })
        await shot('25-narrow-finished')
        await apply(app, agentic(Date.now(), 'waiting'))
        await page.locator('.thread-timeline').evaluate(el => { el.scrollTop = el.scrollHeight })
        await shot('26-narrow-waiting')
      })
      await step('verbose-mode', async () => {
        await layoutAtWidth(app, page, WIDE.w, WIDE.h)
        await page.locator('.thread-timeline').focus()
        await page.keyboard.press('Control+o')
        await page.waitForTimeout(500)
        await shot('27-verbose-waiting')
        await page.keyboard.press('Control+o')
        await page.waitForTimeout(300)
        await shot('28-mode-3')
        await page.keyboard.press('Control+o')
      })
    } finally {
      save()
      await closeQa(launched, notes)
    }
  })
}

// ---------------------------------------------------------------------------------------------------------------------
// J3 · Approvals (single and multiple), plan review, a question, Ask mode, handoffs.
// ---------------------------------------------------------------------------------------------------------------------

function approval(id: string, title: string, command: string, risk: string, offered = true, T = Date.now()): unknown {
  return { type: 'request', id, request: {
    id, nativeId: id, nativeMethod: 'item/commandExecution/requestApproval', kind: 'approval', title, detail: command, command, cwd: 'C:\\work\\repo',
    reason: 'Verificar a mudança antes de terminar', generation: 1, createdAt: T, state: 'pending', availableDecisions: ['accept', 'decline'],
    impact: { why: 'Verificar a mudança antes de terminar.', where: 'repo', whereSub: 'main', affects: { count: 1, unit: 'resources' }, reversible: risk !== 'high', undoHow: 'checkpoint', risk, kind: 'command', text: command, lang: 'shell' },
    alwaysAllow: offered ? { offered: true, rule: { provider: 'claude', text: `Bash(${command})`, scope: 'project' }, runsProjectCode: true, definedIn: 'package.json' } : { offered: false, reasonKind: 'destructive' }
  } }
}

const PLAN_TEXT = '# Plano: endurecer o cookie de sessão\n\n## 1. Verificar o state primeiro\nMover a checagem do state para antes da escrita do cookie em `src/auth/callback.ts`.\n\n## 2. Rotacionar no login\nAdicionar `rotate()` em `src/auth/session.ts` e chamar a partir do callback.\n\n| Arquivo | Mudança | Risco |\n| --- | --- | --- |\n| src/auth/callback.ts | ordem da checagem | baixo |\n| src/auth/session.ts | rotate() | médio |\n\n## 3. Testes\nAdicionar `tests/auth.test.ts` com o caso de rotação e rodar `npm test -- auth`.'

test('QA3 approvals, plan review, question, Ask mode and handoffs (light)', async () => {
  test.setTimeout(300_000)
  const launched = await launchQa('j3-light', { appearance: 'light' })
  const { app, page, workspaceRoot } = launched
  const { shot, step, notes, save } = kit(page, 'j3-light')
  try {
    await layoutAtWidth(app, page, WIDE.w, WIDE.h)
    await openFixtureThread(app, page, workspaceRoot)
    await sendOpeningMessage(app, page)
    await page.locator('.thread-timeline').waitFor()
    await app.evaluate(({ ipcMain }, root) => {
      const g = globalThis as Record<string, unknown>
      g.qaResponds = [] as unknown[]
      for (const channel of ['respond', 'approve', 'list-custom-agents']) ipcMain.removeHandler(`thread:${channel}`)
      ipcMain.handle('thread:respond', (_event, ...args: unknown[]) => { (g.qaResponds as unknown[]).push(JSON.stringify(args).slice(0, 300)) })
      ipcMain.handle('thread:approve', (_event, ...args: unknown[]) => { (g.qaResponds as unknown[]).push(JSON.stringify(args).slice(0, 300)) })
      ipcMain.handle('thread:list-custom-agents', () => [
        { id: 'planner', name: 'Planejador', description: 'Planeja uma mudança antes de editar', mode: 'plan', handoffs: [{ label: 'Implementar o plano', agent: 'implementer', prompt: 'Implemente o plano acima.', send: false }, { label: 'Revisar o plano com outro agente', agent: 'reviewer' }], instructions: 'Só planeja.', source: 'github', sourcePath: `${root}/.github/agents/planner.agent.md` },
        { id: 'implementer', name: 'Implementador', description: 'Implementa um plano aprovado', mode: 'agent', handoffs: [{ label: 'Revisar a mudança', agent: 'reviewer' }], instructions: 'Implementa.', source: 'github', sourcePath: `${root}/.github/agents/implementer.agent.md` },
        { id: 'reviewer', name: 'Revisor', description: 'Revisa sem editar', mode: 'ask', access: 'read-only', handoffs: [], instructions: 'Revisa.', source: 'oxe', sourcePath: `${root}/.oxe/agents/reviewer.md` }
      ])
    }, workspaceRoot)
    const T = Date.now()
    for (const size of [WIDE, NARROW]) {
      const s = slugOf(size)
      await layoutAtWidth(app, page, size.w, size.h)
      await step(`single-${s}`, async () => {
        await apply(app, { status: 'approval', events: [user('u1', 'Rode a checagem de tipos.'), approval('ap-1', 'Aprovar comando', 'npm run typecheck', 'low', true, T)], turns: [{ id: 't', sequence: 1, status: 'running', startedAt: T - 5_000, configuration: {} }] })
        await page.mouse.move(5, 5)
        await shot(`01-single-${s}`)
        await shot(`02-single-card-${s}`, page.locator('[data-ui="request-card"]'))
        notes[`focusOnApproval-${s}`] = await page.evaluate(() => { const el = document.activeElement as HTMLElement | null; return el ? `${el.tagName} ${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}` : 'none' })
      })
      await step(`critical-${s}`, async () => {
        await apply(app, { status: 'approval', provider: 'codex', events: [user('u1', 'Liquide as faturas atrasadas.'), { type: 'request', id: 'sql', request: { id: 'sql', nativeId: 'sql', nativeMethod: 'item/commandExecution/requestApproval', kind: 'approval', title: 'Atualizar 1.284 faturas em billing-staging', detail: "UPDATE invoices SET status = 'settled' WHERE due_date < '2026-10-01';", command: "UPDATE invoices SET status = 'settled' WHERE due_date < '2026-10-01';", cwd: 'C:\\work\\repo', reason: 'Liquidar faturas', generation: 1, createdAt: T, state: 'pending', availableDecisions: ['accept', 'decline'], impact: { why: 'Liquidar faturas atrasadas.', where: 'billing-staging', whereSub: 'PostgreSQL 16', affects: { count: 1284, unit: 'rows' }, reversible: false, risk: 'critical', kind: 'db', text: "UPDATE invoices SET status = 'settled' WHERE due_date < '2026-10-01';", lang: 'sql' }, alwaysAllow: { offered: false, reasonKind: 'destructive' } } }] })
        await page.mouse.move(5, 5)
        await shot(`03-critical-${s}`)
      })
      await step(`multi-${s}`, async () => {
        await apply(app, { status: 'approval', events: [user('u1', 'Cheque e faça o push.'), approval('m-1', 'Aprovar comando', 'npm run typecheck', 'low', true, T), approval('m-2', 'Aprovar comando', 'npm test -- auth --reporter=verbose --coverage --runInBand', 'low', true, T), approval('m-3', 'Aprovar comando', 'git push --force-with-lease origin feat/session-hardening-with-a-very-long-branch-name', 'high', false, T)] })
        await page.mouse.move(5, 5)
        await shot(`04-multi-${s}`)
        notes[`multiCards-${s}`] = await page.locator('[data-ui="request-card"]').count()
      })
    }
    await layoutAtWidth(app, page, WIDE.w, WIDE.h)
    await step('approve-one-of-many', async () => {
      const allow = page.locator('[data-ui="request-card"]').first().getByRole('button', { name: /^(Permitir|Allow|Aprovar|Approve|Executar|Run)/i }).first()
      notes.allowButtonText = await allow.textContent().catch(() => null)
      await allow.click({ timeout: 3_000 })
      await page.waitForTimeout(300)
      await shot('05-after-allow-click')
      const accepted = approval('m-1', 'Aprovar comando', 'npm run typecheck', 'low', true, T) as { request: Record<string, unknown> }
      accepted.request.state = 'accepted'; accepted.request.resolution = 'accept'; accepted.request.resolvedAt = Date.now()
      await apply(app, { status: 'approval', events: [user('u1', 'Cheque e faça o push.'), accepted, { type: 'request-resolved', id: 'm-1', state: 'accepted', resolution: 'accept', resolvedAt: Date.now() }, { type: 'tool', id: 'tc', name: 'Bash', state: 'completed', detail: 'npm run typecheck', output: 'ok', exitCode: 0 }, approval('m-2', 'Aprovar comando', 'npm test -- auth --reporter=verbose --coverage --runInBand', 'low', true, T), approval('m-3', 'Aprovar comando', 'git push --force-with-lease origin feat/session-hardening-with-a-very-long-branch-name', 'high', false, T)] })
      await shot('06-one-resolved')
      notes.responds = await app.evaluate(() => (globalThis as Record<string, unknown>).qaResponds)
    })
    await step('keyboard-approve', async () => {
      await page.keyboard.press('1')
      await page.waitForTimeout(300)
      await shot('07-after-key-1')
      notes.respondsAfterKey = await app.evaluate(() => (globalThis as Record<string, unknown>).qaResponds)
    })
    await step('plan-review', async () => {
      await apply(app, { status: 'approval', events: [user('u1', 'Planeje primeiro o endurecimento do cookie.'), { type: 'request', id: 'plan-1', request: { id: 'plan-1', nativeId: 'plan-1', nativeMethod: 'can_use_tool:ExitPlanMode', toolName: 'ExitPlanMode', kind: 'approval', title: 'Aprovar plano', detail: JSON.stringify({ plan: PLAN_TEXT }), generation: 1, createdAt: T, state: 'pending', availableDecisions: ['accept', 'decline'] } }], extra: { mode: 'plan' } })
      await page.mouse.move(5, 5)
      await shot('08-plan-review')
      const timeline = page.locator('.thread-timeline')
      await timeline.evaluate(el => { el.scrollTop = 0 })
      await page.waitForTimeout(300)
      await shot('09-plan-review-top')
      notes.planCard = await page.locator('[data-ui="request-card"]').evaluate(el => (el as HTMLElement).innerText.slice(0, 600)).catch(() => null)
      await page.locator('[data-ui="plan-section"]').nth(1).hover().catch(() => undefined)
      await page.waitForTimeout(300)
      await shot('10-plan-section-hover')
    })
    await step('plan-approved-card', async () => {
      await apply(app, { status: 'idle', events: [user('u1', 'Planeje primeiro o endurecimento do cookie.'), { type: 'request', id: 'plan-1', request: { id: 'plan-1', nativeId: 'plan-1', nativeMethod: 'can_use_tool:ExitPlanMode', toolName: 'ExitPlanMode', kind: 'approval', title: 'Aprovar plano', detail: JSON.stringify({ plan: PLAN_TEXT }), generation: 1, createdAt: T, state: 'accepted', availableDecisions: ['accept', 'decline'] } }, { type: 'request-resolved', id: 'plan-1', state: 'accepted', resolution: 'accept', resolvedAt: Date.now() }, answer('a', 'Plano aprovado. Começando pela etapa 1.'), done], extra: { mode: 'agent' } })
      await shot('11-plan-accepted')
    })
    await step('question', async () => {
      await apply(app, { status: 'approval', events: [user('u1', 'Planeje o rollout.'), { type: 'request', id: 'q-1', request: { id: 'q-1', nativeId: 'q-1', nativeMethod: 'can_use_tool:AskUserQuestion', kind: 'question', title: 'Claude precisa da sua resposta', generation: 1, createdAt: T, state: 'pending', questions: [
        { id: 'rollout', question: 'Qual rollout?', options: [{ label: 'Escalonado', description: 'Publicar para 10% primeiro, depois ampliar.' }, { label: 'Imediato', description: 'Publicar para todos de uma vez.' }] },
        { id: 'validation', question: 'Qual validação?', options: [{ label: 'Piloto' }, { label: 'Rollout completo' }] }
      ] } }] })
      await page.mouse.move(5, 5)
      await shot('12-question')
      await page.getByRole('radio', { name: /Escalonado/ }).first().click({ timeout: 2_000 }).catch(() => undefined)
      await page.getByText('Escalonado').first().click({ timeout: 2_000 }).catch(() => undefined)
      await page.waitForTimeout(300)
      await shot('13-question-picked')
    })
    await step('ask-mode', async () => {
      await apply(app, { status: 'idle', events: [user('u1', 'O que rotate() faz?'), answer('a1', 'Devolve um id novo e mantém o antigo válido por 30 segundos.'), done], extra: { mode: 'ask' } })
      await page.mouse.move(5, 5)
      await shot('14-ask-mode')
      await shot('15-ask-composer', page.locator('[data-ui="composer"]'))
    })
    await step('handoff', async () => {
      await apply(app, { status: 'idle', events: [user('u1', 'Planeje o endurecimento do cookie.'), answer('a1', 'Plano pronto: verificar o state, rotacionar o id, ajustar as flags.'), done], extra: { customAgentId: 'planner', mode: 'plan' } })
      await page.waitForTimeout(800)
      await page.mouse.move(5, 5)
      await shot('16-handoff')
      notes.handoffBar = await page.locator('[data-ui="handoff-bar"]').evaluate(el => (el as HTMLElement).innerText).catch(() => null)
      const handoff = page.locator('[data-ui="handoff-bar"] button').first()
      if (await handoff.count()) {
        await handoff.click({ timeout: 2_000 })
        await page.waitForTimeout(500)
        await shot('17-handoff-clicked')
      }
    })
  } finally {
    save()
    await closeQa(launched, notes)
  }
})

// ---------------------------------------------------------------------------------------------------------------------
// J4 · Long markdown answers: tables (numeric and text), code, mermaid (good and broken), katex, links, file paths.
// ---------------------------------------------------------------------------------------------------------------------

const MARKDOWN = [
  '# Relatório de desempenho da 1.6.3',
  '',
  'Resumo do que mudou entre `v1.6.2` e o candidato. Veja `src/components/Threads/ThreadView.tsx:158`, `electron/main/ipc/thread.ipc.ts:586:7`, o caminho do Windows `C:\\Users\\dev\\repo\\src\\auth\\session.ts` e o link [guia de sessão da OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html). Uma URL longa sem espaços: https://github.com/propagno/oxespace/actions/runs/46289361717/job/141009448267?pr=1293#step:12:4071.',
  '',
  '## Números',
  '',
  '| Métrica | v1.6.2 | Candidato | Δ | Δ % | Meta |',
  '| --- | ---: | ---: | ---: | ---: | :---: |',
  '| Boot frio (ms) | 1.842 | 1.391 | −451 | −24,5% | ✅ |',
  '| Primeiro token (ms) | 612,4 | 598,1 | −14,3 | −2,3% | ✅ |',
  '| Memória do renderer (MB) | 412 | 1.006 | +594 | +144,2% | ❌ |',
  '| Rolagem de 1.000 mensagens (fps) | 58 | 60 | +2 | +3,4% | ✅ |',
  '| Tempo até interativo (ms) | 2.100 | 12.450 | +10.350 | +492,9% | ❌ |',
  '',
  '## Decisões',
  '',
  '| Área | Decisão | Responsável | Observação |',
  '| --- | --- | --- | --- |',
  '| OxeChat | Manter o fold de ações, mas nunca esconder o texto do agente | Lane U1 | O texto intermediário some quando o turno termina, e isso confunde quem estava lendo enquanto chegava. |',
  '| Aprovações | `Permitir nesta sessão` | Lane U2 | — |',
  '| Tipografia | 40em de medida | Onda 2b | Ver OXE-528 |',
  '',
  '## Tabela larga',
  '',
  '| id | nome | email | criado_em | atualizado_em | plano | status | região | país | idioma | fuso | notas |',
  '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  '| 1 | Alice Ferreira | alice.ferreira@example.com | 2026-10-01T12:00:00Z | 2026-11-28T09:41:12Z | pro | ativo | sa-east-1 | BR | pt-BR | America/Recife | cliente desde 2021 |',
  '| 2 | Bob | bob@example.com | 2026-10-02T12:00:00Z | 2026-11-28T09:41:12Z | free | inativo | us-east-1 | US | en-US | America/New_York | — |',
  '',
  '## Listas',
  '',
  '7. Começa no sete',
  '8. Depois oito',
  '   - aninhado nível 2',
  '     - nível 3 com `código` e **negrito**',
  '       - nível 4 com um texto bem longo para quebrar linha e ver se o recuo das linhas seguintes continua alinhado com o marcador',
  '',
  '- [x] tarefa feita',
  '- [ ] tarefa pendente com [link](https://example.com)',
  '',
  '## Código',
  '',
  '```ts',
  'export const veryLongLine = (session: Session, request: IncomingRequest, response: OutgoingResponse, options: { httpOnly: boolean; sameSite: "lax" | "strict" | "none"; secure: boolean; maxAge: number }) => response.cookie("sid", rotate(session.id), options)',
  '```',
  '',
  '```diff',
  '- res.cookie("sid", id)',
  '+ res.cookie("sid", rotate(id), { httpOnly: true, sameSite: "lax", secure: true })',
  '```',
  '',
  '```json',
  '{ "name": "oxespace", "version": "1.6.3", "engines": { "node": ">=22" }, "scripts": { "dev": "electron-vite dev" } }',
  '```',
  '',
  '```',
  'texto sem linguagem',
  '    com recuo',
  '```',
  '',
  '```sql',
  ...Array.from({ length: 40 }, (_, i) => `SELECT id, name FROM users WHERE id = ${i + 1}; -- linha ${i + 1}`),
  '```',
  '',
  '## Diagramas',
  '',
  '```mermaid',
  'flowchart LR',
  '  A[Pedido do usuário] --> B{Precisa de aprovação?}',
  '  B -- sim --> C[Cartão de aprovação]',
  '  B -- não --> D[Executa]',
  '  C --> D',
  '  D --> E[Resultado no turno]',
  '```',
  '',
  'Um diagrama quebrado:',
  '',
  '```mermaid',
  'flowchart LR',
  '  A --> B -->',
  '  this is not mermaid ((',
  '```',
  '',
  '## Matemática',
  '',
  'Inline $E = mc^2$ e $\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}$, e uma expressão inválida $\\frac{1}{$.',
  '',
  '$$',
  '\\int_0^\\infty e^{-x^2} \\, dx = \\frac{\\sqrt{\\pi}}{2}',
  '$$',
  '',
  '---',
  '',
  '> Citação com **ênfase** e `código`.',
  '',
  '> [!NOTE]',
  '> Uma nota do GitHub.',
  '',
  '<details><summary>HTML cru</summary>conteúdo</details>',
  '',
  'Fim. 🚀'
].join('\n')

for (const appearance of ['light', 'dark'] as const) {
  test(`QA4 long markdown answer (${appearance})`, async () => {
    test.setTimeout(240_000)
    const launched = await launchQa(`j4-${appearance}`, { appearance })
    const { app, page, workspaceRoot } = launched
    const { shot, step, notes, save } = kit(page, `j4-${appearance}`)
    try {
      await layoutAtWidth(app, page, WIDE.w, WIDE.h)
      mkdirSync(join(workspaceRoot, 'src', 'components', 'Threads'), { recursive: true })
      writeFileSync(join(workspaceRoot, 'src', 'components', 'Threads', 'ThreadView.tsx'), '// fixture\n')
      await openFixtureThread(app, page, workspaceRoot)
      await sendOpeningMessage(app, page)
      await page.locator('.thread-timeline').waitFor()
      for (const size of [WIDE, NARROW]) {
        const s = slugOf(size)
        await layoutAtWidth(app, page, size.w, size.h)
        await step(`markdown-${s}`, async () => {
          await apply(app, { status: 'idle', title: 'Relatório de desempenho', events: [user('u1', 'Escreva o relatório de desempenho com tabelas, código, diagramas e fórmulas.'), answer('md', MARKDOWN), done] }, 1_500)
          await page.mouse.move(5, 5)
          const timeline = page.locator('.thread-timeline')
          await timeline.hover()
          for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, -4000); await page.waitForTimeout(80) }
          await page.waitForTimeout(400)
          let index = 0, last = -1
          for (let i = 0; i < 16; i++) {
            await shot(`${s}-page-${String(++index).padStart(2, '0')}`)
            const top = await timeline.evaluate(el => Math.round(el.scrollTop))
            if (top === last) break
            last = top
            await page.mouse.wheel(0, size.h - 260)
            await page.waitForTimeout(450)
          }
          const tables = page.locator('.thread-markdown table')
          for (let t = 0; t < await tables.count(); t++) await shot(`${s}-table-${t}`, tables.nth(t))
          notes[`tables-${s}`] = await tables.evaluateAll(list => list.map(table => {
            const rows = [...table.querySelectorAll('tr')]
            const header = [...rows[0].querySelectorAll('th')].map(th => ({ text: (th.textContent ?? '').trim(), align: getComputedStyle(th).textAlign, w: Math.round(th.getBoundingClientRect().width), x: Math.round(th.getBoundingClientRect().left) }))
            const firstBody = rows[1] ? [...rows[1].querySelectorAll('td')].map(td => ({ text: (td.textContent ?? '').trim().slice(0, 20), align: getComputedStyle(td).textAlign, x: Math.round(td.getBoundingClientRect().left), right: Math.round(td.getBoundingClientRect().right), font: getComputedStyle(td).fontVariantNumeric })) : []
            const wrap = table.parentElement
            return { header, firstBody, tableW: Math.round(table.getBoundingClientRect().width), wrapW: wrap ? Math.round(wrap.getBoundingClientRect().width) : null, wrapScroll: wrap ? wrap.scrollWidth > wrap.clientWidth : null }
          }))
          notes[`diagrams-${s}`] = await page.locator('[data-testid="thread-diagram"], .thread-mermaid, [data-ui="diagram"]').evaluateAll(list => list.map(el => (el as HTMLElement).innerText.slice(0, 200)))
          notes[`math-${s}`] = await page.locator('.katex-error, [data-testid="thread-math-block"], .katex').evaluateAll(list => list.slice(0, 6).map(el => `${el.className} ${(el as HTMLElement).innerText.slice(0, 60)}`))
          notes[`layout-${s}`] = await layoutProblems(page, '.thread-message-assistant')
          notes[`links-${s}`] = await page.locator('.thread-markdown a, .thread-markdown [data-ui="path-link"], .thread-markdown code').evaluateAll(list => list.slice(0, 20).map(el => `${el.tagName.toLowerCase()} ${(el.textContent ?? '').trim().slice(0, 60)} → ${el.getAttribute('href') ?? el.getAttribute('title') ?? ''}`))
        })
      }
      await layoutAtWidth(app, page, WIDE.w, WIDE.h)
      await step('code-hover-copy', async () => {
        const block = page.locator('.thread-code-block').first()
        await block.scrollIntoViewIfNeeded()
        await block.hover()
        await page.waitForTimeout(300)
        await shot('code-hover', block)
        const sql = page.locator('.thread-code-block').nth(4)
        await sql.scrollIntoViewIfNeeded().catch(() => undefined)
        await shot('code-long-sql', sql)
      })
      await step('path-click', async () => {
        const link = page.locator('.thread-markdown').getByText('ThreadView.tsx:158').first()
        await link.scrollIntoViewIfNeeded()
        await link.hover()
        await page.waitForTimeout(400)
        await shot('path-hover')
        await link.click({ timeout: 2_000 })
        await page.waitForTimeout(800)
        await shot('path-clicked')
      })
      await step('contrast', async () => {
        notes.contrast = await contrast(page, { prose: '.thread-message-assistant .thread-markdown > p', th: '.thread-markdown th', td: '.thread-markdown td', inlineCode: '.thread-markdown p code', code: '.thread-code-block pre', link: '.thread-markdown a', quote: '.thread-markdown blockquote', diagramError: '[data-testid="thread-diagram"] *', katexError: '.katex-error' })
      })
    } finally {
      save()
      await closeQa(launched, notes)
    }
  })
}

// ---------------------------------------------------------------------------------------------------------------------
// J5 · A long conversation: scrolling, jump to latest, find, side chat, /resume, the conversation list.
// ---------------------------------------------------------------------------------------------------------------------

test('QA5 long conversation and the conversation list (dark)', async () => {
  test.setTimeout(300_000)
  const launched = await launchQa('j5-dark', { appearance: 'dark' })
  const { app, page, workspaceRoot } = launched
  const { shot, step, notes, save } = kit(page, 'j5-dark')
  try {
    await layoutAtWidth(app, page, WIDE.w, WIDE.h)
    await openFixtureThread(app, page, workspaceRoot)
    await sendOpeningMessage(app, page)
    await page.locator('.thread-timeline').waitFor()
    await app.evaluate(({ ipcMain, BrowserWindow }, fixtureRoot) => {
      for (const channel of ['side-open', 'side-send', 'side-close', 'command', 'list']) ipcMain.removeHandler(`thread:${channel}`)
      ipcMain.handle('thread:side-open', (_event, threadId: string) => ({ ok: true, side: { sideId: 'side-1', threadId, provider: 'claude', readOnly: true, mode: 'native-fork' } }))
      ipcMain.handle('thread:side-close', () => {})
      ipcMain.handle('thread:side-send', (_event, sideId: string, text: string) => {
        const send = (event: unknown) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send('thread:side-event', { sideId, event }) }
        send({ type: 'message', id: 'sq', role: 'user', text })
        setTimeout(() => { send({ type: 'message', id: 'sa', role: 'assistant', text: 'O módulo de retry usa backoff exponencial com jitter total; veja a Resposta 12.' }); send({ type: 'completed', status: 'completed' }) }, 300)
      })
      ipcMain.handle('thread:command', (_event, _id, text: string) => text.trim().startsWith('/resume') ? { kind: 'panel', surface: 'sessions' } : { kind: 'panel', surface: text.trim().slice(1) })
      const now = Date.now()
      const g = globalThis as Record<string, unknown>
      ipcMain.handle('thread:list', () => {
        const base = { workspaceId: g.e2eWorkspaceId, projectId: 'e2e-project', rootPath: fixtureRoot, provider: 'claude', nativeSessionId: null, pinned: false, createdAt: now }
        const titles = ['Endurecer o cookie de sessão', 'Corrigir teste de retry instável', 'Migrar para workspaces do pnpm', 'Explicar o conciliador de cobrança', 'Adicionar modo escuro nas configurações', 'Atualizar o Electron para 38', 'Investigar vazamento de memória no terminal', 'Escrever as notas da versão 1.6.3', 'Refatorar os cartões de aprovação', 'Perfilar a inicialização a frio com um título muito longo que não cabe na linha']
        const states: Array<Record<string, unknown>> = [
          { status: 'running' }, { status: 'approval' }, { status: 'failed', lastTurnStatus: 'failed' }, { status: 'interrupted', lastTurnStatus: 'interrupted' },
          { status: 'idle', lastTurnStatus: 'completed', background: { running: 2, since: now - 120_000 } }, { status: 'idle', lastTurnStatus: 'completed', unread: true }, { status: 'idle', lastTurnStatus: 'completed', access: 'read-only' }
        ]
        const others = Array.from({ length: 30 }, (_, index) => ({ ...base, id: `h-${index}`, title: titles[index % titles.length] + (index >= titles.length ? ` (${Math.floor(index / titles.length) + 1})` : ''), status: 'idle', lastTurnStatus: 'completed', ...(states[index] ?? {}), pinned: index < 3 || index === 5, provider: index % 3 === 0 ? 'codex' : 'claude', updatedAt: now - (index + 1) * 3_600_000 * (index > 12 ? 30 : 1) }))
        const current = { ...base, id: 'e2e-thread', title: 'Revisão da estratégia de retry', status: 'idle', lastTurnStatus: 'completed', updatedAt: now }
        return [current, ...others]
      })
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('thread:changed', { threadId: 'h-0' })
    }, workspaceRoot)
    const history: unknown[] = []
    for (let turn = 0; turn < 40; turn++) {
      history.push(user(`u${turn}`, turn % 7 === 3 ? `Pergunta ${turn}: ${'como o módulo deve lidar com retries quando a rede cai por muito tempo e a fila continua crescendo? '.repeat(3)}` : `Pergunta ${turn}: como o módulo ${turn} deve tratar retries?`))
      history.push({ type: 'tool', id: `t${turn}`, name: 'Read', state: 'completed', detail: `src/retry/module-${turn}.ts` })
      history.push(answer(`a${turn}`, `Resposta ${turn}. Retries usam backoff exponencial.\n\n- Primeiro ponto sobre retries.\n- Segundo ponto com mais palavras para a linha quebrar.\n\n\`\`\`ts\nconst delay${turn} = Math.min(cap, base * 2 ** attempt) * Math.random()\n\`\`\``))
      history.push(done)
    }
    await apply(app, { status: 'idle', title: 'Revisão da estratégia de retry', events: history }, 1_200)
    await step('bottom', async () => { await page.mouse.move(5, 5); await shot('01-long-bottom') })
    await step('scroll-up-and-latest', async () => {
      const timeline = page.locator('.thread-timeline')
      await timeline.hover()
      for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, -1800); await page.waitForTimeout(250) }
      await shot('02-scrolled-up')
      notes.latestPill = await page.locator('.thread-scroll-end').evaluate(el => ({ text: (el as HTMLElement).innerText, visible: (el as HTMLElement).offsetParent !== null })).catch(() => null)
      await shot('03-latest-pill', page.locator('.thread-scroll-end'))
      await page.locator('.thread-scroll-end').click({ timeout: 3_000 })
      await page.waitForTimeout(700)
      await shot('04-after-latest')
      await timeline.evaluate(el => { el.scrollTop = 0 })
      await page.waitForTimeout(500)
      await shot('05-top')
    })
    await step('find', async () => {
      await page.locator('.thread-timeline').focus()
      await page.keyboard.press('Control+f')
      await page.waitForTimeout(300)
      await page.keyboard.type('Resposta 12')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(500)
      await shot('06-find-match')
      notes.findHighlight = await page.evaluate(() => {
        const registry = (CSS as unknown as { highlights?: Map<string, Set<Range>> }).highlights
        const set = registry?.get('thread-find')
        return set ? [...set].map(range => ({ text: range.toString(), connected: range.startContainer.isConnected, rects: range.getClientRects().length })) : registry ? 'none-registered' : 'no-api'
      })
      notes.findScrollTop = await page.locator('.thread-timeline').evaluate(el => Math.round(el.scrollTop))
      await page.keyboard.press('Enter')
      await page.waitForTimeout(300)
      await shot('07-find-next')
      notes.findScrollTopNext = await page.locator('.thread-timeline').evaluate(el => Math.round(el.scrollTop))
      await page.keyboard.press('Control+a'); await page.keyboard.type('xyzzy')
      await page.waitForTimeout(400)
      await shot('08-find-none')
      notes.findScrollTopNone = await page.locator('.thread-timeline').evaluate(el => Math.round(el.scrollTop))
      await page.keyboard.press('Escape')
    })
    await step('side-chat', async () => {
      await page.locator('.thread-timeline').focus()
      await page.keyboard.press('Control+.')
      await page.waitForTimeout(800)
      await shot('09-side-chat-open')
      const input = page.locator('[data-testid="thread-side-chat-input"] textarea, textarea[data-testid="thread-side-chat-input"], [data-testid="thread-side-chat-input"]').first()
      await input.click(); await page.keyboard.type('Qual resposta falou de jitter?')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(1_000)
      await shot('10-side-chat-answer')
      await page.keyboard.press('Control+.')
    })
    await step('resume', async () => {
      const composer = page.locator('textarea[data-thread-composer="true"]')
      await composer.click(); await composer.fill('/resume')
      await page.waitForTimeout(400)
      await shot('11-resume-typed')
      await composer.press('Enter')
      await page.waitForTimeout(800)
      await shot('12-resume-dialog')
      await page.keyboard.press('Escape')
    })
    await step('sidebar', async () => {
      const sidebar = page.locator('aside').first()
      await shot('13-sidebar', sidebar)
      notes.sidebarRows = await page.locator('[data-ui="sidebar-row"]').evaluateAll(list => list.slice(0, 12).map(el => (el as HTMLElement).innerText.replace(/\s+/g, ' ').slice(0, 100)))
      const tabs = page.locator('aside').first().getByRole('tab')
      notes.sidebarTabs = await tabs.evaluateAll(list => list.map(el => (el.textContent ?? '').trim()))
      for (let index = 0; index < await tabs.count(); index++) {
        await tabs.nth(index).click({ timeout: 2_000 }).catch(() => undefined)
        await page.waitForTimeout(300)
        await shot(`14-sidebar-tab-${index}`, sidebar)
      }
      if (await tabs.count()) await tabs.first().click().catch(() => undefined)
      const filter = page.getByRole('searchbox').first()
      await filter.click(); await filter.fill('retry')
      await page.waitForTimeout(500)
      await shot('15-sidebar-filter', sidebar)
      await filter.fill('nada-casa-isso')
      await page.waitForTimeout(400)
      await shot('16-sidebar-filter-empty', sidebar)
      await filter.fill('')
      const row = page.locator('[data-ui="sidebar-row"]').nth(2)
      await row.hover()
      await page.waitForTimeout(300)
      await shot('17-row-hover', row)
      await row.click({ button: 'right' })
      await page.waitForTimeout(300)
      await shot('18-row-menu')
      await page.keyboard.press('Escape')
      notes.sidebarLayout = await layoutProblems(page, 'aside')
      notes.sidebarContrast = await contrast(page, { title: '[data-ui="row-title"]', meta: '[data-ui="row-meta"]', badge: '[data-ui="sidebar-row"] [class*="badge"], [data-ui="sidebar-row"] [class*="status"]' })
    })
    await step('sidebar-narrow', async () => {
      await layoutAtWidth(app, page, NARROW.w, NARROW.h)
      await page.waitForTimeout(400)
      await shot('19-narrow')
    })
  } finally {
    save()
    await closeQa(launched, notes)
  }
})

// ---------------------------------------------------------------------------------------------------------------------
// J6 · The right side panels.
// ---------------------------------------------------------------------------------------------------------------------

for (const appearance of ['light', 'dark'] as const) {
  test(`QA6 right side panels (${appearance})`, async () => {
    test.setTimeout(300_000)
    const launched = await launchQa(`j6-${appearance}`, { appearance })
    const { app, page, workspaceRoot } = launched
    const { shot, step, notes, save } = kit(page, `j6-${appearance}`)
    try {
      await layoutAtWidth(app, page, WIDE.w, WIDE.h)
      mkdirSync(join(workspaceRoot, 'src', 'auth'), { recursive: true })
      for (const file of ['src/auth/callback.ts', 'src/auth/session.ts', 'package.json']) writeFileSync(join(workspaceRoot, file), '// fixture\nexport const x = 1\n')
      await openFixtureThread(app, page, workspaceRoot)
      await sendOpeningMessage(app, page)
      await page.locator('.thread-timeline').waitFor()
      const T = Date.now()
      const state = agentic(T, 'waiting') as { status: string; events: unknown[]; turns: unknown[]; extra: Record<string, unknown>; title: string }
      state.status = 'approval'
      state.events = [...state.events, approval('p-1', 'Aprovar comando', 'npm run lint -- --fix', 'low', true, T)]
      await apply(app, state)
      await page.mouse.move(5, 5)
      await shot('00-base')
      const header = page.locator('[data-ui="chat-header"]')
      notes.headerButtons = await header.locator('button').evaluateAll(list => list.map(b => `${(b.textContent ?? '').trim()} [${b.getAttribute('aria-label') ?? ''}|${b.getAttribute('title') ?? ''}]`))
      const toggles = header.locator('[data-ui="panel-toggle"], .thread-header-panel')
      const toggleCount = await toggles.count()
      for (let index = 0; index < toggleCount; index++) {
        await step(`toggle-${index}`, async () => {
          const label = await toggles.nth(index).getAttribute('aria-label')
          await toggles.nth(index).click({ timeout: 3_000 })
          await page.waitForTimeout(1_000)
          await page.mouse.move(5, 5)
          await shot(`10-toggle-${index}-${(label ?? 'x').replace(/[^\p{L}\d]+/gu, '_').slice(0, 30)}`)
          notes[`panel-${index}`] = { label, text: await page.locator('[data-ui="aux-pane"]').evaluate(el => (el as HTMLElement).innerText.slice(0, 600)).catch(() => null), layout: await layoutProblems(page, '[data-ui="aux-pane"]') }
          const tabs = page.locator('[data-ui="aux-pane"]').getByRole('tab')
          if (index === 0) {
            notes.auxTabs = await tabs.evaluateAll(list => list.map(el => `${(el.textContent ?? '').trim()} [${el.getAttribute('aria-label') ?? ''}]`))
            for (let tab = 0; tab < await tabs.count(); tab++) {
              await tabs.nth(tab).click({ timeout: 2_000 }).catch(() => undefined)
              await page.waitForTimeout(900)
              await shot(`11-tab-${tab}-${((await tabs.nth(tab).textContent()) ?? 'x').replace(/[^\p{L}\d]+/gu, '_').slice(0, 20)}`)
            }
          }
          await toggles.nth(index).click({ timeout: 3_000 }).catch(() => undefined)
          await page.waitForTimeout(300)
        })
      }
      const menuButton = header.getByRole('button', { name: /^(Mais painéis|More panels)$/ })
      await step('menu-panels', async () => {
        await menuButton.click({ timeout: 3_000 })
        await page.waitForTimeout(300)
        await shot('20-panels-menu')
        const items = await page.locator('[role^="menuitem"]').evaluateAll(list => list.map(el => (el.textContent ?? '').trim()))
        notes.menuPanels = items
        await page.keyboard.press('Escape')
        for (let index = 0; index < items.length; index++) {
          await step(`menu-${index}`, async () => {
            await menuButton.click({ timeout: 3_000 })
            await page.waitForTimeout(250)
            await page.locator('[role^="menuitem"]').nth(index).click({ timeout: 2_000 })
            await page.waitForTimeout(1_200)
            await page.mouse.move(5, 5)
            await shot(`21-menu-${index}-${items[index].replace(/[^\p{L}\d]+/gu, '_').slice(0, 24)}`)
            notes[`menuPanel-${index}`] = { label: items[index], layout: await layoutProblems(page, '[data-ui="aux-pane"]'), text: await page.locator('[data-ui="aux-pane"]').evaluate(el => (el as HTMLElement).innerText.slice(0, 400)).catch(() => null) }
          })
        }
      })
      await step('panel-narrow', async () => {
        await layoutAtWidth(app, page, NARROW.w, NARROW.h)
        await page.waitForTimeout(400)
        if (toggleCount) { await toggles.first().click({ timeout: 3_000 }).catch(() => undefined) }
        await page.waitForTimeout(800)
        await shot('30-panel-narrow')
        await page.keyboard.press('Escape')
        await page.waitForTimeout(300)
        await shot('31-panel-narrow-escaped')
      })
      await step('panel-maximize-resize', async () => {
        await layoutAtWidth(app, page, WIDE.w, WIDE.h)
        if (toggleCount > 1) await toggles.nth(1).click({ timeout: 3_000 }).catch(() => undefined)
        await page.waitForTimeout(800)
        const max = page.locator('[data-ui="aux-pane"]').getByRole('button', { name: /maximi|Maximi|Expandir/i }).first()
        if (await max.count()) { await max.click(); await page.waitForTimeout(500); await shot('32-panel-maximized'); await max.click().catch(() => undefined) }
        const splitter = page.locator('[role="separator"]').last()
        const box = await splitter.boundingBox()
        if (box) {
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
          await page.mouse.down(); await page.mouse.move(box.x - 300, box.y + box.height / 2, { steps: 6 }); await page.mouse.up()
          await page.waitForTimeout(400)
          await shot('33-panel-wider')
        }
      })
    } finally {
      save()
      await closeQa(launched, notes)
    }
  })
}

// ---------------------------------------------------------------------------------------------------------------------
// J7 · The composer.
// ---------------------------------------------------------------------------------------------------------------------

test('QA7 composer: multiline, attachments, @ and /, steer and queue, context meter, switches, focus (light)', async () => {
  test.setTimeout(300_000)
  const launched = await launchQa('j7-light', { appearance: 'light' })
  const { app, page, workspaceRoot } = launched
  const { shot, step, notes, save } = kit(page, 'j7-light')
  try {
    await layoutAtWidth(app, page, WIDE.w, WIDE.h)
    mkdirSync(join(workspaceRoot, 'src', 'auth'), { recursive: true })
    for (const file of ['src/auth/callback.ts', 'src/auth/session.ts', 'README.md', 'package.json']) writeFileSync(join(workspaceRoot, file), '// fixture\n')
    await openFixtureThread(app, page, workspaceRoot)
    await sendOpeningMessage(app, page)
    await page.locator('.thread-timeline').waitFor()
    await app.evaluate(({ ipcMain }) => {
      const g = globalThis as Record<string, unknown>
      g.qaCalls = [] as unknown[]
      for (const channel of ['commands', 'attach', 'steer', 'send']) ipcMain.removeHandler(`thread:${channel}`)
      ipcMain.handle('thread:commands', () => ({ commands: [
        { name: 'compact', description: 'Resumir o contexto da conversa', source: 'claude' }, { name: 'review', description: 'Revisar as mudanças atuais', source: 'claude' },
        { name: 'init', description: 'Criar um CLAUDE.md para este projeto', source: 'claude' }, { name: 'oxe-plan', description: 'Planejar uma mudança no projeto', source: 'claude' }
      ] }))
      let n = 0
      ipcMain.handle('thread:attach', (_event, _id, input: { name: string; mimeType: string; data: ArrayBuffer }) => ({ id: `att-${++n}`, name: input.name, mimeType: input.mimeType, bytes: (input.data as ArrayBuffer)?.byteLength ?? 68 }))
      for (const channel of ['steer', 'send']) ipcMain.handle(`thread:${channel}`, (_event, ...args: unknown[]) => { (g.qaCalls as unknown[]).push([channel, ...args.map(a => typeof a === 'string' ? a.slice(0, 80) : typeof a)]) })
    })
    const T = Date.now()
    const ctx = (pct: number) => ({ model: 'native-model', usedTokens: pct * 2_000, windowTokens: 200_000, percentage: pct, autoCompactAtTokens: 180_000, capturedAt: T, source: 'claude-control', categories: [{ name: 'System prompt', tokens: 12_000, kind: 'used' }, { name: 'Messages', tokens: pct * 2_000 - 12_000, kind: 'used' }, { name: 'Free space', tokens: 200_000 - pct * 2_000, kind: 'free' }] })
    await apply(app, { status: 'idle', events: [user('u1', 'Como as sessões devem ser guardadas?'), answer('a1', 'Num cookie **HttpOnly**.'), done], extra: { contextReport: ctx(66), costReport: { totalUsd: 1.42, turns: 7, lastTurnUsd: 0.18 } } })
    const composer = page.locator('textarea[data-thread-composer="true"]')
    const form = page.locator('[data-ui="composer"]')
    await page.mouse.move(5, 5)
    await shot('01-idle', form)
    notes.controls = await form.locator('button, [role="button"]').evaluateAll(list => list.map(b => `${(b.textContent ?? '').trim()} [${b.getAttribute('aria-label') ?? ''}|${b.getAttribute('title') ?? ''}]`))
    notes.composerBox = await form.evaluate(el => { const cs = getComputedStyle(el); return { radius: cs.borderRadius, border: cs.border, shadow: cs.boxShadow, bg: cs.backgroundColor, h: Math.round(el.getBoundingClientRect().height), w: Math.round(el.getBoundingClientRect().width) } })
    await step('focus-ring', async () => {
      await composer.focus()
      await page.waitForTimeout(200)
      await shot('02-focused', form)
      notes.composerFocused = await form.evaluate(el => { const cs = getComputedStyle(el); return { border: cs.border, shadow: cs.boxShadow, outline: cs.outline } })
      const order: string[] = []
      for (let i = 0; i < 12; i++) {
        await page.keyboard.press('Tab')
        order.push(await page.evaluate(() => { const el = document.activeElement as HTMLElement | null; if (!el) return 'none'; const cs = getComputedStyle(el); return `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}" outline=${cs.outlineStyle}/${cs.outlineWidth}/${cs.outlineColor} shadow=${cs.boxShadow.slice(0, 50)} in-composer=${Boolean(el.closest('[data-ui="composer"]'))}` }))
        await shot(`03-tab-${String(i).padStart(2, '0')}`, form)
      }
      notes.composerTabOrder = order
    })
    await step('multiline', async () => {
      await composer.click()
      for (let line = 1; line <= 16; line++) { await page.keyboard.type(`linha ${line}: manter o id antigo válido por 30 segundos`); if (line < 16) await page.keyboard.press('Shift+Enter') }
      await page.waitForTimeout(300)
      await shot('04-multiline')
      notes.composerHeight = await composer.evaluate(el => ({ client: el.clientHeight, scroll: el.scrollHeight, max: getComputedStyle(el).maxHeight }))
      await composer.fill('')
      await page.waitForTimeout(200)
      await shot('05-after-clear', form)
    })
    await step('slash', async () => {
      await composer.click(); await composer.fill('/')
      await page.waitForTimeout(600)
      await shot('06-slash-menu')
      await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown')
      await page.waitForTimeout(200)
      await shot('07-slash-arrow')
      await composer.fill('/rev')
      await page.waitForTimeout(400)
      await shot('08-slash-filtered')
      await composer.fill('/naoexiste')
      await page.waitForTimeout(400)
      await shot('09-slash-none')
      await composer.fill('')
    })
    await step('mention', async () => {
      await composer.click(); await composer.fill('Olhe @')
      await page.waitForTimeout(800)
      await shot('10-mention-menu')
      await page.keyboard.type('sess')
      await page.waitForTimeout(600)
      await shot('11-mention-filtered')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(300)
      await shot('12-mention-chosen', form)
      notes.mentionValue = await composer.inputValue()
      await composer.fill('')
    })
    await step('attachments', async () => {
      const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
      for (const name of ['captura-de-tela-2026-11-29-às-14.32.11.png', 'diagrama.png', 'erro.png']) {
        await composer.evaluate((el, [data, file]) => {
          const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0))
          const transfer = new DataTransfer(); transfer.items.add(new File([bytes], file, { type: 'image/png' }))
          el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
        }, [png, name] as const)
        await page.waitForTimeout(500)
      }
      await shot('13-attachments', form)
      await shot('14-attachments-window')
      const chip = form.locator('[data-ui="attachment"], [class*="attachment"]').first()
      await chip.hover().catch(() => undefined)
      await page.waitForTimeout(300)
      await shot('15-attachment-hover', form)
      await page.locator('[data-ui="composer"]').evaluate(el => {
        const transfer = new DataTransfer(); transfer.items.add(new File([new Uint8Array(10)], 'arquivo.pdf', { type: 'application/pdf' }))
        for (const type of ['dragenter', 'dragover']) el.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }))
      })
      await page.waitForTimeout(300)
      await shot('16-drag-over')
      await page.locator('[data-ui="composer"]').evaluate(el => {
        const transfer = new DataTransfer(); transfer.items.add(new File([new Uint8Array(10)], 'arquivo.pdf', { type: 'application/pdf' }))
        el.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }))
      })
      await page.waitForTimeout(600)
      await shot('17-drop-unsupported')
    })
    await step('context-meter', async () => {
      for (const pct of [66, 92, 99]) {
        await apply(app, { status: 'idle', events: [user('u1', 'Como as sessões devem ser guardadas?'), answer('a1', 'Num cookie **HttpOnly**.'), done], extra: { contextReport: ctx(pct), costReport: { totalUsd: 1.42, turns: 7, lastTurnUsd: 0.18 } } }, 400)
        await shot(`18-context-${pct}`, form)
      }
      const meter = page.locator('[aria-label*="contexto" i], [title*="contexto" i], [aria-label*="context" i]').first()
      notes.meterLabel = await meter.getAttribute('aria-label').catch(() => null)
      await meter.hover({ timeout: 3_000 })
      await page.waitForTimeout(600)
      await shot('19-context-hover')
    })
    await step('switches', async () => {
      const pickers = form.locator('[data-ui="context-picker"], button[aria-haspopup]')
      notes.switches = await pickers.evaluateAll(list => list.map(el => `${(el.textContent ?? '').trim().slice(0, 30)} [${el.getAttribute('aria-label') ?? ''}]`))
      for (let index = 0; index < Math.min(await pickers.count(), 6); index++) {
        await pickers.nth(index).click({ timeout: 2_000 }).catch(() => undefined)
        await page.waitForTimeout(400)
        await shot(`20-switch-${index}`)
        await page.keyboard.press('Escape')
        await page.waitForTimeout(150)
      }
      for (const [key, label] of [['Control+Shift+I', 'model'], ['Control+Shift+E', 'effort'], ['Control+Shift+M', 'access']] as const) {
        await page.locator('.thread-timeline').focus()
        await page.keyboard.press(key)
        await page.waitForTimeout(500)
        await shot(`21-shortcut-${label}`)
        await page.keyboard.press('Escape')
      }
    })
    await step('steer-queue', async () => {
      await apply(app, { status: 'running', events: [user('u1', 'Endureça o cookie.'), { type: 'tool', id: 'run', name: 'Bash', state: 'running', detail: 'npm test', startedAt: Date.now() - 5_000 }], turns: [{ id: 'r', sequence: 1, status: 'running', startedAt: Date.now() - 6_000, configuration: {} }], extra: { connection: { state: 'connected', attempt: 0, changedAt: Date.now(), lastNativeSignalAt: Date.now() }, contextReport: ctx(66) } })
      await composer.click(); await composer.fill('Adicione também um teste para os 30 segundos de carência.')
      await page.waitForTimeout(300)
      await shot('22-running-draft', form)
      notes.runningControls = await form.locator('button').evaluateAll(list => list.map(b => `${(b.textContent ?? '').trim()} [${b.getAttribute('aria-label') ?? ''}|${b.getAttribute('title') ?? ''}]`))
      const options = page.locator('[data-testid="composer-send-options"]')
      if (await options.count()) { await options.first().click(); await page.waitForTimeout(300); await shot('23-send-options'); await page.keyboard.press('Escape') }
      await composer.press('Enter')
      await page.waitForTimeout(600)
      await shot('24-after-enter-running')
      notes.callsAfterEnter = await app.evaluate(() => (globalThis as Record<string, unknown>).qaCalls)
      await composer.fill('E depois rode o lint.')
      await composer.press('Tab')
      await page.waitForTimeout(400)
      await shot('25-after-tab-queue')
      await apply(app, { status: 'running', events: [user('u1', 'Endureça o cookie.'), { type: 'tool', id: 'run', name: 'Bash', state: 'running', detail: 'npm test', startedAt: Date.now() - 5_000 }, { type: 'queue', id: 'q1', item: { id: 'q1', text: 'E depois rode o lint.', createdAt: Date.now(), state: 'queued' } }], turns: [{ id: 'r', sequence: 1, status: 'running', startedAt: Date.now() - 6_000, configuration: {} }], extra: { queue: [{ id: 'q1', text: 'E depois rode o lint.', createdAt: Date.now() }, { id: 'q2', text: 'E por fim abra um PR com um título bem descritivo que ocupe mais de uma linha no composer estreito.', createdAt: Date.now() }], connection: { state: 'connected', attempt: 0, changedAt: Date.now(), lastNativeSignalAt: Date.now() } } })
      await shot('26-queue-visible')
    })
    await step('narrow', async () => {
      await layoutAtWidth(app, page, NARROW.w, NARROW.h)
      await page.waitForTimeout(400)
      await shot('27-narrow-running')
      await shot('28-narrow-composer', form)
    })
  } finally {
    save()
    await closeQa(launched, notes)
  }
})

// ---------------------------------------------------------------------------------------------------------------------
// J8 · Errors: not signed in, rate limited, usage, an interrupted turn, offline, reconnecting, context full.
// ---------------------------------------------------------------------------------------------------------------------

test('QA8 errors in pt-BR (dark, wide and narrow)', async () => {
  test.setTimeout(240_000)
  const launched = await launchQa('j8-dark', { appearance: 'dark' })
  const { app, page, workspaceRoot } = launched
  const { shot, step, notes, save } = kit(page, 'j8-dark')
  try {
    await layoutAtWidth(app, page, WIDE.w, WIDE.h)
    await openFixtureThread(app, page, workspaceRoot)
    await sendOpeningMessage(app, page)
    await page.locator('.thread-timeline').waitFor()
    const T = Date.now()
    const failure = (code: string, message: string, detail?: string) => ({ type: 'completed', status: 'failed', errorCode: code, failure: { id: `f-${code}`, occurredAt: T, code, message, ...(detail ? { detail } : {}) } })
    const states: Array<[string, Parameters<typeof apply>[1]]> = [
      ['auth', { status: 'failed', events: [user('u1', 'Olá'), { type: 'completed', status: 'failed', errorCode: 'authentication' }], extra: { lastTurnStatus: 'failed' } }],
      ['rate', { status: 'failed', events: [user('u1', 'Continue'), failure('rate-limit', 'The provider is limiting requests.', 'HTTP 429: rate_limit_error')], extra: { lastTurnStatus: 'failed' } }],
      ['usage', { status: 'failed', provider: 'codex', events: [user('u1', 'Continue'), { type: 'completed', status: 'failed', errorCode: 'usage', failure: { id: 'q', occurredAt: T, code: 'usage', message: 'The provider reported an exhausted usage allowance.', providerCode: 'usageLimitExceeded', detail: 'You have hit the session usage limit.', usage: { checkedAt: T, windows: [{ label: 'Codex · Sessão · 5 horas', usedPercent: 100, resetsAt: T + 3_600_000 }, { label: 'Codex · Semanal', usedPercent: 60, resetsAt: T + 86_400_000 }] } } }], extra: { lastTurnStatus: 'failed' } }],
      ['offline', { status: 'failed', events: [user('u1', 'Continue'), failure('network', 'The connection to the provider was lost.', 'ECONNRESET')], extra: { lastTurnStatus: 'failed' } }],
      ['interrupted', { status: 'interrupted', events: [user('u1', 'Refatore o módulo de auth.'), { type: 'tool', id: 'r', name: 'Read', state: 'completed', detail: 'src/auth/session.ts' }, { type: 'tool', id: 'w', name: 'Bash', state: 'completed', detail: 'npm test', interrupted: true }, answer('a1', 'Comecei a ler os helpers de sessão'), { type: 'completed', status: 'interrupted' }], extra: { lastTurnStatus: 'interrupted' } }],
      ['context', { status: 'failed', events: [user('u1', 'Continue'), failure('context', 'The conversation exceeded the model context window.')], extra: { lastTurnStatus: 'failed' } }],
      ['generic', { status: 'failed', events: [user('u1', 'Continue'), failure('unknown', 'Claude Code exited with code 1.', 'Error: ENOENT: no such file or directory, open \'C:\\Users\\dev\\.claude\\settings.json\'\n    at Object.openSync (node:fs:573:18)\n    at readSettings (cli.js:12:4411)')], extra: { lastTurnStatus: 'failed' } }],
      ['reconnecting', { status: 'running', events: [user('u1', 'Continue.'), answer('a1', 'Lendo a configuração…')], turns: [{ id: 'run', sequence: 1, status: 'running', startedAt: T - 20_000, configuration: {} }], extra: { connection: { state: 'reconnecting', attempt: 2, changedAt: T - 5_000, lastNativeSignalAt: T - 30_000 } } }],
      ['silent', { status: 'running', events: [user('u1', 'Rode a suíte toda.'), { type: 'tool', id: 'long', name: 'Bash', state: 'running', detail: 'npm test', startedAt: T - 600_000 }], turns: [{ id: 'run', sequence: 1, status: 'running', startedAt: T - 610_000, configuration: {} }], extra: { connection: { state: 'connected', attempt: 0, changedAt: T - 610_000, lastNativeSignalAt: T - 95_000 } } }]
    ]
    for (const size of [WIDE, NARROW]) {
      await layoutAtWidth(app, page, size.w, size.h)
      for (const [name, state] of states) {
        await step(`${name}-${slugOf(size)}`, async () => {
          await apply(app, state)
          await page.mouse.move(5, 5)
          await shot(`${name}-${slugOf(size)}`)
          if (size.w === WIDE.w) {
            notes[`text-${name}`] = await page.locator('[data-ui="failure-card"], [data-ui="turn"]').last().evaluate(el => (el as HTMLElement).innerText.slice(0, 500)).catch(() => null)
            const card = page.locator('[data-ui="failure-card"]').first()
            if (await card.count()) {
              await shot(`${name}-card`, card)
              const details = card.locator('button, summary').filter({ hasText: /detalhe|details|Mostrar/i }).first()
              if (await details.count()) { await details.click().catch(() => undefined); await page.waitForTimeout(300); await shot(`${name}-card-open`, card) }
            }
          }
        })
      }
    }
    notes.contrast = await contrast(page, { failure: '[data-ui="failure-card"]', live: '[data-ui="live-activity"] strong' })
  } finally {
    save()
    await closeQa(launched, notes)
  }
})

// ---------------------------------------------------------------------------------------------------------------------
// J9 · Quickly: OxeQuery connect, run a query, the grid, a large result.
// ---------------------------------------------------------------------------------------------------------------------

for (const appearance of ['light', 'dark'] as const) {
  test(`QA9 OxeQuery quick pass (${appearance})`, async () => {
    test.setTimeout(200_000)
    const launched = await launchQa(`j9-${appearance}`, { appearance })
    const { app, page, workspaceRoot } = launched
    const { shot, step, notes, save } = kit(page, `j9-${appearance}`)
    try {
      await layoutAtWidth(app, page, WIDE.w, WIDE.h)
      await openDemoWorkspace(page, workspaceRoot)
      await step('connect', async () => {
        await modeButton(page, 'data').click()
        await page.waitForTimeout(800)
        await shot('01-oxequery-home')
        await page.getByRole('button', { name: 'Nova conexão' }).first().click()
        await page.waitForTimeout(400)
        await shot('02-new-connection')
        await page.getByRole('radio', { name: 'De um contêiner em execução' }).click()
        const select = page.getByLabel('Contêiner')
        const option = select.locator('option', { hasText: /^pg-dev\b/ })
        await option.waitFor({ state: 'attached' })
        await select.selectOption(await option.evaluate((el: HTMLOptionElement) => el.value))
        await shot('03-container-picked')
        const form = page.getByRole('dialog')
        if (await form.waitFor({ timeout: 3_000 }).then(() => true, () => false)) await form.getByRole('button', { name: 'Salvar e abrir' }).click()
        await expect(page.getByRole('tab', { name: 'pg-dev', exact: true })).toBeVisible()
        await page.waitForTimeout(800)
        await shot('04-connected')
      })
      const run = async (sql: string, name: string) => {
        const editor = page.locator('.oq-editor .monaco-editor').locator('visible=true').first()
        await editor.click()
        await page.keyboard.press('Control+A')
        await page.keyboard.type(sql, { delay: 5 })
        await page.keyboard.press('Control+Enter')
        await page.waitForTimeout(1_200)
        await shot(name)
      }
      await step('query-users', async () => { await run('SELECT id, name, email FROM users', '05-users') })
      await step('query-docs', async () => { await run('SELECT * FROM docs', '06-json') })
      await step('query-error', async () => { await run('SELEC * FROM users', '07-error') })
      await step('query-big', async () => {
        await run('SELECT * FROM big', '08-big')
        const grid = page.locator('[role="grid"], .oq-grid, [class*="grid"]').first()
        await grid.hover().catch(() => undefined)
        for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, 3000); await page.waitForTimeout(400) }
        await shot('09-big-scrolled')
        notes.gridInfo = await page.locator('body').evaluate(() => [...document.querySelectorAll('[role="status"], [class*="status"], [class*="footer"]')].map(el => (el as HTMLElement).innerText.trim()).filter(Boolean).slice(0, 10))
      })
      await step('narrow', async () => {
        await layoutAtWidth(app, page, NARROW.w, NARROW.h)
        await page.waitForTimeout(500)
        await shot('10-narrow')
      })
    } finally {
      save()
      await closeQa(launched, notes)
    }
  })
}

// ---------------------------------------------------------------------------------------------------------------------
// J10 · Keyboard-only and screen-reader names, contrast in both themes.
// ---------------------------------------------------------------------------------------------------------------------

for (const appearance of ['light', 'dark'] as const) {
  test(`QA10 keyboard only, accessibility names and contrast (${appearance})`, async () => {
    test.setTimeout(240_000)
    const launched = await launchQa(`j10-${appearance}`, { appearance })
    const { app, page, workspaceRoot } = launched
    const { shot, step, notes, save } = kit(page, `j10-${appearance}`)
    try {
      await layoutAtWidth(app, page, WIDE.w, WIDE.h)
      await openFixtureThread(app, page, workspaceRoot)
      await sendOpeningMessage(app, page)
      await page.locator('.thread-timeline').waitFor()
      await apply(app, agentic(Date.now(), 'waiting'))
      await step('aria', async () => {
        writeFileSync(test.info().outputPath(`aria-${appearance}-conversation.yml`), await page.locator('.thread-view').ariaSnapshot())
        writeFileSync(test.info().outputPath(`aria-${appearance}-sidebar.yml`), await page.locator('aside').first().ariaSnapshot())
        notes.unnamedButtons = await page.evaluate(() => [...document.querySelectorAll('button, [role="button"], a[href], [role="tab"], [role="menuitem"]')].filter(el => (el as HTMLElement).offsetParent !== null && !(el.getAttribute('aria-label') || (el.textContent ?? '').trim() || el.getAttribute('title') || el.getAttribute('aria-labelledby'))).map(el => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)}`).slice(0, 30))
        notes.mixedLanguage = await page.evaluate(() => {
          const english = /\b(Background agent|Background command|Running|Completed|Failed|Instructions|Stop|Show|Hide|Copy|Open|Retry|Details|actions?|files?|Thinking|Thought|Worked|Explored)\b/
          return [...document.querySelectorAll('.thread-view *')].filter(el => el.children.length === 0 && (el as HTMLElement).offsetParent !== null && english.test(el.textContent ?? '')).map(el => (el.textContent ?? '').trim().slice(0, 60)).slice(0, 30)
        })
      })
      await step('keyboard-tour', async () => {
        await page.locator('textarea[data-thread-composer="true"]').focus()
        const order: string[] = []
        for (let i = 0; i < 70; i++) {
          await page.keyboard.press('Tab')
          const info = await page.evaluate(() => {
            const el = document.activeElement as HTMLElement | null
            if (!el) return { line: 'none', visible: false }
            const cs = getComputedStyle(el), r = el.getBoundingClientRect()
            const ring = (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || (cs.boxShadow !== 'none' && cs.boxShadow !== '')
            return { line: `${el.tagName.toLowerCase()}${el.getAttribute('role') ? `[${el.getAttribute('role')}]` : ''} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 50)}" @${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)} ring=${ring}`, visible: r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight }
          })
          order.push(`${info.line}${info.visible ? '' : ' OFFSCREEN'}`)
          if (i % 7 === 0) await shot(`01-tab-${String(i).padStart(2, '0')}`)
        }
        notes.tabOrder = order
      })
      await step('escape-and-shortcuts', async () => {
        await page.keyboard.press('Control+/')
        await page.waitForTimeout(500)
        await shot('02-shortcuts')
        await page.keyboard.press('Escape')
        await page.keyboard.press('Control+k')
        await page.waitForTimeout(400)
        await shot('03-palette')
        await page.keyboard.press('Escape')
      })
      await step('contrast', async () => {
        notes.contrast = await contrast(page, {
          prose: '.thread-message-assistant .thread-markdown > p', user: '.thread-message-user', step: '[data-ui="step"]', turnLine: '[data-ui="turn-line"]', reasoning: '[data-ui="reasoning"]',
          live: '[data-ui="live-activity"] strong', liveMeta: '.thread-live-activity-meta span', stopWaiting: '.thread-live-activity-stop', subagentTitle: '[data-ui="subagent-activity"] strong', subagentState: '.thread-subagent-state',
          subagentId: '[data-ui="subagent-activity"] code', placeholder: 'textarea[data-thread-composer="true"]', composerHint: '[data-ui="composer-hint"]', rowTitle: '[data-ui="row-title"]', rowMeta: '[data-ui="row-meta"]',
          chatTitle: '[data-ui="chat-title"]', headerButtons: '[data-ui="chat-header"] button', sidebarTabs: 'aside [role="tab"]', planStep: '[data-ui="plan-card"] li', fileChip: '[data-ui="turn-changes"] *'
        })
      })
      await step('forced-colors', async () => {
        await page.emulateMedia({ forcedColors: 'active' })
        await page.waitForTimeout(400)
        await shot('04-forced-colors')
        await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'reduce' })
      })
    } finally {
      save()
      await closeQa(launched, notes)
    }
  })
}

// ---------------------------------------------------------------------------------------------------------------------
// J2-live (Linux) · a stand-in claude, through the real app: streaming, tools, an approval, a failed command, two
// background agents and a background command that outlive the turn, "Parar de esperar", and the provider follow-up.
// ---------------------------------------------------------------------------------------------------------------------

const STAND_IN = String.raw`#!/usr/bin/env node
const fs = require('fs'), path = require('path'), crypto = require('crypto')
const dir = __dirname, args = process.argv.slice(2)
const log = entry => fs.appendFileSync(path.join(dir, 'stand-in-log.jsonl'), JSON.stringify({ at: Date.now(), ...entry }) + '\n')
const out = value => { process.stdout.write(JSON.stringify(value) + '\n'); if (value.type === 'system' || value.type === 'result') log({ out: value.type + ':' + (value.subtype || '') }) }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
log({ event: 'start', args: args.join(' ').slice(0, 300) })
if (args[0] === '--version' || args[0] === '-v') { process.stdout.write('2.1.0 (Claude Code)\n'); process.exit(0) }
if (args[0] === 'auth' && args[1] === 'status') { process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'stand-in' })); process.exit(0) }
const at = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined }
const session = at('--session-id') || at('--resume') || crypto.randomUUID()
const waiting = new Map()
const tasks = new Map()
let buffer = '', busy = false, stop = false
process.stdin.on('data', data => {
  buffer += data
  for (let i; (i = buffer.indexOf('\n')) >= 0;) { const line = buffer.slice(0, i); buffer = buffer.slice(i + 1); if (line.trim()) handle(JSON.parse(line)) }
})
process.stdin.on('end', () => process.exit(0))
function task(id, status, extra) {
  const t = tasks.get(id); if (!t || t.done) return
  if (status !== 'running') t.done = true
  out(Object.assign({ type: 'system', subtype: status === 'running' ? 'task_progress' : 'task_notification', session_id: session, task_id: id, task_type: t.type, description: t.description, status }, extra || {}))
}
function handle(message) {
  if (message.type === 'control_request') {
    const sub = message.request && message.request.subtype
    log({ control: sub })
    if (sub === 'interrupt') stop = true
    const response = sub === 'initialize' ? { commands: [], models: [{ value: 'default', displayName: 'Default' }] } : {}
    out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } })
    if (sub === 'stop_task') setTimeout(() => task(message.request.task_id, 'stopped', { summary: 'Stopped by the user' }), 300)
    return
  }
  if (message.type === 'control_response') {
    const response = message.response || {}, resolve = waiting.get(response.request_id)
    if (resolve) { waiting.delete(response.request_id); resolve(response) }
    return
  }
  if (message.type === 'user' && !busy) { busy = true; turn().catch(e => log({ error: String(e) })).finally(() => { busy = false }) }
}
async function stream(text, chunk, delay, index) {
  out({ type: 'stream_event', session_id: session, event: { type: 'content_block_start', index, content_block: { type: 'text', text: '' } } })
  for (let i = 0; i < text.length && !stop; i += chunk) { out({ type: 'stream_event', session_id: session, event: { type: 'content_block_delta', index, delta: { type: 'text_delta', text: text.slice(i, i + chunk) } } }); await sleep(delay) }
  out({ type: 'stream_event', session_id: session, event: { type: 'content_block_stop', index } })
}
async function message(text, tools) {
  const id = 'msg_' + crypto.randomBytes(6).toString('hex')
  out({ type: 'stream_event', session_id: session, event: { type: 'message_start', message: { id, role: 'assistant', content: [] } } })
  if (text) await stream(text, 7, 45, 0)
  out({ type: 'assistant', session_id: session, message: { id, role: 'assistant', content: [...(text ? [{ type: 'text', text }] : []), ...tools] } })
}
async function tool(name, input, result, isError) {
  const id = 'toolu_' + crypto.randomBytes(6).toString('hex')
  await message('', [{ type: 'tool_use', id, name, input }])
  await sleep(350)
  out({ type: 'user', session_id: session, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: result, ...(isError ? { is_error: true } : {}) }] } })
  return id
}
async function ask(name, input) {
  const ask = 'stand-in-' + crypto.randomUUID()
  const answered = new Promise(resolve => waiting.set(ask, resolve))
  out({ type: 'control_request', request_id: ask, request: { subtype: 'can_use_tool', tool_name: name, input, tool_use_id: 'toolu_' + crypto.randomBytes(8).toString('hex') } })
  const response = await answered
  log({ event: 'answer', behavior: (response.response && response.response.behavior) || response.subtype })
}
function count() { const file = path.join(dir, 'turns'); const n = existsSyncSafe(file) ? Number(fs.readFileSync(file, 'utf8')) + 1 : 1; fs.writeFileSync(file, String(n)); return n }
function existsSyncSafe(file) { try { fs.accessSync(file); return true } catch { return false } }
async function turn() {
  stop = false
  const n = count()
  const scenario = JSON.parse(fs.readFileSync(path.join(dir, 'scenario.json'), 'utf8'))
  out({ type: 'system', subtype: 'init', session_id: session, cwd: process.cwd(), tools: [], mcp_servers: [], model: 'stand-in', claude_code_version: '2.1.0' })
  if (n >= 2) {
    await message(scenario.long, [])
    if (stop) { out({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: session, total_cost_usd: 0, usage: { input_tokens: 10, output_tokens: 10 } }); return }
    out({ type: 'result', subtype: 'success', is_error: false, result: scenario.long, session_id: session, total_cost_usd: 0, usage: { input_tokens: 1200, output_tokens: 800 } })
    return
  }
  const id = 'msg_' + crypto.randomBytes(6).toString('hex')
  out({ type: 'stream_event', session_id: session, event: { type: 'message_start', message: { id, role: 'assistant', content: [] } } })
  out({ type: 'stream_event', session_id: session, event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } })
  for (const word of scenario.thinking.split(' ')) { out({ type: 'stream_event', session_id: session, event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: word + ' ' } } }); await sleep(60) }
  out({ type: 'stream_event', session_id: session, event: { type: 'content_block_stop', index: 0 } })
  await stream(scenario.first, 7, 45, 1)
  out({ type: 'assistant', session_id: session, message: { id, role: 'assistant', content: [{ type: 'thinking', thinking: scenario.thinking }, { type: 'text', text: scenario.first }] } })
  await tool('Read', { file_path: path.join(process.cwd(), 'README.md') }, '# demo repo')
  await tool('Grep', { pattern: 'res.cookie', path: process.cwd() }, 'src/auth/callback.ts:12: res.cookie("sid", id)')
  for (const [agentId, description] of [['a42b54b6b3f5c5c90', 'Analyze T3 Code repo'], ['a3bfb7a0958fbd021', 'Analyze OXESpace repo']]) {
    const use = await tool('Agent', { description, prompt: 'Analise o repositório: estrelas, releases, issues abertas e atividade dos últimos 90 dias.', subagent_type: 'general-purpose', run_in_background: true }, 'Async agent launched successfully. agentId: ' + agentId)
    tasks.set(agentId, { type: 'local_agent', description })
    out({ type: 'system', subtype: 'task_started', session_id: session, task_id: agentId, tool_use_id: use, task_type: 'local_agent', description })
  }
  const dev = await tool('Bash', { command: 'npm run dev', description: 'Start the dev server', run_in_background: true }, 'Command running in background with ID: b7c1e9a2f')
  tasks.set('b7c1e9a2f', { type: 'local_bash', description: 'npm run dev' })
  out({ type: 'system', subtype: 'task_started', session_id: session, task_id: 'b7c1e9a2f', tool_use_id: dev, task_type: 'local_bash', description: 'npm run dev' })
  await ask('Bash', { command: 'npm test -- auth', description: 'Run the auth tests' })
  await tool('Bash', { command: 'npm test -- auth', description: 'Run the auth tests' }, 'FAIL tests/auth.test.ts\n  rotates the session id on sign-in\n    expected a new id, received the old one\nTests: 1 failed, 11 passed, 12 total', true)
  await tool('Edit', { file_path: path.join(process.cwd(), 'README.md'), old_string: '# demo repo', new_string: '# demo repo\n\nSessões usam cookie HttpOnly.' }, 'The file README.md has been updated.')
  await message(scenario.second, [])
  out({ type: 'result', subtype: 'success', is_error: false, result: scenario.second, session_id: session, total_cost_usd: 0, usage: { input_tokens: 1200, output_tokens: 800 } })
  await sleep(4000)
  task('a42b54b6b3f5c5c90', 'running')
  await sleep(4000)
  task('b7c1e9a2f', 'failed', { summary: 'npm run dev exited with code 1: EADDRINUSE :5173' })
  await sleep(4000)
  task('a42b54b6b3f5c5c90', 'completed', { summary: scenario.summary })
  await sleep(500)
  await message(scenario.followup, [])
  out({ type: 'result', subtype: 'success', is_error: false, result: scenario.followup, session_id: session, total_cost_usd: 0, usage: { input_tokens: 100, output_tokens: 80 } })
}
`

test('QA2-live (Linux): stand-in claude with background agents and a background command through the real app', async () => {
  test.skip(process.platform === 'win32', 'the stand-in agent is a script; on Windows the app launches only a native .exe')
  test.setTimeout(360_000)
  const profile = realProfile('qa-chat', { OXESPACE_LOCALE: 'pt-BR' })
  const bin = join(profile.root, 'bin'); mkdirSync(bin, { recursive: true })
  const standIn = join(bin, 'claude'); writeFileSync(standIn, STAND_IN); chmodSync(standIn, 0o755)
  writeFileSync(join(bin, 'scenario.json'), JSON.stringify({
    thinking: 'A pessoa quer uma avaliação comparando os dois repositórios. Disparo dois agentes em segundo plano, subo o servidor de dev e rodo os testes enquanto isso.',
    first: 'Vou analisar os dois repositórios **em paralelo** com agentes em segundo plano, e enquanto isso subo o servidor de dev e rodo os testes de autenticação.',
    second: 'Enquanto os dois levantamentos rodam, os testes mostraram **uma falha**: a rotação mantém o id antigo. Eu aviso quando os agentes terminarem.',
    summary: '## T3 Code\n\n- 4.812 estrelas, 311 forks\n- Release há 6 dias\n- 42 issues abertas',
    followup: 'O levantamento do **T3 Code** terminou: 4.812 estrelas e release há 6 dias. O servidor de dev caiu (porta 5173 em uso). O levantamento do OXESpace continua rodando.',
    long: 'Resposta longa que vai ser interrompida. ' + 'Cada frase acrescenta mais um pedaço de explicação sobre o cookie de sessão e a rotação do id. '.repeat(60)
  }))
  writeFileSync(join(profile.repo, 'README.md'), '# demo repo\n')
  profile.env.PATH = `${bin}${delimiter}${profile.env.PATH ?? process.env.PATH ?? ''}`
  const logFile = join(bin, 'stand-in-log.jsonl')
  const app = await electron.launch({ args: [join(process.cwd(), 'e2e', 'electron-main.cjs')], env: profile.env })
  const page = await app.firstWindow()
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message.slice(0, 300)))
  await page.getByTestId('btn-new-workspace').first().waitFor({ timeout: 30_000 })
  let stopRecording: () => Promise<number> = async () => 0
  const { shot, step, notes, save } = kit(page, 'live')
  const oxe = <T>(path: string, ...args: unknown[]) => page.evaluate(([p, a]) => {
    const [group, fn] = (p as string).split('.')
    const api = (window as unknown as { oxe: Record<string, Record<string, (...x: unknown[]) => Promise<unknown>>> }).oxe
    return api[group][fn](...(a as unknown[]))
  }, [path, args] as const) as Promise<T>
  try {
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = (() => new Promise(() => undefined)) as typeof dialog.showMessageBox
      dialog.showMessageBoxSync = (() => 0) as typeof dialog.showMessageBoxSync
    })
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setSize(1440, 900) })
    await page.evaluate(() => localStorage.setItem('oxe-settings', JSON.stringify({ state: { appearance: 'dark', notificationsEnabled: true, visitedWorkspacesCap: 5 }, version: 3 })))
    await page.reload(); await page.waitForLoadState('load')
    stopRecording = await startRecording(page, test.info().outputPath('frames-live'))
    const root = realpathSync.native(profile.repo)
    await oxe('thread.addProject', root)
    notes.access = await oxe('thread.setNewConversationAccess', 'workspace-write')
    await page.locator('button[data-app-mode="thread"]').first().click()
    await page.waitForTimeout(1_500)
    await shot('01-thread-mode')
    await step('new-conversation', async () => {
      await page.getByRole('button', { name: /^(New conversation|Nova conversa)/ }).first().click({ timeout: 5_000 })
      await page.locator('[data-ui="new-conversation-title"]').waitFor({ timeout: 10_000 })
      await shot('02-new-conversation')
    })
    const composer = page.locator('[data-ui="composer"] textarea').first()
    await composer.fill('Faça uma avaliação completa em relação ao t3 code e ao oxespace.')
    await composer.press('Enter')
    for (let frame = 0; frame < 40; frame++) {
      await page.waitForTimeout(500)
      await shot(`03-frame-${String(frame).padStart(2, '0')}`)
      if (await page.locator('[data-ui="request-card"]').count()) break
    }
    await step('approval', async () => {
      await page.locator('[data-ui="request-card"]').first().waitFor({ timeout: 30_000 })
      await page.waitForTimeout(400)
      await shot('04-approval')
      const allow = page.locator('[data-ui="request-card"]').getByRole('button', { name: /^(Permitir|Allow|Aprovar|Approve|Executar|Run)/i }).first()
      await allow.click({ timeout: 5_000 })
    })
    for (let frame = 0; frame < 30; frame++) {
      await page.waitForTimeout(600)
      await page.locator('.thread-timeline').evaluate(el => { el.scrollTop = el.scrollHeight }).catch(() => undefined)
      await shot(`05-after-approval-${String(frame).padStart(2, '0')}`)
      if (frame === 6) notes.timelineBeforeFollowup = await page.locator('.thread-timeline').evaluate(el => (el as HTMLElement).innerText.slice(0, 3000)).catch(() => null)
      if (frame === 8) notes.cardsWhileWaiting = await page.locator('[data-ui="subagent-activity"]').evaluateAll(list => list.map(el => (el as HTMLElement).innerText.replace(/\s+/g, ' ').slice(0, 200)))
      if (frame === 8) notes.liveWhileWaiting = await page.locator('[data-ui="live-activity"]').evaluate(el => (el as HTMLElement).innerText).catch(() => null)
    }
    await step('stop-waiting', async () => {
      const button = page.locator('.thread-live-activity-stop')
      notes.stopWaitingVisible = await button.count()
      if (await button.count()) {
        await shot('06-before-stop-waiting')
        await button.click({ timeout: 3_000 })
        for (let frame = 0; frame < 6; frame++) { await page.waitForTimeout(500); await shot(`07-after-stop-${frame}`) }
      }
    })
    await step('final-views', async () => {
      await page.locator('.thread-timeline').evaluate(el => { el.scrollTop = el.scrollHeight })
      await shot('08-final-bottom')
      await page.locator('.thread-timeline').evaluate(el => { el.scrollTop = el.scrollHeight * 0.4 })
      await page.waitForTimeout(300)
      await shot('09-final-mid')
      notes.finalCards = await page.locator('[data-ui="subagent-activity"]').evaluateAll(list => list.map(el => (el as HTMLElement).innerText.replace(/\s+/g, ' ').slice(0, 300)))
      notes.timelineText = await page.locator('.thread-timeline').evaluate(el => (el as HTMLElement).innerText.slice(0, 3000))
      await openFold(page, 'live-final')
      await page.waitForTimeout(400)
      await shot('09b-final-fold-open')
      await page.locator('.thread-timeline').hover()
      await page.mouse.wheel(0, -900)
      await page.waitForTimeout(400)
      await shot('09c-final-fold-open-up')
      notes.timelineAfterFold = await page.locator('.thread-timeline').evaluate(el => (el as HTMLElement).innerText.slice(0, 4000))
    })
    await step('second-turn-stop', async () => {
      await composer.fill('Explique a rotação em detalhes.')
      await composer.press('Enter')
      for (let frame = 0; frame < 8; frame++) { await page.waitForTimeout(400); await shot(`10-long-${frame}`) }
      const stop = page.locator('[data-ui="composer"]').getByRole('button', { name: /^(Stop turn|Parar o turno|Parar)/ }).first()
      await stop.click({ timeout: 5_000 })
      for (let frame = 0; frame < 6; frame++) { await page.waitForTimeout(500); await shot(`11-after-stop-${frame}`) }
    })
    notes.pageErrors = errors
    notes.standIn = existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).slice(-40) : []
  } finally {
    notes.videoFrames = await stopRecording()
    save()
    await quitReal(app)
  }
})
