import { test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { launchApp, layoutAtWidth, openDemoWorkspace } from '../helpers/launch'
import { installThreadFixtures, registerThreadProject, sendOpeningMessage } from '../helpers/thread-fixtures'
import { modeButton } from '../helpers/modes'
import { launchReal, quitReal, realProfile } from './real-app'

/**
 * UX benchmark of OxeChat (OXESpace 1.6.3) against Claude Desktop, Antigravity, VS Code Copilot Chat and Codex.
 * An evaluation, not a gate: every step is soft, so a missing selector costs one shot, never the run. Every
 * screenshot, measurement (typography, contrast, focus order, accessibility tree) and step error lands in the test's
 * output folder (test-results/), which the manual-ops acceptance job uploads. No provider is ever called: the
 * conversations are the e2e fixtures (OXESPACE_E2E_MOCK_NATIVE) and, on Linux, a stand-in `claude` on PATH.
 * This spec lives on the oxechat-ux-benchmark branch only and never goes to main.
 */

const NOW = Date.UTC(2026, 9, 14, 12, 0, 0)
const WIDE = { w: 1440, h: 900 }
const NARROW = { w: 900, h: 700 }

type Notes = { errors: string[]; [key: string]: unknown }

function kit(page: Page, slug: string) {
  let counter = 0
  const notes: Notes = { errors: [] }
  const shot = async (name: string, locator?: Locator) => {
    const file = test.info().outputPath(`${slug}-${String(++counter).padStart(3, '0')}-${name}.png`)
    try {
      if (locator) await locator.first().screenshot({ path: file, timeout: 5_000, animations: 'disabled' })
      else await page.screenshot({ path: file, animations: 'disabled' })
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

async function apply(app: ElectronApplication, state: { status: string; title?: string; provider?: string; events: unknown[]; extra?: Record<string, unknown>; turns?: unknown[] }): Promise<void> {
  await app.evaluate((_context, payload) => { (globalThis as unknown as Record<string, (s: unknown) => void>).applyThreadState(payload) }, { title: 'Harden the session cookie', provider: 'claude', ...state })
  await new Promise(resolve => setTimeout(resolve, 700))
}

const user = (id: string, text: string) => ({ type: 'message', id, role: 'user', text })
const answer = (id: string, text: string) => ({ type: 'message', id, role: 'assistant', text })
const done = { type: 'completed', status: 'completed' }

const LONG_PARAGRAPH = 'Session cookies are the boundary between a signed-in person and everyone else, so the callback that issues them deserves the same care as the password check itself. The current code sets the cookie before the provider callback is verified, which means a forged state parameter can still leave a valid-looking session behind; moving the verification first closes that gap without changing the cookie name, so sessions that are already open keep working after the deploy.'

const MARKDOWN = [
  '# Session hardening plan',
  '',
  LONG_PARAGRAPH,
  '',
  '## What changes',
  '',
  'The change touches three files. Open `src/auth/callback.ts` first, then `src/auth/session.ts:42`, and read [the OWASP session guide](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).',
  '',
  '1. Verify the `state` parameter before anything else.',
  '2. Rotate the session id on sign-in.',
  '   - Keep the old id valid for **30 seconds** to avoid races.',
  '   - Log the rotation with the request id.',
  '3. Set `HttpOnly`, `Secure` and `SameSite=Lax`.',
  '',
  '- [x] Read the callback',
  '- [ ] Add the rotation test',
  '',
  '### Code',
  '',
  '```ts',
  'export function issueSession(res: Response, id: string): void {',
  '  const rotated = rotate(id)',
  '  res.cookie("sid", rotated, { httpOnly: true, sameSite: "lax", secure: true, maxAge: 86_400_000 })',
  '}',
  '```',
  '',
  '```python',
  'def rotate(session_id: str) -> str:',
  '    """Return a fresh id and remember the old one for 30 s."""',
  '    fresh = secrets.token_urlsafe(32)',
  '    grace[session_id] = (fresh, time.monotonic() + 30)',
  '    return fresh',
  '```',
  '',
  '```bash',
  'npm test -- auth --reporter=dot',
  '```',
  '',
  '| File | Added | Removed | Risk |',
  '| --- | ---: | ---: | --- |',
  '| src/auth/callback.ts | 6 | 2 | low |',
  '| src/auth/session.ts | 7 | 0 | medium |',
  '| tests/auth.test.ts | 8 | 0 | none |',
  '',
  '> A quote: the cookie keeps its name, so open sessions survive the deploy.',
  '',
  '> [!WARNING]',
  '> One auth test still fails: the rotation keeps the old id.',
  '',
  '### Diagram',
  '',
  '```mermaid',
  'sequenceDiagram',
  '  Browser->>Callback: GET /auth/callback?state=…',
  '  Callback->>Provider: verify state',
  '  Callback->>Browser: Set-Cookie sid (rotated)',
  '```',
  '',
  'The expected collision probability is $p = 1 - e^{-n^2/2N}$, and for the whole fleet:',
  '',
  '$$',
  'P(\\text{collision}) \\approx \\frac{n^2}{2 \\cdot 2^{256}}',
  '$$',
  '',
  'That is all for now.'
].join('\n')

function agenticEvents(): unknown[] {
  return [
    user('u0', 'Where is the session cookie set?'),
    answer('a0', 'In the auth callback, `src/auth/callback.ts`.'),
    done,
    user('u1', 'Find where the session cookie is set and harden it, then run the tests.'),
    { type: 'reasoning', id: 'r1', text: 'The cookie is set in the auth callback. Read the session helpers before changing it, then run the auth tests.', startedAt: NOW - 60_000, completedAt: NOW - 48_000 },
    ...([['Read', 'README.md'], ['Grep', 'res.cookie'], ['Glob', 'src/auth/**/*.ts'], ['Read', 'src/auth/callback.ts'], ['Read', 'src/auth/session.ts']] as const).map(([name, detail], index) => ({
      type: 'tool', id: `x-${index}`, name, state: 'completed', detail, startedAt: NOW - 47_000 + index * 1_000, completedAt: NOW - 46_500 + index * 1_000
    })),
    { type: 'plan', id: 'plan', steps: [
      { label: 'Set HttpOnly and SameSite on the session cookie', status: 'completed' },
      { label: 'Rotate the session id on sign-in', status: 'completed' },
      { label: 'Run the auth tests', status: 'inProgress' }
    ] },
    ...['src/auth/callback.ts', 'src/auth/session.ts', 'tests/auth.test.ts'].map((path, index) => ({
      type: 'tool', id: `f-${index}`, name: 'fileChange', state: 'completed', detail: path,
      files: [{ path, kind: index === 2 ? 'add' : 'update', state: 'completed', source: 'native-patch', artifactId: `art-${index}`, additions: 6 + index, deletions: index ? 0 : 2 }]
    })),
    { type: 'tool', id: 'ok', name: 'Bash', state: 'completed', detail: 'npm run typecheck', output: 'TypeScript checks passed', exitCode: 0, startedAt: NOW - 30_000, completedAt: NOW - 22_000 },
    { type: 'tool', id: 'bad', name: 'Bash', state: 'failed', detail: 'npm test -- auth', output: 'FAIL tests/auth.test.ts\n  rotates the session id on sign-in\n    expected a new id, received the old one\nTests: 1 failed, 11 passed, 12 total', exitCode: 1, startedAt: NOW - 20_000, completedAt: NOW - 12_000 },
    answer('a1', 'The cookie is now **HttpOnly** and **SameSite=Lax**, and sign-in rotates its id. One test still fails: the rotation keeps the old id.'),
    done
  ]
}

const agenticTurns = [{ id: 't1', sequence: 1, status: 'completed', startedAt: NOW - 61_000, completedAt: NOW - 10_000, configuration: {} }]

function approval(id: string, title: string, command: string, risk: string, offered = true): unknown {
  return { type: 'request', id, request: {
    id, nativeId: id, nativeMethod: 'item/commandExecution/requestApproval', kind: 'approval', title, detail: command, command, cwd: 'C:\\work\\repo',
    reason: 'Verify the change before finishing', generation: 1, createdAt: NOW, state: 'pending', availableDecisions: ['accept', 'decline'],
    impact: { why: 'Verify the change before finishing.', where: 'repo', whereSub: 'main', affects: { count: 1, unit: 'resources' }, reversible: risk !== 'high', undoHow: 'checkpoint', risk, kind: 'command', text: command, lang: 'shell' },
    alwaysAllow: offered ? { offered: true, rule: { provider: 'claude', text: `Bash(${command})`, scope: 'project' }, runsProjectCode: true, definedIn: 'package.json' } : { offered: false, reasonKind: 'destructive' }
  } }
}

const PLAN_TEXT = '# Plan: harden the session cookie\n\n## 1. Verify state first\nMove the state check above the cookie write in `src/auth/callback.ts`.\n\n## 2. Rotate on sign-in\nAdd `rotate()` to `src/auth/session.ts` and call it from the callback.\n\n## 3. Tests\nAdd `tests/auth.test.ts` with the rotation case and run `npm test -- auth`.'

function planReview(): unknown {
  return { type: 'request', id: 'plan-1', request: {
    id: 'plan-1', nativeId: 'plan-1', nativeMethod: 'can_use_tool:ExitPlanMode', toolName: 'ExitPlanMode', kind: 'approval', title: 'Approve plan',
    detail: JSON.stringify({ plan: PLAN_TEXT }), generation: 1, createdAt: NOW, state: 'pending', availableDecisions: ['accept', 'decline']
  } }
}

const question = { type: 'request', id: 'q-1', request: {
  id: 'q-1', nativeId: 'q-1', nativeMethod: 'can_use_tool:AskUserQuestion', kind: 'question', title: 'Claude needs your input', generation: 1, createdAt: NOW, state: 'pending',
  questions: [
    { id: 'rollout', question: 'Which rollout?', options: [{ label: 'Staged', description: 'Ship to 10% first, then widen.' }, { label: 'Immediate', description: 'Ship to everyone at once.' }] },
    { id: 'validation', question: 'Which validation?', options: [{ label: 'Pilot' }, { label: 'Full rollout' }] }
  ]
} }

const failure = (code: string, message: string, detail?: string) => ({ type: 'completed', status: 'failed', errorCode: code, failure: { id: `f-${code}`, occurredAt: NOW, code, message, ...(detail ? { detail } : {}) } })

/** Typography of the conversation, as rendered: computed style, the platform font actually used (CDP), the measure. */
async function measureTypography(page: Page): Promise<unknown> {
  const css = await page.evaluate(() => {
    const out: Record<string, unknown> = {}
    const bgOf = (el: Element | null): string => {
      for (let node = el; node; node = node.parentElement) { const bg = getComputedStyle(node).backgroundColor; if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg }
      return getComputedStyle(document.body).backgroundColor
    }
    const describe = (selector: string) => {
      const el = document.querySelector<HTMLElement>(selector)
      if (!el) return null
      const cs = getComputedStyle(el), r = el.getBoundingClientRect()
      return { family: cs.fontFamily.slice(0, 120), size: cs.fontSize, lineHeight: cs.lineHeight, weight: cs.fontWeight, letterSpacing: cs.letterSpacing, color: cs.color, background: bgOf(el),
        width: Math.round(r.width), maxWidth: cs.maxWidth, marginTop: cs.marginTop, marginBottom: cs.marginBottom, padding: cs.padding, radius: cs.borderRadius, border: cs.border.slice(0, 60),
        features: cs.fontFeatureSettings, optical: (cs as unknown as Record<string, string>).fontOpticalSizing, smoothing: (cs as unknown as Record<string, string>).webkitFontSmoothing, rendering: cs.textRendering }
    }
    const selectors: Record<string, string> = {
      body: 'body',
      prose: '.thread-message-assistant .thread-markdown > p',
      h1: '.thread-message-assistant .thread-markdown h1',
      h2: '.thread-message-assistant .thread-markdown h2',
      h3: '.thread-message-assistant .thread-markdown h3',
      li: '.thread-message-assistant .thread-markdown li',
      strong: '.thread-message-assistant .thread-markdown strong',
      inlineCode: '.thread-message-assistant .thread-markdown p code, .thread-message-assistant .thread-markdown li code',
      codeBlock: '.thread-code-block pre',
      codeMeta: '.thread-code-block .thread-code-meta',
      table: '.thread-markdown table td',
      quote: '.thread-markdown blockquote',
      userMessage: '.thread-message-user',
      userText: '.thread-message-user .thread-markdown, .thread-message-user p, .thread-message-user .thread-long-prompt-preview',
      agentLabel: '.thread-agent-label',
      column: '[data-ui="chat-column"]',
      timeline: '.thread-timeline',
      composer: 'textarea[data-thread-composer="true"]',
      composerForm: '[data-ui="composer"]',
      sidebarTitle: '[data-ui="sidebar-row"] [data-ui="row-title"]',
      sidebarMeta: '[data-ui="sidebar-row"] [data-ui="row-meta"]',
      sidebarRow: '[data-ui="sidebar-row"]',
      chatTitle: '[data-ui="chat-title"]',
      step: '[data-ui="step"]',
      turnLine: '[data-ui="turn-line"]'
    }
    for (const [key, selector] of Object.entries(selectors)) out[key] = describe(selector)
    // Characters per line of the long paragraph: the rendered lines, from the text's client rects.
    const p = [...document.querySelectorAll<HTMLElement>('.thread-message-assistant .thread-markdown > p')].sort((a, b) => (b.textContent?.length ?? 0) - (a.textContent?.length ?? 0))[0]
    if (p) {
      const range = document.createRange(); range.selectNodeContents(p)
      const tops = new Set([...range.getClientRects()].map(rect => Math.round(rect.top)))
      const lines = Math.max(1, tops.size)
      out.measure = { chars: p.textContent?.length ?? 0, lines, charsPerLine: Math.round((p.textContent?.length ?? 0) / Math.max(1, lines - 0.5)), width: Math.round(p.getBoundingClientRect().width) }
    }
    out.fonts = [...document.fonts].map(face => `${face.family} ${face.weight} ${face.style} ${face.status}`)
    out.fontsCheck = { inter: document.fonts.check('14px "Inter Variable"'), plex: document.fonts.check('13px "IBM Plex Mono"') }
    out.viewport = { inner: `${window.innerWidth}x${window.innerHeight}`, dpr: window.devicePixelRatio }
    out.rootVars = Object.fromEntries(['--font-ui', '--font-mono', '--fs-sm', '--fs-md', '--leading-normal', '--measure-prose', '--measure-chat', '--thread-reader-font-size', '--thread-editorial-max'].map(name => [name, getComputedStyle(document.querySelector('.thread-view') ?? document.documentElement).getPropertyValue(name).trim().slice(0, 140)]))
    return out
  })
  // The face Chromium really drew each sample with (Inter vs a fallback), from the DevTools protocol.
  const platform: Record<string, unknown> = {}
  try {
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('DOM.enable'); await cdp.send('CSS.enable')
    const { root } = await cdp.send('DOM.getDocument', { depth: -1 }) as { root: { nodeId: number } }
    for (const [key, selector] of Object.entries({ prose: '.thread-message-assistant .thread-markdown > p', codeBlock: '.thread-code-block pre', inlineCode: '.thread-markdown p code', composer: 'textarea[data-thread-composer="true"]', sidebarTitle: '[data-ui="row-title"]', heading: '.thread-markdown h2' })) {
      try {
        const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector }) as { nodeId: number }
        if (!nodeId) { platform[key] = null; continue }
        platform[key] = ((await cdp.send('CSS.getPlatformFontsForNode', { nodeId })) as { fonts: unknown[] }).fonts
      } catch (error) { platform[key] = `error ${String(error).slice(0, 120)}` }
    }
    await cdp.detach()
  } catch (error) { platform.error = String(error).slice(0, 200) }
  return { css, platform }
}

/** WCAG contrast of the conversation's text against what is behind it. */
async function measureContrast(page: Page): Promise<unknown> {
  return page.evaluate(() => {
    const parse = (value: string): number[] => (value.match(/[\d.]+/g) ?? ['0', '0', '0', '1']).map(Number)
    const lum = ([r, g, b]: number[]) => { const c = [r, g, b].map(v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] }
    const bgOf = (el: Element | null): string => {
      for (let node = el; node; node = node.parentElement) { const bg = getComputedStyle(node).backgroundColor; const [, , , a = 1] = parse(bg); if (bg && a > 0.5 && bg !== 'transparent') return bg }
      return getComputedStyle(document.body).backgroundColor
    }
    const ratio = (fg: string, bg: string) => { const a = lum(parse(fg)), b = lum(parse(bg)); return Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100 }
    const out: Record<string, unknown> = {}
    const items: Record<string, string> = {
      prose: '.thread-message-assistant .thread-markdown > p', user: '.thread-message-user', inlineCode: '.thread-markdown p code', code: '.thread-code-block pre',
      codeMeta: '.thread-code-meta', agentLabel: '.thread-agent-label', step: '[data-ui="step"]', turnLine: '[data-ui="turn-line"]', reasoning: '[data-ui="reasoning"]',
      composerHint: '[data-ui="composer-hint"]', rowTitle: '[data-ui="row-title"]', rowMeta: '[data-ui="row-meta"]', chatTitle: '[data-ui="chat-title"]', link: '.thread-markdown a',
      tableHead: '.thread-markdown th', quote: '.thread-markdown blockquote', requestCard: '[data-ui="request-card"]', failure: '[data-ui="failure-card"]', liveActivity: '[data-ui="live-activity"]'
    }
    for (const [key, selector] of Object.entries(items)) {
      const el = document.querySelector(selector)
      if (!el) { out[key] = null; continue }
      const fg = getComputedStyle(el).color, bg = bgOf(el)
      out[key] = { fg, bg, ratio: ratio(fg, bg), size: getComputedStyle(el).fontSize }
    }
    const ta = document.querySelector('textarea[data-thread-composer="true"]')
    if (ta) { const fg = getComputedStyle(ta, '::placeholder').color; out.placeholder = { fg, bg: bgOf(ta), ratio: ratio(fg, bgOf(ta)) } }
    return out
  })
}

async function openFixtureThread(app: ElectronApplication, page: Page, root: string, beforeSend?: () => Promise<void>): Promise<void> {
  await installThreadFixtures(app, root)
  await openDemoWorkspace(page, root)
  await registerThreadProject(app, page, root)
  await modeButton(page, 'thread').click()
  await page.getByRole('button', { name: 'New conversation in repo' }).click()
  await page.locator('[data-ui="new-conversation-title"]').waitFor()
  if (beforeSend) await beforeSend()
  await sendOpeningMessage(app, page)
  await page.locator('.thread-timeline').waitFor()
}

for (const appearance of ['light', 'dark'] as const) {
  test(`UXB matrix ${appearance}: every conversation state at 1440x900 and 900x700, typography and contrast`, async () => {
    test.setTimeout(600_000)
    const { app, page, workspaceRoot } = await launchApp({ appearance })
    const { shot, step, notes, save } = kit(page, `m-${appearance}`)
    const slug = (size: { w: number }) => size.w === WIDE.w ? 'wide' : 'narrow'
    try {
      writeFileSync(join(workspaceRoot, 'README.md'), '# demo\n')
      await layoutAtWidth(app, page, WIDE.w, WIDE.h)
      notes.window = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; return { content: w.getContentBounds(), zoom: w.webContents.getZoomFactor(), min: w.getMinimumSize() } })
      await openFixtureThread(app, page, workspaceRoot, async () => {
        for (const size of [WIDE, NARROW]) {
          await step(`new-${slug(size)}`, async () => {
            await layoutAtWidth(app, page, size.w, size.h)
            await page.waitForTimeout(400)
            await shot(`01-new-conversation-${slug(size)}`)
          })
        }
        await layoutAtWidth(app, page, WIDE.w, WIDE.h)
        await step('provider-picker', async () => {
          await page.locator('[data-ui="context-picker"][data-picker-kind="select"]').first().click()
          await page.waitForTimeout(300)
          await shot('02-new-provider-picker')
          await page.keyboard.press('Escape')
        })
        await step('new-composer-element', async () => { await shot('03-new-composer', page.locator('[data-testid="new-conversation"] [data-ui="composer"]')) })
      })

      const states: Array<{ name: string; state: Parameters<typeof apply>[1]; extra?: (size: { w: number }) => Promise<void> }> = [
        { name: '10-short-qa', state: { status: 'idle', title: 'Session storage', events: [user('u1', 'How should sessions be stored?'), answer('a1', 'Use an **HttpOnly** cookie, so client scripts never see the session id.'), done] } },
        { name: '11-markdown-long', state: { status: 'idle', title: 'Session hardening plan', events: [user('u1', 'Write the plan to harden the session cookie, with code, a table and a diagram.'), answer('md', MARKDOWN), done] }, extra: async size => {
          await page.waitForTimeout(1200)
          notes[`typography-${slug(size)}`] = await measureTypography(page)
          notes[`contrast-${slug(size)}`] = await measureContrast(page)
          await shot(`11b-markdown-answer-element-${slug(size)}`, page.locator('.thread-message-assistant'))
          const timeline = page.locator('.thread-timeline')
          await timeline.evaluate(el => { el.scrollTop = el.scrollHeight / 2 })
          await page.waitForTimeout(400)
          await shot(`11c-markdown-mid-${slug(size)}`)
          await timeline.evaluate(el => { el.scrollTop = el.scrollHeight })
          await page.waitForTimeout(400)
          await shot(`11d-markdown-end-${slug(size)}`)
          if (size.w === WIDE.w) {
            await page.locator('.thread-code-block').first().hover().catch(() => undefined)
            await shot('11e-code-block-hover', page.locator('.thread-code-block').first())
            await shot('11f-table', page.locator('.thread-table-scroll').first())
            await shot('11g-mermaid', page.locator('[data-testid="thread-diagram"]').first())
            await shot('11h-math', page.locator('[data-testid="thread-math-block"]').first())
            notes.codeActions = await page.locator('.thread-code-block').first().locator('button').evaluateAll(buttons => buttons.map(b => b.getAttribute('aria-label') ?? b.textContent?.trim()))
            // Windows rendering of Inter at 100% and 125% (page zoom, which raises devicePixelRatio).
            const prose = page.locator('.thread-message-assistant .thread-markdown > p').first()
            await prose.scrollIntoViewIfNeeded()
            await shot('11i-prose-100pct', prose)
            await shot('11j-sidebar-100pct', page.getByRole('complementary', { name: 'OxeChat sidebar' }))
            const zoom = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor())
            await app.evaluate(({ BrowserWindow }, factor) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor * 1.25), zoom)
            await page.waitForTimeout(600)
            await prose.scrollIntoViewIfNeeded()
            await shot('11k-prose-125pct', prose)
            await shot('11l-window-125pct')
            notes.zoom125 = await page.evaluate(() => ({ dpr: window.devicePixelRatio, inner: `${window.innerWidth}x${window.innerHeight}` }))
            await app.evaluate(({ BrowserWindow }, factor) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor), zoom)
            await page.waitForTimeout(400)
          }
        } },
        { name: '20-agentic-normal', state: { status: 'idle', events: agenticEvents(), turns: agenticTurns }, extra: async size => {
          await shot(`20b-agentic-turn-element-${slug(size)}`, page.locator('[data-ui="turn"]').last())
          if (size.w !== WIDE.w) return
          for (const ui of ['explore-group', 'reasoning', 'turn-changes', 'plan-card']) {
            await step(`expand-${ui}`, async () => {
              const target = page.locator(`[data-ui="${ui}"]`).first()
              await target.locator('button').first().click({ timeout: 3_000 })
              await page.waitForTimeout(300)
              await shot(`20c-expanded-${ui}`, target)
            })
          }
          await step('failed-command', async () => {
            await page.getByText('npm test -- auth').first().click({ timeout: 3_000 })
            await page.waitForTimeout(300)
            await shot('20d-failed-command-open')
          })
          await step('view-modes', async () => {
            await page.locator('.thread-timeline').focus()
            for (let mode = 1; mode <= 2; mode++) {
              await page.keyboard.press('Control+o')
              await page.waitForTimeout(500)
              await shot(`20e-view-mode-${mode}`)
            }
            await page.keyboard.press('Control+o')
          })
        } },
        { name: '21-workbench-codex', state: { status: 'idle', title: 'Improve the Thread workbench', provider: 'codex', events: [
          user('u1', 'Show the files updated in this conversation.'),
          { type: 'tool', id: 'cmd', name: 'commandExecution', state: 'completed', detail: 'npm run typecheck', output: 'TypeScript checks passed', exitCode: 0 },
          ...['src/App.tsx', 'src/components/Threads/ThreadWorkbench.tsx'].map((path, index) => ({ type: 'tool', id: `file-${index}`, name: 'fileChange', state: 'completed', detail: path, files: [{ path, kind: index ? 'add' : 'update', state: 'completed', source: 'native-patch', artifactId: `artifact-${index}`, additions: 3, deletions: 1 }] })),
          answer('a1', 'File changes stay visible next to your messages.'), done
        ] } },
        { name: '30-approval', state: { status: 'approval', events: [user('u1', 'Run the type check.'), approval('ap-1', 'Approve command', 'npm run typecheck', 'low')] }, extra: async size => {
          await shot(`30b-approval-card-${slug(size)}`, page.locator('[data-ui="request-card"]'))
          if (size.w !== WIDE.w) return
          await step('allow-menu', async () => {
            await page.locator('[data-ui="allow-menu"]').first().click({ timeout: 3_000 })
            await page.waitForTimeout(300)
            await shot('30c-allow-menu')
            await page.keyboard.press('Escape')
          })
          await step('edit-command', async () => {
            await page.locator('[data-ui="request-card"]').getByRole('button', { name: /edit/i }).first().click({ timeout: 3_000 })
            await page.waitForTimeout(300)
            await shot('30d-edit-command', page.locator('[data-ui="request-card"]'))
            await page.keyboard.press('Escape')
          })
          notes.approvalButtons = await page.locator('[data-ui="request-card"] button').evaluateAll(buttons => buttons.map(b => `${b.textContent?.trim()} [${b.getAttribute('aria-label') ?? ''}]`))
        } },
        { name: '31-approval-sql-critical', state: { status: 'approval', provider: 'codex', events: [user('u1', 'Settle overdue invoices.'), { type: 'request', id: 'sql', request: { id: 'sql', nativeId: 'sql', nativeMethod: 'item/commandExecution/requestApproval', kind: 'approval', title: 'Update 1,284 invoices on billing-staging', detail: "UPDATE invoices SET status = 'settled' WHERE due_date < '2026-10-01';", command: "UPDATE invoices SET status = 'settled' WHERE due_date < '2026-10-01';", cwd: 'C:\\work\\repo', reason: 'Settle overdue invoices', generation: 1, createdAt: NOW, state: 'pending', availableDecisions: ['accept', 'decline'], impact: { why: 'Settle overdue invoices.', where: 'billing-staging', whereSub: 'PostgreSQL 16', affects: { count: 1284, unit: 'rows' }, reversible: false, risk: 'critical', kind: 'db', text: "UPDATE invoices SET status = 'settled' WHERE due_date < '2026-10-01';", lang: 'sql' }, alwaysAllow: { offered: false, reasonKind: 'destructive' } } }] } },
        { name: '32-multi-approvals', state: { status: 'approval', events: [user('u1', 'Check and push.'), approval('m-1', 'Approve command', 'npm run typecheck', 'low'), approval('m-2', 'Approve command', 'npm test -- auth', 'low'), approval('m-3', 'Approve command', 'git push origin feat/session', 'high', false)] }, extra: async size => {
          if (size.w !== WIDE.w) return
          await step('carousel-next', async () => {
            await page.locator('[data-ui="requests-carousel-nav"] button').last().click({ timeout: 3_000 })
            await page.waitForTimeout(300)
            await shot('32b-carousel-next')
          })
        } },
        { name: '33-plan-review', state: { status: 'approval', events: [user('u1', 'Plan the cookie hardening first.'), planReview()], extra: { mode: 'plan' } }, extra: async size => {
          if (size.w !== WIDE.w) return
          await step('plan-comment', async () => {
            await page.locator('[data-ui="plan-section"]').nth(1).hover()
            await page.locator('[data-ui="plan-section"]').nth(1).locator('button').first().click({ timeout: 3_000 })
            await page.waitForTimeout(300)
            await page.keyboard.type('Also keep the old id valid for 30 seconds.')
            await shot('33b-plan-comment')
          })
        } },
        { name: '34-question', state: { status: 'approval', events: [user('u1', 'Plan the rollout.'), question] } },
        { name: '35-ask-mode', state: { status: 'idle', events: [user('u1', 'What does rotate() do?'), answer('a1', 'It returns a fresh id and keeps the old one valid for 30 seconds.'), done], extra: { mode: 'ask' } } },
        { name: '40-running-reasoning', state: { status: 'running', events: [user('u1', 'Audit the project'), { type: 'activity', id: 'act', phase: 'reasoning', at: NOW, summary: 'Checking project files.' }, { type: 'reasoning', id: 'r-live', text: 'Looking at the auth module first, because the cookie is set there; then the tests.', startedAt: NOW - 8_000 }], turns: [{ id: 'run', sequence: 1, status: 'running', startedAt: NOW - 8_000, configuration: {} }], extra: { connection: { state: 'connected', attempt: 0, changedAt: NOW, lastNativeSignalAt: NOW } } } },
        { name: '41-long-running-silent', state: { status: 'running', events: [user('u1', 'Run the full test suite.'), { type: 'tool', id: 'long', name: 'Bash', state: 'running', detail: 'npm test', startedAt: NOW - 600_000 }], turns: [{ id: 'run', sequence: 1, status: 'running', startedAt: NOW - 610_000, configuration: {} }], extra: { connection: { state: 'connected', attempt: 0, changedAt: NOW - 610_000, lastNativeSignalAt: NOW - 95_000 } } } },
        { name: '42-reconnecting', state: { status: 'running', events: [user('u1', 'Keep going.'), answer('a1', 'Reading the configuration…')], turns: [{ id: 'run', sequence: 1, status: 'running', startedAt: NOW - 20_000, configuration: {} }], extra: { connection: { state: 'reconnecting', attempt: 2, changedAt: NOW - 5_000, lastNativeSignalAt: NOW - 30_000 } } } },
        { name: '50-auth-failure', state: { status: 'failed', events: [user('u1', 'Hello'), { type: 'completed', status: 'failed', errorCode: 'authentication' }], extra: { lastTurnStatus: 'failed' } } },
        { name: '51-usage-limit', state: { status: 'failed', provider: 'codex', events: [user('u1', 'Keep going'), { type: 'completed', status: 'failed', errorCode: 'usage', failure: { id: 'q', occurredAt: NOW, code: 'usage', message: 'The provider reported an exhausted usage allowance.', providerCode: 'usageLimitExceeded', detail: 'You have hit the session usage limit.', usage: { checkedAt: NOW, windows: [{ label: 'Codex · Session · 5 hours', usedPercent: 100, resetsAt: NOW + 3_600_000 }, { label: 'Codex · Weekly', usedPercent: 60, resetsAt: NOW + 86_400_000 }] } } }], extra: { lastTurnStatus: 'failed' } } },
        { name: '52-rate-limit', state: { status: 'failed', events: [user('u1', 'Continue'), failure('rate-limit', 'The provider is limiting requests.', 'HTTP 429: rate_limit_error')], extra: { lastTurnStatus: 'failed' } } },
        { name: '53-network', state: { status: 'failed', events: [user('u1', 'Continue'), failure('network', 'The connection to the provider was lost.', 'ECONNRESET')], extra: { lastTurnStatus: 'failed' } } },
        { name: '54-interrupted', state: { status: 'interrupted', events: [user('u1', 'Refactor the auth module.'), { type: 'tool', id: 'r', name: 'Read', state: 'completed', detail: 'src/auth/session.ts' }, answer('a1', 'Started reading the session helpers'), { type: 'completed', status: 'interrupted' }], extra: { lastTurnStatus: 'interrupted' } } },
        { name: '55-context-full', state: { status: 'failed', events: [user('u1', 'Continue'), failure('context', 'The conversation exceeded the model context window.')], extra: { lastTurnStatus: 'failed' } } }
      ]

      for (const size of [WIDE, NARROW]) {
        await layoutAtWidth(app, page, size.w, size.h)
        for (const entry of states) {
          await step(`${entry.name}-${slug(size)}`, async () => {
            await apply(app, entry.state)
            await page.mouse.move(5, 5)
            await shot(`${entry.name}-${slug(size)}`)
            if (entry.extra) await entry.extra(size)
          })
        }
      }
    } finally {
      save()
      await app.close()
    }
  })
}

