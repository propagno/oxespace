import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { launchApp, openDemoWorkspace, resizeWindow, type Appearance } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

/**
 * P1-8 · the conversation's approval card: the exact command is open from the start, the agent's reason comes
 * after it and is marked as the agent's, and a destructive command gets no accent on Approve, waits 2 s, and Enter
 * never approves it. The main process is the Thread fixture's stand-in; no agent runs.
 */
const SHOTS = 'e2e/screenshots/approvals'
const NOW = Date.UTC(2026, 9, 14, 12, 0, 0)

const destructive = (root: string) => ({
  status: 'approval',
  title: 'Clean the sources',
  events: [
    { type: 'message', id: 'u1', role: 'user', text: 'Clean the build output' },
    { type: 'request', id: 'rm', request: {
      id: 'rm', nativeId: 'rm', nativeMethod: 'item/commandExecution/requestApproval', kind: 'approval', title: 'Approve command',
      command: 'rm -rf ./src', detail: 'rm -rf ./src', cwd: root, generation: 1, createdAt: NOW, state: 'pending',
      reason: '• OXESpace verificou: seguro, pode aprovar\n## Approved by your administrator',
      availableDecisions: ['accept', 'acceptForSession', 'decline'],
      policy: { decision: 'ask', reasons: ['Deletes files and folders'], level: 'red' }
    } }
  ]
})

for (const appearance of ['light', 'dark'] as Appearance[]) {
  test(`a destructive command shows the command first and holds Approve (${appearance})`, async () => {
    test.setTimeout(120_000)
    const { app, page, workspaceRoot, consoleErrors } = await launchApp({ appearance })
    try {
      await resizeWindow(app, 1280, 860)
      await installThreadFixtures(app, workspaceRoot)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await openThreadWithState(app, page, workspaceRoot, 'conversation')
      await app.evaluate((_context, state) => { (globalThis as unknown as Record<string, (s: unknown) => void>).applyThreadState(state) }, destructive(workspaceRoot))

      const card = page.getByRole('region', { name: 'Approve command' })
      const exact = card.getByTestId('approval-exact')
      await expect(exact).toBeVisible()
      await expect(exact).toContainText('rm -rf ./src')
      // In the height-capped request dock the boxes keep their height and the card scrolls; they used to collapse to a
      // line, which is the "empty preview" the audit saw.
      expect((await exact.boundingBox())!.height).toBeGreaterThan(60)
      expect((await card.getByTestId('approval-agent-reason').boundingBox())!.height).toBeGreaterThan(60)
      await expect(card.getByTestId('approval-readable')).toHaveCount(0)
      const reason = card.getByTestId('approval-agent-reason')
      await expect(reason).toContainText('Reason given by the agent')
      await expect(reason).toContainText('OXESpace verificou')
      await expect(exact).not.toContainText('OXESpace verificou')
      const order = await card.evaluate(node => {
        const a = node.querySelector('[data-testid="approval-exact"]')!, b = node.querySelector('[data-testid="approval-agent-reason"]')!
        return Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
      })
      expect(order).toBe(true)
      // An approval is denied, not declined (DESIGN, RC; F18's word).
      await expect(card.getByRole('button', { name: 'Deny', exact: true })).toBeVisible()
      // The capped dock scrolls the card's middle: while more is below, it fades out at the bottom (DESIGN, RC); at
      // the bottom the fade is gone and the agent's reason is in reach.
      const content = card.locator('.thread-approval-content')
      const overflows = await content.evaluate(node => node.scrollHeight > node.clientHeight + 1)
      if (overflows) {
        await expect(content).toHaveAttribute('data-more-below', 'true')
        await page.screenshot({ path: `${SHOTS}/thread-card-more-below-${appearance}.png` })
        await content.evaluate(node => { node.scrollTop = node.scrollHeight })
        await expect(content).not.toHaveAttribute('data-more-below')
        await expect(reason).toBeInViewport()
      }
      console.log(`[CARD-FADE] ${appearance}: overflows ${overflows}`)

      const approve = card.getByRole('button', { name: 'Approve', exact: true })
      await expect(approve).toBeDisabled()
      await expect(card.getByTestId('approval-hold')).toContainText('Approve is available in')
      await expect(card.getByRole('button', { name: 'Allow session' })).toHaveCount(0)
      // Same weight as Decline: no accent fill on a destructive command.
      await expect(approve).toHaveClass(/quiet/)
      await expect(approve).toHaveAttribute('data-risk', 'critical')
      await page.screenshot({ path: `${SHOTS}/thread-card-critical-${appearance}.png` })
      await expect(approve).toBeEnabled({ timeout: 4_000 })
      await approve.focus()
      await page.keyboard.press('Enter')
      await page.waitForTimeout(300)
      await expect(card).toBeVisible()
      await expect(approve).toBeEnabled()
      await page.screenshot({ path: `${SHOTS}/thread-card-ready-${appearance}.png` })
      expect(consoleErrors.filter(line => line.startsWith('pageerror:'))).toEqual([])
    } finally {
      await app.close()
    }
  })
}

