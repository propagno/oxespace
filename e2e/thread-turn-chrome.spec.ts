import { expect, test, type ElectronApplication } from '@playwright/test'
import { FIXED_NOW, launchApp, layoutAtWidth, openDemoWorkspace } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

/**
 * OXE-534 CA-3: the chrome around each answer says only what is new. The card names e2e/thread-view.spec.ts for this
 * criterion; that file is at its size cap (scripts/file-size-baseline.json), so the proof lives here.
 */
const user = (id: string, text: string) => ({ type: 'message', id, role: 'user', text })
const answer = (id: string, text: string) => ({ type: 'message', id, role: 'assistant', text })
const done = { type: 'completed', status: 'completed' }
const turn = (id: string, sequence: number, seconds: number) => ({ id, sequence, status: 'completed', startedAt: FIXED_NOW - 600_000 + sequence * 60_000, completedAt: FIXED_NOW - 600_000 + sequence * 60_000 + seconds * 1_000, configuration: {} })

async function apply(app: ElectronApplication, state: Record<string, unknown>): Promise<void> {
  await app.evaluate((_context, payload) => { (globalThis as unknown as { applyThreadState: (s: unknown) => void }).applyThreadState(payload) }, { title: 'Session hardening', provider: 'claude', ...state })
}

test('agent label and turn footer appear only when they say something new', async () => {
  test.setTimeout(150_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'light' })
  try {
    await layoutAtWidth(app, page, 1440, 900)
    await installThreadFixtures(app, workspaceRoot)
    await openDemoWorkspace(page, workspaceRoot)
    await registerThreadProject(app, page, workspaceRoot)
    await openThreadWithState(app, page, workspaceRoot, 'empty')
    await apply(app, {
      status: 'idle',
      events: [
        // 1: a quick answer, nothing changed: no footer on screen.
        user('u1', 'Where is the session cookie set?'), answer('a1', 'In the auth callback.'), done,
        // 2: the same agent, again quick: no second label, no footer.
        user('u2', 'Is it HttpOnly?'), { type: 'tool', id: 'r2', name: 'Read', state: 'completed', detail: 'src/auth/callback.ts' }, answer('a2', 'Not yet.'), done,
        // 3: a turn that changed a file: its footer says so.
        user('u3', 'Make it HttpOnly.'), { type: 'tool', id: 'e3', name: 'fileChange', state: 'completed', detail: 'src/auth/callback.ts', files: [{ path: 'src/auth/callback.ts', kind: 'update', state: 'completed', source: 'native-patch', additions: 1, deletions: 1 }] }, answer('a3', 'Done: the cookie is HttpOnly.'), done,
        // 4: a long turn (42 s): its footer gives the time.
        user('u4', 'Run the whole suite.'), { type: 'tool', id: 'b4', name: 'Bash', state: 'completed', detail: 'npm test', exitCode: 0 }, answer('a4', 'All 212 tests pass.'), done
      ],
      turns: [turn('u1', 1, 3), turn('u2', 2, 4), turn('u3', 3, 6), { ...turn('u4', 4, 42), configuration: { model: 'test-model', reasoningEffort: 'medium' } }]
    })
    const timeline = page.locator('.thread-timeline')
    await expect(timeline.getByText('All 212 tests pass.')).toBeVisible()
    // The agent's name once, on its first answer.
    const labels = timeline.locator('.thread-agent-label')
    await expect(labels).toHaveCount(1)
    await expect(timeline.locator('.thread-message-assistant').filter({ hasText: 'In the auth callback.' }).locator('.thread-agent-label')).toHaveCount(1)
    // Each turn keeps its footer for screen readers; only turns 3 and 4 draw it.
    const footers = timeline.locator('.thread-turn-timing')
    await expect(footers).toHaveCount(4)
    const drawn = await footers.evaluateAll(nodes => nodes.map(node => ({ quiet: node.classList.contains('sr-only'), height: Math.round(node.getBoundingClientRect().height), text: node.textContent ?? '' })))
    expect(drawn.map(footer => footer.quiet)).toEqual([true, true, false, false])
    for (const footer of drawn.slice(0, 2)) {
      expect(footer.text).toContain('Finished')
      expect(footer.height).toBeLessThanOrEqual(1)
    }
    expect(drawn[3].text).toContain('42s')
    const footer = footers.nth(3)
    await expect(footer).toContainText('test-model')
    const msg = timeline.locator('.thread-message-assistant').last()
    const actions = msg.locator('.thread-message-actions')
    const text = msg.locator('.thread-markdown')
    // The worker can replace provisional prose and re-anchor the timeline after
    // the answer becomes visible. Measure and point at the settled answer.
    await page.bringToFront()
    await page.mouse.move(2, 2)
    await expect(timeline.locator('.thread-markdown-pending')).toHaveCount(0)
    await page.evaluate(() => document.fonts.ready)
    await expect(text).toBeInViewport()
    await expect(actions).toHaveCSS('opacity', '0')
    let previousY: number | undefined
    await expect.poll(async () => {
      const y = (await footer.boundingBox())?.y
      const settled = y !== undefined && y === previousY
      previousY = y
      return settled
    }, { message: 'The footer is stationary before hover' }).toBe(true)
    const before = await footer.boundingBox()
    await text.hover()
    // An initial :hover match can disappear during the opacity transition.
    // Reposition only if the pointer left. A hidden toolbar under a stationary
    // pointer must still fail, and the original footer position stays fixed.
    await expect.poll(async () => {
      const state = await actions.evaluate(bar => ({
        hovering: bar.closest('.thread-message-assistant')?.matches(':hover'),
        opacity: getComputedStyle(bar).opacity
      }))
      if (!state.hovering) await text.hover()
      return state
    }, { message: 'The actions finish appearing while the answer is hovered' })
      .toEqual({ hovering: true, opacity: '1' })
    await expect(actions).toHaveCSS('opacity', '1')
    const toolbar = (await actions.boundingBox())!
    const prose = (await text.boundingBox())!
    const details = (await footer.boundingBox())!
    expect(details.y).toBe(before!.y)
    expect(toolbar.y).toBeGreaterThanOrEqual(prose.y + prose.height)
    expect(toolbar.y + toolbar.height).toBeLessThanOrEqual(details.y)
    expect(details.y - prose.y - prose.height).toBeLessThanOrEqual(toolbar.height + 8)
    await page.mouse.move(0, 0)
    await expect(actions).toHaveCSS('opacity', '0')
    await actions.getByRole('button').first().focus()
    await expect(actions).toHaveCSS('opacity', '1')
    await expect(actions.locator('time')).toBeVisible()
    // A stretched flex item can look centered while its text sits against the top edge.
    const offsets = await footer.evaluate(row => {
      const toggle = row.querySelector('.thread-timing-toggle')!.getBoundingClientRect()
      return Array.from(row.querySelectorAll(':scope > span'), label => {
        const range = document.createRange()
        range.selectNodeContents(label)
        const rect = range.getBoundingClientRect()
        return Math.abs(rect.y + rect.height / 2 - toggle.y - toggle.height / 2)
      })
    })
    expect(Math.max(...offsets)).toBeLessThanOrEqual(1.5)
  } finally {
    await app.close()
  }
})