test('UXB streaming: reasoning, streamed text, stop, scroll-follow, latest pill, steer and queue', async () => {
  test.setTimeout(300_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'dark' })
  const { shot, step, notes, save } = kit(page, 's-dark')
  try {
    await layoutAtWidth(app, page, WIDE.w, WIDE.h)
    await openFixtureThread(app, page, workspaceRoot)
    await app.evaluate(({ ipcMain }) => {
      const g = globalThis as Record<string, unknown>
      g.uxbCalls = [] as unknown[]
      for (const channel of ['send', 'steer', 'interrupt']) {
        ipcMain.removeHandler(`thread:${channel}`)
        ipcMain.handle(`thread:${channel}`, (_event, ...args: unknown[]) => { (g.uxbCalls as unknown[]).push([channel, ...args.map(a => typeof a === 'string' ? a.slice(0, 80) : typeof a)]) })
      }
    })
    const history: unknown[] = []
    for (let turn = 0; turn < 6; turn++) history.push(user(`hu${turn}`, `Question ${turn}: how should module ${turn} retry?`), answer(`ha${turn}`, `Answer ${turn}.\n\n- Back off exponentially.\n- Add jitter so clients do not retry together.\n\n${'Retries are cheap until they synchronise. '.repeat(6)}`), done)
    const prompt = user('live-u', 'Harden the session cookie and explain each change.')
    const turns = [{ id: 'live', sequence: 1, status: 'running', startedAt: NOW - 2_000, configuration: {} }]
    const extra = { connection: { state: 'connected', attempt: 0, changedAt: NOW, lastNativeSignalAt: NOW } }
    const thought = 'The cookie is set in the auth callback. I should verify the state parameter first, then rotate the id, and finally set the flags. Reading the helpers will tell me whether rotate() exists.'
    await step('reasoning-frames', async () => {
      for (let frame = 1; frame <= 4; frame++) {
        await apply(app, { status: 'running', events: [...history, prompt, { type: 'activity', id: 'act', phase: 'reasoning', at: NOW }, { type: 'reasoning', id: 'live-r', text: thought.slice(0, Math.round(thought.length * frame / 4)), startedAt: NOW - 2_000 }], turns, extra })
        await shot(`01-reasoning-frame-${frame}`)
      }
      await shot('02-composer-while-running', page.locator('[data-ui="composer"]'))
    })
    const words = MARKDOWN.split(/(?<=\s)/)
    const frames = 10
    const streamed = (fraction: number) => words.slice(0, Math.round(words.length * fraction)).join('')
    const base = [...history, prompt, { type: 'reasoning', id: 'live-r', text: thought, startedAt: NOW - 2_000, completedAt: NOW + 4_000 }, { type: 'activity', id: 'act2', phase: 'responding', at: NOW }]
    const distance = () => page.locator('.thread-timeline').evaluate(el => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))
    const follow: number[] = []
    await step('stream-frames', async () => {
      for (let frame = 1; frame <= frames; frame++) {
        await apply(app, { status: 'running', events: [...base, answer('live-a', streamed(frame / frames * 0.6))], turns, extra })
        follow.push(await distance())
        if (frame % 2 === 0) await shot(`03-stream-frame-${frame}`)
      }
    })
    notes.followWhileAtBottom = follow
    await step('stop-button', async () => {
      await shot('04-stop-button', page.getByRole('button', { name: 'Stop turn' }))
      notes.stopTitle = await page.getByRole('button', { name: 'Stop turn' }).getAttribute('title')
    })
    const awayDistances: number[] = []
    await step('scroll-away-latest-pill', async () => {
      await page.locator('.thread-timeline').hover()
      await page.mouse.wheel(0, -2500)
      await page.waitForTimeout(500)
      for (let frame = 1; frame <= 4; frame++) {
        await apply(app, { status: 'running', events: [...base, answer('live-a', streamed(0.6 + frame * 0.1))], turns, extra })
        awayDistances.push(await distance())
        await shot(`05-scrolled-away-frame-${frame}`)
      }
      const pill = page.locator('.thread-scroll-end')
      notes.latestPill = { visible: await pill.isVisible(), text: await pill.textContent().catch(() => null) }
      await shot('06-latest-pill', pill)
      await pill.click({ timeout: 3_000 })
      await page.waitForTimeout(600)
      notes.afterPill = await distance()
      await shot('07-after-latest-pill')
    })
    notes.awayDistances = awayDistances
    await step('steer-queue', async () => {
      const composer = page.locator('textarea[data-thread-composer="true"]')
      await composer.click()
      await composer.fill('Also add a test for the 30 second grace period.')
      await page.waitForTimeout(300)
      await shot('08-composer-steer-draft', page.locator('[data-ui="composer"]'))
      notes.composerButtonsRunning = await page.locator('[data-ui="composer"] button').evaluateAll(buttons => buttons.map(b => `${b.textContent?.trim()} [${b.getAttribute('aria-label') ?? ''}|${b.getAttribute('title') ?? ''}]`))
      const options = page.locator('[data-testid="composer-send-options"]')
      if (await options.count()) {
        await options.first().click()
        await page.waitForTimeout(300)
        await shot('09-send-options-menu')
        await page.keyboard.press('Escape')
      }
      await composer.press('Enter')
      await page.waitForTimeout(600)
      await shot('10-after-enter-while-running')
      notes.callsAfterEnter = await app.evaluate(() => (globalThis as Record<string, unknown>).uxbCalls)
    })
    await step('esc-twice', async () => {
      await page.locator('textarea[data-thread-composer="true"]').focus()
      await page.keyboard.press('Escape')
      await page.waitForTimeout(150)
      await shot('11-esc-once')
      await page.keyboard.press('Escape')
      await page.waitForTimeout(400)
      notes.callsAfterEsc = await app.evaluate(() => (globalThis as Record<string, unknown>).uxbCalls)
    })
    await step('final', async () => {
      await apply(app, { status: 'idle', events: [...base, answer('live-a', MARKDOWN), done], turns: [{ ...turns[0], status: 'completed', completedAt: NOW + 30_000 }], extra: { lastTurnStatus: 'completed' } })
      await page.locator('.thread-timeline').evaluate(el => { el.scrollTop = el.scrollHeight })
      await page.waitForTimeout(500)
      await shot('12-final-answer')
      await shot('13-final-message-actions', page.locator('.thread-message-assistant').last())
    })
  } finally {
    save()
    await app.close()
  }
})