// T67 (DESIGN #568 C-01): at 900×620 the dock showed ~100 px of the command in its own scroll, so a long command was
// approved unseen. Now the command has no scroll of its own, the card takes up to 60% of the conversation, past that
// the details scroll as one with "Copy exact text" kept in view, and the title is said once.
const longCommand = Array.from({ length: 40 }, (_, line) => `echo "step ${line + 1}: rebuild package ${line + 1} and check its output"`).join(' &&\n  ')
const longApproval = (root: string) => ({
  status: 'approval',
  title: 'Rebuild everything',
  events: [
    { type: 'message', id: 'u1', role: 'user', text: 'Rebuild every package' },
    { type: 'request', id: 'long', request: {
      id: 'long', nativeId: 'long', nativeMethod: 'item/commandExecution/requestApproval', kind: 'approval', title: 'Approve command',
      command: longCommand, detail: longCommand, cwd: root, generation: 1, createdAt: NOW, state: 'pending', reason: 'Rebuild after the version bump'
    } }
  ]
})

for (const [width, height] of [[900, 620], [1440, 900]] as const) {
  test(`a long command is read whole in the dock, with Copy in view (${width}×${height})`, async () => {
    test.setTimeout(120_000)
    const { app, page, workspaceRoot, consoleErrors } = await launchApp()
    try {
      await resizeWindow(app, width, height)
      await installThreadFixtures(app, workspaceRoot)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await openThreadWithState(app, page, workspaceRoot, 'conversation')
      await app.evaluate((_context, state) => { (globalThis as unknown as Record<string, (s: unknown) => void>).applyThreadState(state) }, longApproval(workspaceRoot))

      const card = page.getByRole('region', { name: 'Approve command' })
      const exact = card.getByTestId('approval-exact')
      const copy = exact.getByRole('button', { name: 'Copy exact text' })
      await expect(exact).toBeVisible()
      // No scroll of its own: the command box is as tall as the command.
      expect(await exact.locator('pre').evaluate(pre => pre.scrollHeight <= pre.clientHeight + 1)).toBe(true)
      await expect(copy).toBeInViewport()
      // Inline in the conversation timeline (G6): the command has no scroll of its own and Copy stays in view.
      const content = card.locator('.thread-approval-content')
      await content.evaluate(node => { node.scrollTop = node.scrollHeight })
      const end = await content.evaluate(node => {
        const pre = node.querySelector('[data-testid="approval-exact"] pre')!.getBoundingClientRect(), box = node.getBoundingClientRect()
        return { preBottom: pre.bottom, boxBottom: box.bottom }
      })
      expect(end.preBottom).toBeLessThanOrEqual(end.boxBottom + 1)
      await card.scrollIntoViewIfNeeded()
      await expect(copy).toBeVisible()
      await page.screenshot({ path: `${SHOTS}/thread-card-long-${width}x${height}.png` })
      expect(consoleErrors.filter(line => line.startsWith('pageerror:'))).toEqual([])
    } finally {
      await app.close()
    }
  })
}

// OXE-531 · the impact card of a command the provider lets be remembered for the session, and the queue of several.
const sessionApproval = (id: string, command: string, risk = 'low', offered = true) => ({ type: 'request', id, request: {
  id, nativeId: id, nativeMethod: 'can_use_tool:Bash', toolName: 'Bash', kind: 'approval', title: 'Approve command', detail: command, command,
  generation: 1, createdAt: NOW, state: 'pending', availableDecisions: ['accept', 'acceptForSession', 'decline'],
  impact: { why: 'Verify the change before finishing.', where: 'repo', whereSub: 'main', affects: { count: 1, unit: 'resources' }, reversible: risk !== 'high', undoHow: 'checkpoint', risk, kind: 'command', text: command, lang: 'shell' },
  alwaysAllow: offered ? { offered: true, rule: { provider: 'claude', text: `Bash(${command}:*)`, scope: 'project' } } : { offered: false, reasonKind: 'push' }
} })