test('UXB composer: slash commands, mentions, context menu, pickers, attachments, context meter, custom agents', async () => {
  test.setTimeout(300_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'light' })
  const { shot, step, notes, save } = kit(page, 'c-light')
  try {
    await layoutAtWidth(app, page, WIDE.w, WIDE.h)
    mkdirSync(join(workspaceRoot, 'src', 'auth'), { recursive: true })
    for (const file of ['src/auth/callback.ts', 'src/auth/session.ts', 'README.md', 'package.json']) writeFileSync(join(workspaceRoot, file), '// fixture\n')
    await openFixtureThread(app, page, workspaceRoot)
    await app.evaluate(({ ipcMain }, root) => {
      for (const channel of ['commands', 'list-custom-agents']) ipcMain.removeHandler(`thread:${channel}`)
      ipcMain.handle('thread:commands', () => ({ commands: [
        { name: 'compact', description: 'Summarize conversation context', source: 'claude' }, { name: 'review', description: 'Review the current changes', source: 'claude' },
        { name: 'init', description: 'Create a CLAUDE.md for this project', source: 'claude' }, { name: 'oxe-plan', description: 'Plan a project change', source: 'claude' }
      ] }))
      ipcMain.handle('thread:list-custom-agents', () => [
        { id: 'planner', name: 'Planner', description: 'Plans a change before any edit', mode: 'plan', handoffs: [{ label: 'Implement the plan', agent: 'implementer', prompt: 'Implement the plan above.', send: false }], instructions: 'Plan only.', source: 'github', sourcePath: `${root}/.github/agents/planner.agent.md` },
        { id: 'implementer', name: 'Implementer', description: 'Implements an approved plan', mode: 'agent', handoffs: [{ label: 'Review the change', agent: 'reviewer' }], instructions: 'Implement.', source: 'github', sourcePath: `${root}/.github/agents/implementer.agent.md` },
        { id: 'reviewer', name: 'Reviewer', description: 'Reviews without editing', mode: 'ask', access: 'read-only', handoffs: [], instructions: 'Review.', source: 'oxe', sourcePath: `${root}/.oxe/agents/reviewer.md` }
      ])
    }, workspaceRoot)
    await apply(app, { status: 'idle', events: [user('u1', 'How should sessions be stored?'), answer('a1', 'Use an **HttpOnly** cookie.'), done], extra: {
      contextReport: { model: 'native-model', usedTokens: 132_000, windowTokens: 200_000, percentage: 66, autoCompactAtTokens: 180_000, capturedAt: NOW, source: 'claude-control', categories: [{ name: 'System prompt', tokens: 12_000, kind: 'used' }, { name: 'Messages', tokens: 120_000, kind: 'used' }, { name: 'Free space', tokens: 68_000, kind: 'free' }] },
      costReport: { totalUsd: 1.42, turns: 7, lastTurnUsd: 0.18 }
    } })
    const composer = page.locator('textarea[data-thread-composer="true"]')
    await shot('01-composer-idle', page.locator('[data-ui="composer"]'))
    await shot('02-composer-window')
    notes.composerControls = await page.locator('[data-ui="composer"] button, [data-ui="composer"] [role="button"]').evaluateAll(buttons => buttons.map(b => `${b.textContent?.trim()} [${b.getAttribute('aria-label') ?? ''}|${b.getAttribute('title') ?? ''}]`))
    await step('slash', async () => {
      await composer.click(); await composer.fill('/')
      await page.waitForTimeout(600)
      await shot('03-slash-menu')
      await composer.fill('/rev')
      await page.waitForTimeout(400)
      await shot('04-slash-filtered')
      await composer.fill('')
    })
    await step('mention', async () => {
      await composer.click(); await composer.fill('Look at @')
      await page.waitForTimeout(800)
      await shot('05-mention-menu')
      await page.keyboard.type('sess')
      await page.waitForTimeout(600)
      await shot('06-mention-filtered')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(300)
      await shot('07-mention-chosen', page.locator('[data-ui="composer"]'))
      notes.mentionValue = await composer.inputValue()
      await composer.fill('')
    })
    await step('hash', async () => {
      await composer.click(); await composer.fill('#')
      await page.waitForTimeout(500)
      await shot('08-hash')
      await composer.fill('')
    })
    await step('context-menu', async () => {
      await page.getByRole('button', { name: 'Context', exact: true }).click()
      await page.waitForTimeout(300)
      await shot('09-context-menu')
      notes.contextMenu = await page.getByRole('menuitem').evaluateAll(items => items.map(i => i.textContent?.trim()))
      await page.keyboard.press('Escape')
    })
    await step('more-modes', async () => {
      await page.getByRole('button', { name: 'More modes', exact: true }).click()
      await page.waitForTimeout(300)
      await shot('10-more-modes')
      notes.modes = await page.locator('[role="menuitem"], [role="menuitemradio"], [role="option"]').evaluateAll(items => items.map(i => i.textContent?.trim()))
      await page.keyboard.press('Escape')
    })
    for (const [key, label] of [['Control+Shift+I', 'model'], ['Control+Shift+E', 'effort'], ['Control+Shift+M', 'permissions']] as const) {
      await step(`picker-${label}`, async () => {
        await page.locator('.thread-timeline').focus()
        await page.keyboard.press(key)
        await page.waitForTimeout(500)
        await shot(`11-picker-${label}`)
        await page.keyboard.press('Escape')
      })
    }
    await step('context-meter', async () => {
      const meter = page.locator('[aria-label*="context window" i], [title*="context window" i]').first()
      notes.contextMeter = { count: await page.locator('[aria-label*="context window" i], [title*="context window" i]').count(), label: await meter.getAttribute('aria-label').catch(() => null) }
      await meter.hover({ timeout: 3_000 })
      await page.waitForTimeout(600)
      await shot('12-context-meter-hover')
    })
    await step('multiline', async () => {
      await composer.click(); await composer.fill(Array.from({ length: 14 }, (_, line) => `line ${line + 1}: keep the old id valid for 30 seconds`).join('\n'))
      await page.waitForTimeout(300)
      await shot('13-multiline-grown')
      notes.composerHeight = await composer.evaluate(el => ({ client: el.clientHeight, scroll: el.scrollHeight, max: getComputedStyle(el).maxHeight }))
      await composer.fill('')
    })
    await step('paste-long', async () => {
      await composer.click()
      await composer.evaluate((el, text) => {
        const data = new DataTransfer(); data.setData('text/plain', text)
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
      }, Array.from({ length: 120 }, (_, i) => `log line ${i}: GET /auth/callback 302 12ms`).join('\n'))
      await page.waitForTimeout(500)
      await shot('14-paste-long-text')
      await composer.fill('')
    })
    await step('drop-image', async () => {
      await page.locator('[data-ui="composer"]').evaluate(el => {
        const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), c => c.charCodeAt(0))
        const data = new DataTransfer(); data.items.add(new File([png], 'screenshot.png', { type: 'image/png' }))
        for (const type of ['dragenter', 'dragover']) el.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }))
      })
      await page.waitForTimeout(300)
      await shot('15-drag-over')
      await page.locator('[data-ui="composer"]').evaluate(el => {
        const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), c => c.charCodeAt(0))
        const data = new DataTransfer(); data.items.add(new File([png], 'screenshot.png', { type: 'image/png' }))
        el.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }))
      })
      await page.waitForTimeout(800)
      await shot('16-after-drop')
    })
    await step('custom-agents', async () => {
      await composer.click(); await composer.fill('@')
      await page.waitForTimeout(600)
      await shot('17-at-menu-agents')
      await composer.fill('')
      await apply(app, { status: 'idle', events: [user('u1', 'Plan the cookie hardening.'), answer('a1', 'Plan ready: verify state, rotate the id, set the flags.'), done], extra: { customAgentId: 'planner', mode: 'plan' } })
      await page.waitForTimeout(800)
      await shot('18-custom-agent-handoff')
      notes.handoffBar = await page.locator('[data-ui="handoff-bar"]').count()
    })
  } finally {
    save()
    await app.close()
  }
})

test('UXB long conversation: navigation, sticky prompt, find, side chat, resume, sidebar', async () => {
  test.setTimeout(300_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'dark' })
  const { shot, step, notes, save } = kit(page, 'l-dark')
  try {
    await layoutAtWidth(app, page, WIDE.w, WIDE.h)
    await openFixtureThread(app, page, workspaceRoot)
    await app.evaluate(({ ipcMain, BrowserWindow }, fixtureRoot) => {
      for (const channel of ['side-open', 'side-send', 'side-close', 'command', 'list']) ipcMain.removeHandler(`thread:${channel}`)
      ipcMain.handle('thread:side-open', (_event, threadId: string) => ({ ok: true, side: { sideId: 'side-1', threadId, provider: 'claude', readOnly: true, mode: 'native-fork' } }))
      ipcMain.handle('thread:side-close', () => {})
      ipcMain.handle('thread:side-send', (_event, sideId: string, text: string) => {
        const send = (event: unknown) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send('thread:side-event', { sideId, event }) }
        send({ type: 'message', id: 'sq', role: 'user', text })
        setTimeout(() => { send({ type: 'message', id: 'sa', role: 'assistant', text: 'The retry module backs off exponentially with full jitter; see Answer 12.' }); send({ type: 'completed', status: 'completed' }) }, 300)
      })
      ipcMain.handle('thread:command', (_event, _id, text: string) => text.trim().startsWith('/resume') ? { kind: 'panel', surface: 'sessions' } : { kind: 'panel', surface: text.trim().slice(1) })
      const now = Date.UTC(2026, 9, 14, 12, 0, 0)
      const g = globalThis as Record<string, unknown>
      ipcMain.handle('thread:list', () => {
        const base = { workspaceId: g.e2eWorkspaceId, projectId: 'e2e-project', rootPath: fixtureRoot, provider: 'claude', nativeSessionId: null, pinned: false, createdAt: now }
        const titles = ['Harden the session cookie', 'Fix flaky retry test', 'Migrate to pnpm workspaces', 'Explain the billing reconciler', 'Add dark mode to settings', 'Upgrade Electron to 38', 'Investigate memory leak in terminal', 'Write release notes 1.6.3', 'Refactor approval cards', 'Profile cold start']
        const others = Array.from({ length: 34 }, (_, index) => ({ ...base, id: `h-${index}`, title: titles[index % titles.length] + (index >= titles.length ? ` (${Math.floor(index / titles.length) + 1})` : ''), status: index === 1 ? 'running' : index === 2 ? 'approval' : index === 3 ? 'failed' : 'idle', lastTurnStatus: index === 3 ? 'failed' : 'completed', pinned: index < 2, provider: index % 3 === 0 ? 'codex' : 'claude', updatedAt: now - (index + 1) * 3_600_000 }))
        const current = { ...base, id: 'e2e-thread', title: 'Retry strategy review', status: 'idle', lastTurnStatus: 'completed', updatedAt: now }
        return [current, ...others]
      })
    }, workspaceRoot)
    const history: unknown[] = []
    for (let turn = 0; turn < 40; turn++) {
      history.push(user(`u${turn}`, turn % 7 === 3 ? `Question ${turn}: ${'how should the module handle retries when the network drops for a long time and the queue keeps growing? '.repeat(3)}` : `Question ${turn}: how should module ${turn} handle retries?`))
      history.push({ type: 'tool', id: `t${turn}`, name: 'Read', state: 'completed', detail: `src/retry/module-${turn}.ts` })
      history.push(answer(`a${turn}`, `Answer ${turn}. Retries back off exponentially.\n\n- First point about retries.\n- Second point with more words so the line wraps.\n\n\`\`\`ts\nconst delay${turn} = Math.min(cap, base * 2 ** attempt) * Math.random()\n\`\`\``))
      history.push(done)
    }
    await apply(app, { status: 'idle', title: 'Retry strategy review', events: history })
    await step('bottom', async () => { await shot('01-long-bottom') })
    await step('sticky-prompt', async () => {
      const timeline = page.locator('.thread-timeline')
      await timeline.evaluate(el => { el.scrollTop = el.scrollHeight * 0.45 })
      await page.waitForTimeout(600)
      await shot('02-mid-scroll-sticky')
      notes.sticky = { bar: await page.locator('[data-ui="sticky-prompt-bar"]').count(), prompt: await page.locator('[data-testid="thread-sticky-prompt"]').textContent().catch(() => null) }
      await shot('03-sticky-element', page.locator('[data-ui="sticky-prompt-bar"]'))
      await shot('04-latest-pill-idle', page.locator('.thread-scroll-end'))
    })
    await step('prompt-navigator', async () => {
      const nav = page.locator('[data-ui="sticky-prompt-bar"] button')
      notes.navigatorButtons = await nav.evaluateAll(buttons => buttons.map(b => `${b.textContent?.trim().slice(0, 40)} [${b.getAttribute('aria-label') ?? ''}]`))
      await nav.first().click({ timeout: 3_000 })
      await page.waitForTimeout(500)
      await shot('05-prompt-navigator')
      await page.keyboard.press('Escape')
    })
    await step('find', async () => {
      await page.locator('.thread-timeline').focus()
      await page.keyboard.press('Control+f')
      await page.waitForTimeout(300)
      await page.keyboard.type('jitter')
      await page.waitForTimeout(400)
      await shot('06-find-no-match')
      await page.keyboard.press('Control+a'); await page.keyboard.type('Answer 12')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(500)
      await shot('07-find-match')
      await page.keyboard.press('Escape')
    })
    await step('side-chat', async () => {
      await page.locator('.thread-timeline').focus()
      await page.keyboard.press('Control+.')
      await page.waitForTimeout(800)
      await shot('08-side-chat-open')
      const input = page.locator('[data-testid="thread-side-chat-input"] textarea, textarea[data-testid="thread-side-chat-input"], [data-testid="thread-side-chat-input"]').first()
      await input.click(); await page.keyboard.type('Which answer covered jitter?')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(1_000)
      await shot('09-side-chat-answer')
      await page.keyboard.press('Control+.')
    })
    await step('btw', async () => {
      const composer = page.locator('textarea[data-thread-composer="true"]')
      await composer.click(); await composer.fill('/btw what does full jitter mean?')
      await page.waitForTimeout(400)
      await shot('10-btw-typed')
      await composer.fill('')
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
      await shot('13-sidebar', page.getByRole('complementary', { name: 'OxeChat sidebar' }))
      const filter = page.getByRole('searchbox', { name: 'Filter conversations' })
      await filter.click(); await filter.fill('retry')
      await page.waitForTimeout(500)
      await shot('14-sidebar-filter', page.getByRole('complementary', { name: 'OxeChat sidebar' }))
      await filter.fill('')
      const row = page.locator('[data-ui="sidebar-row"]').nth(3)
      await row.hover()
      await page.waitForTimeout(300)
      await shot('15-sidebar-row-hover', row)
      await row.click({ button: 'right' })
      await page.waitForTimeout(300)
      await shot('16-sidebar-row-menu')
      await page.keyboard.press('Escape')
    })
    await step('palette', async () => {
      await page.keyboard.press('Control+k')
      await page.waitForTimeout(400)
      await shot('17-ctrl-k')
      await page.keyboard.press('Escape')
      await page.keyboard.press('Control+Shift+p')
      await page.waitForTimeout(400)
      await shot('18-ctrl-shift-p')
      await page.keyboard.press('Escape')
    })
  } finally {
    save()
    await app.close()
  }
})