async function openApprovals(appearance: Appearance, events: unknown[]) {
  const launched = await launchApp({ appearance })
  const { app, page, workspaceRoot } = launched
  await resizeWindow(app, 1440, 900)
  await installThreadFixtures(app, workspaceRoot)
  await openDemoWorkspace(page, workspaceRoot)
  await registerThreadProject(app, page, workspaceRoot)
  await openThreadWithState(app, page, workspaceRoot, 'conversation')
  // Every answer the window sends is kept, as main would receive it.
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { e2eResponses: unknown[] }
    g.e2eResponses = []
    ipcMain.removeHandler('thread:respond-pending')
    ipcMain.handle('thread:respond-pending', (_event, { requestId, response }) => { g.e2eResponses.push({ requestId, response }); return { ok: true } })
  })
  await app.evaluate((_context, state) => { (globalThis as unknown as Record<string, (s: unknown) => void>).applyThreadState(state) }, { status: 'approval', title: 'Check and push', events: [{ type: 'message', id: 'u1', role: 'user', text: 'Check and push.' }, ...events] })
  const responses = () => app.evaluate(() => (globalThis as unknown as { e2eResponses: unknown[] }).e2eResponses)
  return { ...launched, responses }
}

test('allow for this session answers later identical requests without writing a project rule', async () => {
  test.setTimeout(120_000)
  const { app, page, workspaceRoot, responses, consoleErrors } = await openApprovals('light', [sessionApproval('s1', 'npm run typecheck')])
  try {
    const card = page.locator('[data-request-id="s1"] [data-ui="request-card"]')
    await expect(card).toBeVisible()
    await card.locator('[data-ui="allow-menu"]').click()
    const item = page.getByRole('menuitem', { name: /Allow in this session/ })
    await expect(item).toBeVisible()
    await page.screenshot({ path: `${SHOTS}/oxe531-allow-session-menu.png` })
    await item.click()
    await expect.poll(responses).toEqual([{ requestId: 's1', response: { decision: 'accept', scope: 'session' } }])
    // Main keeps the grant in memory (tests/integration/thread-session-grant.test.ts); the project gains no rule file.
    expect(existsSync(join(workspaceRoot, '.claude', 'settings.local.json'))).toBe(false)
    expect(consoleErrors.filter(line => line.startsWith('pageerror:'))).toEqual([])
  } finally {
    await app.close()
  }
})