test('UXB keyboard and accessibility: focus order, accessibility tree, announcements, font loading', async () => {
  test.setTimeout(300_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'light', realClock: true })
  const { shot, step, notes, save } = kit(page, 'k-light')
  try {
    notes.bootFonts = await page.evaluate(() => ({
      status: document.fonts.status,
      paint: performance.getEntriesByType('paint').map(entry => `${entry.name}@${Math.round(entry.startTime)}`),
      fontFiles: performance.getEntriesByType('resource').filter(entry => /woff2?|ttf/.test(entry.name)).map(entry => `${entry.name.split('/').pop()}@${Math.round((entry as PerformanceResourceTiming).responseEnd)}`)
    }))
    await layoutAtWidth(app, page, WIDE.w, WIDE.h)
    await openFixtureThread(app, page, workspaceRoot)
    notes.fontsBeforeCode = await page.evaluate(() => [...document.fonts].filter(face => face.status === 'loaded').map(face => `${face.family} ${face.weight}`))
    // A first code block: does IBM Plex Mono swap in after the first paint (FOUT)?
    await app.evaluate((_context, text) => { (globalThis as unknown as Record<string, (s: unknown) => void>).applyThreadState({ status: 'idle', title: 'Fonts', provider: 'claude', events: [{ type: 'message', id: 'u', role: 'user', text: 'Show code' }, { type: 'message', id: 'a', role: 'assistant', text }, { type: 'completed', status: 'completed' }] }) }, 'Here:\n\n```ts\nconst sid = rotate(id)\n```')
    const fontTimeline: string[] = []
    for (let frame = 0; frame < 12; frame++) {
      await page.waitForTimeout(60)
      fontTimeline.push(await page.evaluate(() => `${Math.round(performance.now())} code=${document.querySelectorAll('.thread-code-block').length} plex=${document.fonts.check('13px "IBM Plex Mono"')} status=${document.fonts.status}`))
      if (frame < 4 && await page.locator('.thread-code-block').count()) await shot(`01-first-code-frame-${frame}`, page.locator('.thread-code-block').first())
    }
    notes.fontTimeline = fontTimeline
    await apply(app, { status: 'idle', events: agenticEvents(), turns: agenticTurns })
    await step('aria-snapshot', async () => {
      writeFileSync(test.info().outputPath('aria-conversation.yml'), await page.locator('.thread-view').ariaSnapshot())
      writeFileSync(test.info().outputPath('aria-sidebar.yml'), await page.getByRole('complementary', { name: 'OxeChat sidebar' }).ariaSnapshot())
    })
    await step('live-regions', async () => {
      notes.liveRegions = await page.evaluate(() => [...document.querySelectorAll('[aria-live], [role="status"], [role="log"], [role="alert"]')].map(el => `${el.tagName.toLowerCase()} role=${el.getAttribute('role')} live=${el.getAttribute('aria-live')} label=${el.getAttribute('aria-label')} text=${(el.textContent ?? '').trim().slice(0, 60)}`))
    })
    await step('focus-order', async () => {
      const composer = page.locator('textarea[data-thread-composer="true"]')
      await composer.focus()
      const order: string[] = []
      for (let index = 0; index < 40; index++) {
        await page.keyboard.press('Tab')
        order.push(await page.evaluate(() => { const el = document.activeElement as HTMLElement | null; if (!el) return 'none'; const r = el.getBoundingClientRect(); return `${el.tagName.toLowerCase()}${el.getAttribute('role') ? `[${el.getAttribute('role')}]` : ''} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 50)}" @${Math.round(r.x)},${Math.round(r.y)} outline=${getComputedStyle(el).outlineStyle}/${getComputedStyle(el).outlineWidth}` }))
        if (index === 2 || index === 10 || index === 20) await shot(`02-focus-step-${index}`)
      }
      notes.focusOrder = order
    })
    await step('timeline-keys', async () => {
      await page.locator('.thread-timeline').focus()
      const before = await page.locator('.thread-timeline').evaluate(el => el.scrollTop)
      await page.keyboard.press('PageUp'); await page.keyboard.press('Home')
      await page.waitForTimeout(300)
      notes.timelineKeys = { before, afterHome: await page.locator('.thread-timeline').evaluate(el => el.scrollTop) }
      await shot('03-timeline-home')
      await page.keyboard.press('End')
    })
    await step('approval-keyboard', async () => {
      await apply(app, { status: 'approval', events: [user('u1', 'Run the type check.'), approval('ap-1', 'Approve command', 'npm run typecheck', 'low')] })
      notes.approvalFocus = await page.evaluate(() => { const el = document.activeElement as HTMLElement | null; return el ? `${el.tagName} ${el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 40)}` : 'none' })
      writeFileSync(test.info().outputPath('aria-approval.yml'), await page.locator('.thread-view').ariaSnapshot())
      await shot('04-approval-focus')
    })
    await step('shortcut-guide', async () => {
      await page.locator('.thread-timeline').focus()
      await page.keyboard.press('Control+/')
      await page.waitForTimeout(500)
      await shot('05-ctrl-slash')
      await page.keyboard.press('Escape')
      await page.keyboard.press('Shift+?')
      await page.waitForTimeout(500)
      await shot('06-question-mark')
      await page.keyboard.press('Escape')
    })
    await step('reduced-forced', async () => {
      await page.emulateMedia({ forcedColors: 'active' })
      await page.waitForTimeout(400)
      await shot('07-forced-colors')
      await page.emulateMedia({ forcedColors: 'none' })
    })
  } finally {
    save()
    await app.close()
  }
})

const STAND_IN = String.raw`#!/usr/bin/env node
const fs = require('fs'), path = require('path'), crypto = require('crypto')
const dir = __dirname, args = process.argv.slice(2)
const log = entry => fs.appendFileSync(path.join(dir, 'stand-in-log.jsonl'), JSON.stringify({ at: Date.now(), ...entry }) + '\n')
const out = value => process.stdout.write(JSON.stringify(value) + '\n')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
log({ event: 'start', args: args.join(' ').slice(0, 300) })
if (args[0] === '--version' || args[0] === '-v') { process.stdout.write('2.1.0 (Claude Code)\n'); process.exit(0) }
if (args[0] === 'auth' && args[1] === 'status') { process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'stand-in' })); process.exit(0) }
const at = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined }
const session = at('--session-id') || at('--resume') || crypto.randomUUID()
const waiting = new Map()
let buffer = '', busy = false, stop = false
process.stdin.on('data', data => {
  buffer += data
  for (let i; (i = buffer.indexOf('\n')) >= 0;) { const line = buffer.slice(0, i); buffer = buffer.slice(i + 1); if (line.trim()) handle(JSON.parse(line)) }
})
process.stdin.on('end', () => process.exit(0))
function handle(message) {
  if (message.type === 'control_request') {
    if (message.request && message.request.subtype === 'interrupt') stop = true
    const response = message.request && message.request.subtype === 'initialize' ? { commands: [], models: [{ value: 'default', displayName: 'Default' }] } : {}
    out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } }); return
  }
  if (message.type === 'control_response') {
    const response = message.response || {}, resolve = waiting.get(response.request_id)
    if (resolve) { waiting.delete(response.request_id); resolve(response) }
    return
  }
  if (message.type === 'user' && !busy) { busy = true; turn().finally(() => { busy = false }) }
}
async function stream(id, text, chunk, delay) {
  out({ type: 'stream_event', session_id: session, event: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } } })
  for (let i = 0; i < text.length && !stop; i += chunk) { out({ type: 'stream_event', session_id: session, event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: text.slice(i, i + chunk) } } }); await sleep(delay) }
  out({ type: 'stream_event', session_id: session, event: { type: 'content_block_stop', index: 1 } })
}
async function turn() {
  stop = false
  const scenario = JSON.parse(fs.readFileSync(path.join(dir, 'scenario.json'), 'utf8'))
  out({ type: 'system', subtype: 'init', session_id: session, cwd: process.cwd(), tools: [], mcp_servers: [], model: 'stand-in', claude_code_version: '2.1.0' })
  const id = 'msg_' + crypto.randomBytes(6).toString('hex')
  out({ type: 'stream_event', session_id: session, event: { type: 'message_start', message: { id, role: 'assistant', content: [] } } })
  out({ type: 'stream_event', session_id: session, event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } })
  for (const word of scenario.thinking.split(' ')) { out({ type: 'stream_event', session_id: session, event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: word + ' ' } } }); await sleep(90) }
  out({ type: 'stream_event', session_id: session, event: { type: 'content_block_stop', index: 0 } })
  await stream(id, scenario.first, 6, 60)
  const toolId = 'toolu_' + crypto.randomBytes(6).toString('hex')
  out({ type: 'assistant', session_id: session, message: { id, role: 'assistant', content: [{ type: 'thinking', thinking: scenario.thinking }, { type: 'text', text: scenario.first }, { type: 'tool_use', id: toolId, name: 'Read', input: { file_path: path.join(process.cwd(), 'README.md') } }] } })
  await sleep(400)
  out({ type: 'user', session_id: session, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: '# demo repo' }] } })
  const ask = 'stand-in-' + crypto.randomUUID()
  const answered = new Promise(resolve => waiting.set(ask, resolve))
  out({ type: 'control_request', request_id: ask, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'npm test -- auth', description: 'Run the auth tests' }, tool_use_id: 'toolu_' + crypto.randomBytes(8).toString('hex') } })
  const response = await answered
  log({ event: 'answer', behavior: (response.response && response.response.behavior) || response.subtype })
  const id2 = 'msg_' + crypto.randomBytes(6).toString('hex')
  out({ type: 'stream_event', session_id: session, event: { type: 'message_start', message: { id: id2, role: 'assistant', content: [] } } })
  await stream(id2, scenario.second, 8, 50)
  out({ type: 'assistant', session_id: session, message: { id: id2, role: 'assistant', content: [{ type: 'text', text: scenario.second }] } })
  out({ type: 'result', subtype: 'success', is_error: false, result: scenario.second, session_id: session, total_cost_usd: 0, usage: { input_tokens: 1200, output_tokens: 800 } })
}
`