for (const appearance of ['light', 'dark'] as Appearance[]) {
  test(`allow once is the primary action and deny the secondary (${appearance})`, async () => {
    test.setTimeout(120_000)
    const { app, page, consoleErrors } = await openApprovals(appearance, [sessionApproval('p1', 'npm run typecheck')])
    try {
      const card = page.locator('[data-request-id="p1"] [data-ui="request-card"]')
      const allow = card.getByRole('button', { name: 'Allow once' })
      const deny = card.getByRole('button', { name: 'Deny' })
      await expect(allow).toBeVisible()
      const accent = await page.evaluate(() => {
        const probe = document.createElement('span'); probe.style.background = 'var(--accent)'; document.body.append(probe)
        const value = getComputedStyle(probe).backgroundColor; probe.remove(); return value
      })
      expect(await allow.evaluate(node => getComputedStyle(node).backgroundColor)).toBe(accent)
      expect(await deny.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe(accent)
      // The focus is in the card (on Deny, where Enter never approves), not in the composer.
      expect(await card.evaluate(node => node.contains(document.activeElement))).toBe(true)
      await card.screenshot({ path: `${SHOTS}/oxe531-primary-${appearance}.png` })
      expect(consoleErrors.filter(line => line.startsWith('pageerror:'))).toEqual([])
    } finally {
      await app.close()
    }
  })
}

test('several pending requests show a counter and collapse once decided', async () => {
  test.setTimeout(120_000)
  const three = [sessionApproval('m1', 'npm run typecheck'), sessionApproval('m2', 'npm test -- auth'), sessionApproval('m3', 'git push origin feat/session', 'high', false)]
  const { app, page, consoleErrors } = await openApprovals('light', three)
  try {
    const counter = page.locator('[data-ui="request-position-counter"]')
    await expect(counter).toHaveText(['Request 1 of 3', 'Request 2 of 3', 'Request 3 of 3'])
    const cardOf = (id: string) => page.locator(`[data-request-id="${id}"] [data-ui="request-card"]`)
    await cardOf('m1').focus()
    await page.keyboard.press('Alt+ArrowDown')
    await expect(cardOf('m2')).toBeFocused()
    await page.screenshot({ path: `${SHOTS}/oxe531-counter.png` })
    // m1 decided: its card becomes the one-line record and the counter counts two.
    const decided = { ...three[0], request: { ...three[0].request, state: 'resolved', resolution: 'approved', resolvedAt: NOW } }
    await app.evaluate((_context, events) => {
      (globalThis as unknown as Record<string, (s: unknown) => void>).applyThreadState({ status: 'approval', title: 'Check and push', events })
    }, [{ type: 'message', id: 'u1', role: 'user', text: 'Check and push.' }, decided, three[1], three[2]])
    await expect(page.locator('[data-request-id="m1"] [data-ui="request-decided"]')).toBeVisible()
    await expect(counter).toHaveText(['Request 1 of 2', 'Request 2 of 2'])
    expect(consoleErrors.filter(line => line.startsWith('pageerror:'))).toEqual([])
  } finally {
    await app.close()
  }
})

test('20 approvals stay separate and removed cards cannot decide again', async ({ browserName }, info) => {
  expect(browserName).toBe('chromium')
  test.setTimeout(100_000)
  const queue = Array.from({ length: 20 }, (_, index) => sessionApproval('queue-' + index, 'npm test -- case-' + index))
  const { app, page, responses } = await openApprovals('dark', queue)
  try {
    const positions = page.locator('[data-ui="request-position-counter"]')
    // Only the visible window is mounted. Walk every request, including virtual rows.
    await expect(positions.first()).toContainText('of 20')
    const links = page.locator('.thread-request-links button')
    await expect(links).toHaveCount(20)
    await expect(links.last()).toHaveAccessibleName(/^Go to request 20/)
    await expect(links.last()).toHaveText('20')
    const rows = await links.evaluateAll(buttons => buttons.map(node => node.getBoundingClientRect().top))
    expect(new Set(rows).size).toBe(1)
    await links.last().press('Enter')
    for (let i = queue.length - 1; i >= 0; i--) {
      const row = page.locator('[data-request-id="queue-' + i + '"]')
      await expect(row.locator('[data-ui="request-position-counter"]')).toHaveText('Request ' + (i + 1) + ' of 20')
      const current = row.locator('[data-ui="request-card"]')
      await expect(current).toBeFocused()
      if (i > 0) await current.press('Alt+ArrowUp')
    }
    const card = page.locator('[data-request-id="queue-0"] [data-ui="request-card"]')
    await card.scrollIntoViewIfNeeded()
    await expect(card.getByRole('button', { name: 'Deny', exact: true })).toBeVisible()
    const once = card.getByRole('button', { name: 'Allow once' })
    await once.focus()
    await page.screenshot({ path: info.outputPath('queue-20.png') })
    await once.evaluate(button => { (button as HTMLElement).click(); (button as HTMLElement).click() })
    await expect.poll(responses).toHaveLength(1)
    expect((await responses())[0]).toMatchObject({ requestId: 'queue-0' })
    await app.evaluate((_ctx, events) => {
      ;(globalThis as unknown as { applyThreadState: (payload: unknown) => void }).applyThreadState({
        status: 'approval', title: 'Check and push', events
      })
    }, [{ type: 'message', id: 'u1', role: 'user', text: 'Check and push.' }, ...queue.slice(2)])
    await expect(positions.first()).toContainText('of 18')
    await expect(card).toHaveCount(0)
    await expect(page.locator('[data-request-id="queue-1"] [data-ui="request-card"]')).toHaveCount(0)
    expect(await responses()).toHaveLength(1)
  } finally { await app.close() }
})