test('UXB live turn (Linux): a stand-in claude streams thinking, text, a tool and an approval through the real app', async () => {
  test.skip(process.platform === 'win32', 'the stand-in agent is a script; on Windows the app launches only a native .exe')
  test.setTimeout(300_000)
  const profile = realProfile('uxb', { OXESPACE_LOCALE: 'en-US' })
  const bin = join(profile.root, 'bin'); mkdirSync(bin, { recursive: true })
  const standIn = join(bin, 'claude'); writeFileSync(standIn, STAND_IN); chmodSync(standIn, 0o755)
  writeFileSync(join(bin, 'scenario.json'), JSON.stringify({
    thinking: 'The person wants the session cookie hardened. First I read the README to learn the stack, then I run the auth tests to see what fails before changing anything.',
    first: MARKDOWN.split('### Code')[0],
    second: 'The auth tests ran. **One test fails**: the rotation keeps the old id. Next I will change `rotate()` so it returns a fresh id.\n\n```ts\nexport const rotate = (id: string) => randomUUID()\n```'
  }))
  writeFileSync(join(profile.repo, 'README.md'), '# demo repo\n')
  profile.env.PATH = `${bin}${delimiter}${profile.env.PATH ?? process.env.PATH ?? ''}`
  const logFile = join(bin, 'stand-in-log.jsonl')
  const { app, page } = await launchReal(profile)
  const { shot, step, notes, save } = kit(page, 'live-linux')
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
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setSize(1440, 900) })
    const root = realpathSync.native(profile.repo)
    await oxe('thread.addProject', root)
    notes.access = await oxe('thread.setNewConversationAccess', 'workspace-write')
    await page.locator('button[data-app-mode="thread"]').first().click()
    await page.waitForTimeout(1_500)
    await shot('01-real-thread-mode')
    await step('new-conversation', async () => {
      await page.getByRole('button', { name: /^New conversation/ }).first().click({ timeout: 5_000 })
      await page.locator('[data-ui="new-conversation-title"]').waitFor({ timeout: 10_000 })
      await shot('02-real-new-conversation')
    })
    const composer = page.locator('[data-ui="composer"] textarea').first()
    await composer.fill('Harden the session cookie and run the auth tests.')
    await composer.press('Enter')
    const frames: string[] = []
    for (let frame = 0; frame < 24; frame++) {
      await page.waitForTimeout(450)
      frames.push(await page.evaluate(() => { const t = document.querySelector('.thread-timeline'); return t ? `${Math.round(t.scrollHeight - t.scrollTop - t.clientHeight)} reasoning=${document.querySelectorAll('[data-ui="reasoning"]').length} text=${(document.querySelector('.thread-message-assistant')?.textContent ?? '').length}` : 'no-timeline' }))
      await shot(`03-live-frame-${String(frame).padStart(2, '0')}`)
      if (frame === 10) { await page.locator('.thread-timeline').hover().catch(() => undefined); await page.mouse.wheel(0, -1500) }
      if (await page.locator('[data-ui="request-card"]').count()) break
    }
    notes.frames = frames
    await step('live-approval', async () => {
      await page.locator('[data-ui="request-card"]').first().waitFor({ timeout: 30_000 })
      await page.waitForTimeout(500)
      await shot('04-live-approval')
      await shot('05-live-approval-card', page.locator('[data-ui="request-card"]'))
      notes.liveApprovalButtons = await page.locator('[data-ui="request-card"] button').evaluateAll(buttons => buttons.map(b => `${b.textContent?.trim()} [${b.getAttribute('aria-label') ?? ''}]`))
      const allow = page.locator('[data-ui="request-card"]').getByRole('button', { name: /^(Allow|Approve|Run|Accept)/i }).first()
      await allow.click({ timeout: 5_000 })
    })
    for (let frame = 0; frame < 10; frame++) {
      await page.waitForTimeout(400)
      await shot(`06-live-after-approval-${frame}`)
    }
    await page.waitForTimeout(2_000)
    await shot('07-live-final')
    notes.standIn = existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).slice(-8) : []
  } finally {
    save()
    await quitReal(app)
  }
})


// ---------------------------------------------------------------------------------------------------------------------
// Round 2 (UXB2): what round 1 left open. Run with grep "UXB2".
// ---------------------------------------------------------------------------------------------------------------------

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

async function sendImage(page: Page, how: 'paste' | 'drop'): Promise<void> {
  if (how === 'paste') {
    await page.locator('textarea[data-thread-composer="true"]').evaluate((el, png) => {
      const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0))
      const data = new DataTransfer(); data.items.add(new File([bytes], 'screenshot.png', { type: 'image/png' }))
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }, PNG)
  } else {
    await page.locator('[data-ui="composer"]').evaluate((el, png) => {
      const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0))
      const data = new DataTransfer(); data.items.add(new File([bytes], 'screenshot.png', { type: 'image/png' }))
      for (const type of ['dragenter', 'dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }))
    }, PNG)
  }
  await page.waitForTimeout(1_200)
}

test('UXB2 attachments: an image pasted or dropped, with attach failing and succeeding', async () => {
  test.setTimeout(300_000)
  const { app, page, workspaceRoot, consoleErrors } = await launchApp({ appearance: 'light' })
  const { shot, step, notes, save } = kit(page, 'a2-light')
  const crashed = async () => page.getByText('Something went wrong while showing the conversations').count()
  const recover = async (label: string) => {
    if (!(await crashed())) return
    notes[`${label}-crash`] = true
    await page.getByText('Details', { exact: true }).first().click().catch(() => undefined)
    await page.waitForTimeout(300)
    await shot(`${label}-crash-details`)
    notes[`${label}-crash-text`] = (await page.locator('body').innerText().catch(() => '')).slice(0, 3_000)
    await page.getByRole('button', { name: 'Try again' }).click().catch(() => undefined)
    await page.waitForTimeout(1_000)
  }
  try {
    await layoutAtWidth(app, page, WIDE.w, WIDE.h)
    await openFixtureThread(app, page, workspaceRoot)
    await apply(app, { status: 'idle', events: [user('u1', 'What is in this screenshot?'), answer('a1', 'Send it and I will look.'), done] })
    const baseline = consoleErrors.length
    // 1. The real thread:attach (the fixture leaves it): it refuses the fixture's thread, as a refused upload would.
    await step('paste-real-attach', async () => {
      await sendImage(page, 'paste')
      await shot('01-paste-real-attach')
      notes.errorsAfterPasteReal = consoleErrors.slice(baseline)
      await recover('paste-real')
    })
    const mark2 = consoleErrors.length
    await step('drop-real-attach', async () => {
      await sendImage(page, 'drop')
      await shot('02-drop-real-attach')
      notes.errorsAfterDropReal = consoleErrors.slice(mark2)
      await recover('drop-real')
    })
    // 2. attach rejects with a plain error (a too big image, a full disk).
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('thread:attach')
      ipcMain.handle('thread:attach', () => { throw new Error('The image is larger than 5 MB.') })
    })
    const mark3 = consoleErrors.length
    await step('paste-attach-rejects', async () => {
      await sendImage(page, 'paste')
      await shot('03-paste-attach-rejects')
      notes.errorsAfterReject = consoleErrors.slice(mark3)
      await recover('paste-reject')
    })
    // 3. attach succeeds.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('thread:attach')
      let n = 0
      ipcMain.handle('thread:attach', (_event, _id, input: { name: string; mimeType: string }) => ({ id: `att-${++n}`, name: input.name, mimeType: input.mimeType, bytes: 48_213 }))
    })
    const mark4 = consoleErrors.length
    await step('paste-attach-ok', async () => {
      await sendImage(page, 'paste')
      await shot('04-paste-attach-ok')
      await shot('05-composer-with-attachment', page.locator('[data-ui="composer"]'))
      notes.errorsAfterOk = consoleErrors.slice(mark4)
      await recover('paste-ok')
    })
    const mark5 = consoleErrors.length
    await step('drop-attach-ok', async () => {
      await sendImage(page, 'drop')
      await shot('06-drop-attach-ok')
      notes.errorsAfterDropOk = consoleErrors.slice(mark5)
      await recover('drop-ok')
    })
    notes.allConsoleErrors = consoleErrors.slice(baseline)
  } finally {
    save()
    await app.close()
  }
})

test('UXB2 custom agents and handoffs', async () => {
  test.setTimeout(240_000)
  const { app, page, workspaceRoot, consoleErrors } = await launchApp({ appearance: 'light' })
  const { shot, step, notes, save } = kit(page, 'g2-light')
  try {
    await layoutAtWidth(app, page, WIDE.w, WIDE.h)
    await app.evaluate(({ ipcMain }, root) => {
      ipcMain.removeHandler('thread:list-custom-agents')
      ipcMain.handle('thread:list-custom-agents', () => [
        { id: 'planner', name: 'Planner', description: 'Plans a change before any edit', mode: 'plan', handoffs: [{ label: 'Implement the plan', agent: 'implementer', prompt: 'Implement the plan above.', send: false }, { label: 'Ask the reviewer', agent: 'reviewer', send: true }], instructions: 'Plan only.', source: 'github', sourcePath: `${root}/.github/agents/planner.agent.md` },
        { id: 'implementer', name: 'Implementer', description: 'Implements an approved plan', mode: 'agent', handoffs: [{ label: 'Review the change', agent: 'reviewer' }], instructions: 'Implement.', source: 'github', sourcePath: `${root}/.github/agents/implementer.agent.md` },
        { id: 'reviewer', name: 'Reviewer', description: 'Reviews without editing', mode: 'ask', access: 'read-only', handoffs: [], instructions: 'Review.', source: 'oxe', sourcePath: `${root}/.oxe/agents/reviewer.md` }
      ])
    }, workspaceRoot)
    await openFixtureThread(app, page, workspaceRoot)
    await apply(app, { status: 'idle', events: [user('u1', 'Plan the cookie hardening.'), answer('a1', 'Plan ready: verify state, rotate the id, set the flags.'), done], turns: [{ id: 't1', sequence: 1, status: 'completed', startedAt: NOW - 30_000, completedAt: NOW, configuration: {} }], extra: { lastTurnStatus: 'completed' } })
    await step('modes-menu', async () => {
      await page.getByRole('button', { name: 'More modes', exact: true }).click()
      await page.waitForTimeout(400)
      await shot('01-modes-with-agents')
      notes.modes = await page.locator('[role="menuitemradio"], [role="menuitem"], [role="option"]').evaluateAll(items => items.map(i => i.textContent?.trim()))
      const planner = page.getByRole('menuitemradio', { name: /Planner/ })
      if (await planner.count()) await planner.first().click(); else await page.keyboard.press('Escape')
      await page.waitForTimeout(800)
      await shot('02-planner-active')
      notes.handoffBar = await page.locator('[data-ui="handoff-bar"]').count()
      await shot('03-handoff-bar', page.locator('[data-ui="handoff-bar"]'))
    })
    await step('at-agents', async () => {
      const composer = page.locator('textarea[data-thread-composer="true"]')
      await composer.click(); await composer.fill('@')
      await page.waitForTimeout(600)
      await shot('04-at-menu')
      await composer.fill('')
    })
    notes.consoleErrors = consoleErrors
  } finally {
    save()
    await app.close()
  }
})

test('UXB2 reading at native zoom: the long answer from its top, at the window the runner really has', async () => {
  test.setTimeout(300_000)
  for (const appearance of ['light', 'dark'] as const) {
    const { app, page, workspaceRoot } = await launchApp({ appearance })
    const { shot, step, notes, save } = kit(page, `r2-${appearance}`)
    try {
      // No page zoom: the largest window the runner's screen holds, so Inter is drawn at 100% (Windows ClearType).
      const work = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workAreaSize)
      notes.workArea = work
      await openFixtureThread(app, page, workspaceRoot)
      for (const size of [{ w: Math.min(1440, work.width), h: Math.min(900, work.height) }, { w: 960, h: Math.min(700, work.height) }]) {
        await app.evaluate(({ BrowserWindow }, s) => { const w = BrowserWindow.getAllWindows()[0]; w.webContents.setZoomFactor(1); w.setSize(s.w, s.h); w.setPosition(0, 0) }, size)
        await page.waitForTimeout(600)
        const tag = `${size.w}x${size.h}`
        await step(`read-${tag}`, async () => {
          await apply(app, { status: 'idle', title: 'Session hardening plan', events: [user('u1', 'Write the plan to harden the session cookie, with code, a table and a diagram.'), answer('md', MARKDOWN), done] })
          await page.waitForTimeout(800)
          notes[`viewport-${tag}`] = await page.evaluate(() => ({ inner: `${window.innerWidth}x${window.innerHeight}`, dpr: window.devicePixelRatio }))
          await page.locator('.thread-timeline').hover()
          for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, -1200); await page.waitForTimeout(120) }
          await page.waitForTimeout(500)
          await shot(`01-top-${tag}`)
          notes[`typography-${tag}`] = await measureTypography(page)
          for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, 500); await page.waitForTimeout(300); await shot(`02-down-${i}-${tag}`) }
          const prose = page.locator('.thread-message-assistant .thread-markdown > p').first()
          await prose.scrollIntoViewIfNeeded()
          await shot(`03-prose-element-${tag}`, prose)
          await shot(`04-sidebar-element-${tag}`, page.getByRole('complementary', { name: 'OxeChat sidebar' }))
          await shot(`05-composer-element-${tag}`, page.locator('[data-ui="composer"]'))
        })
      }
      // 125%: the page zoom Windows display scaling gives.
      await step('zoom-125', async () => {
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25))
        await page.waitForTimeout(600)
        const prose = page.locator('.thread-message-assistant .thread-markdown > p').first()
        await prose.scrollIntoViewIfNeeded()
        await shot('06-prose-element-125', prose)
        await shot('07-window-125')
      })
    } finally {
      save()
      await app.close()
    }
  }
})

// Round 3 (UXB3): each attach outcome on a fresh app, so one crash cannot hide the next. Run with grep "UXB3".
for (const outcome of ['rejects', 'succeeds', 'resolves-null'] as const) {
  test(`UXB3 attach ${outcome}: a pasted image`, async () => {
    test.setTimeout(180_000)
    const { app, page, workspaceRoot, consoleErrors } = await launchApp({ appearance: 'light' })
    const { shot, step, notes, save } = kit(page, `a3-${outcome}`)
    try {
      await layoutAtWidth(app, page, WIDE.w, WIDE.h)
      await openFixtureThread(app, page, workspaceRoot)
      await apply(app, { status: 'idle', events: [user('u1', 'What is in this screenshot?'), answer('a1', 'Send it and I will look.'), done] })
      await app.evaluate(({ ipcMain }, mode) => {
        ipcMain.removeHandler('thread:attach')
        ipcMain.handle('thread:attach', (_event, _id, input: { name: string; mimeType: string }) => {
          if (mode === 'rejects') throw new Error('The image is larger than 5 MB.')
          if (mode === 'resolves-null') return null
          return { id: 'att-1', name: input.name, mimeType: input.mimeType, bytes: 48_213 }
        })
      }, outcome)
      const before = consoleErrors.length
      await step('paste', async () => {
        await sendImage(page, 'paste')
        await shot('01-after-paste')
        await shot('02-composer', page.locator('[data-ui="composer"]'))
      })
      notes.crashed = await page.getByText('Something went wrong while showing the conversations').count()
      notes.attachmentChips = await page.locator('.thread-attachments > div').count()
      notes.errorText = (await page.locator('[role="alert"]').allInnerTexts().catch(() => [])).slice(0, 5)
      if (notes.crashed) {
        await page.getByRole('button', { name: 'Try again' }).click().catch(() => undefined)
        await page.waitForTimeout(1_500)
        notes.crashedAfterTryAgain = await page.getByText('Something went wrong while showing the conversations').count()
        await shot('03-after-try-again')
      }
      notes.consoleErrors = consoleErrors.slice(before)
    } finally {
      save()
      await app.close()
    }
  })
}
