import { expect, test, type Page } from '@playwright/test'
import { launchApp, openDemoWorkspace, resizeWindow } from '../helpers/launch'

/**
 * F7.2 (S6, CCR approved) · Switching views and loading, per docs/design/motion.md "Switching views and loading" (#348).
 * Acceptance:
 * 1. the mode button is selected (aria-pressed) and busy (aria-busy) within 50 ms of the click;
 * 2. the previous view stays on screen until the new one commits, with no dimming, spinner or brand loader over it;
 * 3. a skeleton (the new view's own) only from 300 ms on; never the brand loader, never a bare spinner;
 * 5. focus and the announcement move at the commit: focus lands in the new view, the mode name is announced once; keys
 *    typed into the old view before the commit stay in the old view;
 * 6. reduced motion: same rules, no cross-fade.
 *
 * A frame recorder runs in the page from the pointerdown on the button until the new view is settled, sampling every
 * animation frame. It reads the data hooks F7.2 adds: `data-view` on each view's host and `data-skeleton` on skeletons. The cold switch is Code → Query (its chunk is not loaded yet); a second run slows the CPU
 * ×6 (as e2e/oxequery-typing does) so the switch crosses 300 ms and the skeleton rule is exercised. e2e doubles (OXESPACE_E2E_MOCK_NATIVE).
 */
type Frame = { t: number; pressed: boolean; busy: boolean; oldUp: boolean; newUp: boolean; skeleton: boolean; brand: boolean; spinner: boolean; dimmed: boolean; focusInNew: boolean; fading: boolean }
type Record = { t0: number; frames: Frame[]; announced: string[]; keys: Array<{ t: number; where: 'old' | 'new' | 'other'; oldUp: boolean; newUp: boolean }> }

/**
 * The press: pointerdown and click in one task, as a real click delivers them, so no frame paints between the two (#363
 * CI, Windows ×6: two separate dispatches let a frame paint at 7 ms, before the click had even been sent, and the rule
 * read that frame). The rule still counts from the pointerdown.
 */
async function press(page: Page): Promise<void> {
  await page.evaluate(() => {
    const button = document.querySelector<HTMLButtonElement>('button[data-app-mode="data"]')!
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' }))
    button.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'mouse' }))
    button.click()
  })
}

async function arm(page: Page): Promise<void> {
  await page.evaluate(() => {
    const visible = (el: Element | null) => !!el && (el as HTMLElement).offsetParent !== null && getComputedStyle(el).visibility !== 'hidden'
    const oldView = () => document.querySelector('[data-view="code"]')
    const newView = () => [...document.querySelectorAll('[data-view="data"]')].find(visible) ?? null
    const rec: Record = { t0: 0, frames: [], announced: [], keys: [] }
    ;(window as unknown as { __f72: Record }).__f72 = rec
    // DIAG (TECH LEAD on #363/#442, ×6 terminal idle: first frame at 1.6 s once): every long task from arming on, with
    // its attribution, so the work that lands between the press and the first frame can be named (T45).
    const longTasks: Array<{ start: number; duration: number; source: string }> = []
    ;(rec as unknown as { longTasks: typeof longTasks }).longTasks = longTasks
    new PerformanceObserver(list => {
      for (const entry of list.getEntries() as Array<PerformanceEntry & { attribution?: Array<{ containerType?: string; containerName?: string; containerSrc?: string; name?: string }> }>) {
        const a = entry.attribution?.[0]
        longTasks.push({ start: entry.startTime, duration: Math.round(entry.duration), source: a ? `${a.containerType ?? ''}:${a.containerName || a.containerSrc || a.name || ''}` : entry.name })
      }
    }).observe({ type: 'longtask' })
    const button = document.querySelector('button[data-app-mode="data"]')!
    button.addEventListener('pointerdown', () => {
      rec.t0 = performance.now()
      const end = rec.t0 + 3_000
      const sample = () => {
        const t = performance.now() - rec.t0
        const old = oldView(), next = newView()
        const main = document.querySelector('main') ?? document.body
        const inMain = (sel: string) => [...main.querySelectorAll(sel)].some(visible)
        // DIAG (#363 CI, skeleton before 300 ms): which skeleton, and where.
        const sk = [...main.querySelectorAll('[data-skeleton]')].find(visible)
        if (sk && t < 300) (rec as unknown as { early?: string[] }).early = [...((rec as unknown as { early?: string[] }).early ?? []), `${Math.round(t)}:${sk.closest('[data-view]')?.getAttribute('data-view') ?? 'none'}:${sk.closest('[data-testid]')?.getAttribute('data-testid') ?? ''}:${(sk.parentElement?.className ?? '').toString().slice(0, 60)}`].slice(0, 6)
        rec.frames.push({
          t, pressed: button.getAttribute('aria-selected') === 'true', busy: button.getAttribute('aria-busy') === 'true',
          oldUp: visible(old), newUp: !!next, skeleton: inMain('[data-skeleton]'), brand: inMain('[data-brand-loader]'), spinner: inMain('[class*="spinner"]'),
          dimmed: !!old && Number(getComputedStyle(old).opacity) < 1,
          focusInNew: !!next && !!document.activeElement && next.contains(document.activeElement),
          fading: document.getAnimations().some(a => { const k = (a.effect as KeyframeEffect | null)?.getKeyframes?.() ?? []; return k.some(f => 'opacity' in f) && !!(a.effect as KeyframeEffect).target?.closest?.('main') && Number((a.effect as KeyframeEffect).getTiming().duration) > 1 })
        })
        if (performance.now() < end) requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    }, { capture: true, once: true })
    new MutationObserver(records => { for (const r of records) for (const n of r.addedNodes) { const text = (n.textContent ?? '').trim(); if (text && (n.parentElement?.closest('[aria-live]') || (n as Element).closest?.('[aria-live]'))) rec.announced.push(text) } })
      .observe(document.body, { subtree: true, childList: true, characterData: true })
    document.addEventListener('keydown', e => {
      if (!rec.t0) return
      const t = performance.now() - rec.t0
      const target = e.target as Element
      const where = target.closest('[data-view="code"]') ? 'old' : target.closest('[data-view="data"]') ? 'new' : 'other'
      // The DOM can commit between two animation frames. Sample the hosts independently
      // of the event target, so a key on a now hidden terminal also fails the check.
      rec.keys.push({ t, where, oldUp: visible(oldView()), newUp: !!newView() })
      // DIAG (HML on #363: a key at +89 ms landed outside the old view): what had the keyboard, and the view hosts then.
      if (where === 'other') (rec as unknown as { otherKeys?: string[] }).otherKeys = [...((rec as unknown as { otherKeys?: string[] }).otherKeys ?? []),
        `${Math.round(performance.now() - rec.t0)}:${target.tagName}.${String((target as HTMLElement).className ?? '').slice(0, 40)}:${target.closest('[data-testid]')?.getAttribute('data-testid') ?? ''}:active=${document.activeElement?.tagName}:views=${[...document.querySelectorAll('[data-view]')].map(v => `${v.getAttribute('data-view')}/${getComputedStyle(v).visibility}/${getComputedStyle(v).display}`).join(',')}`].slice(0, 4)
    }, true)
  })
}

const commitAt = (r: Record) => r.frames.find(f => f.newUp)?.t ?? Infinity

// `keys`: typing into the old view continues across the switch (keys in flight); the idle case presses with the terminal
// quiet, so app work put before the first paint shows (TECH LEAD on #363).
for (const variant of [
  { name: 'normal speed', cpu: 1, motion: 'full', keys: true },
  { name: 'slow CPU ×6', cpu: 6, motion: 'full', keys: true },
  { name: 'slow CPU ×6, terminal idle', cpu: 6, motion: 'full', keys: false },
  { name: 'reduced motion', cpu: 1, motion: 'reduce', keys: true }
] as const) {
  test(`F7.2: a cold switch to Query follows the view-switch rules (${variant.name})`, async () => {
    test.setTimeout(120_000)
    const { app, page, workspaceRoot } = await launchApp({ locale: 'en-US' })
    try {
      await resizeWindow(app, 1280, 860)
      // The switch must be cold: the idle preload warms the most recent view (src/lib/idlePreload.ts), which an earlier
      // run in this profile may have left as Query (#363 CI, Linux: the chunk was loaded and the switch was warm). The
      // warm path is covered in tests/view-switch.test.tsx.
      await page.evaluate(() => { localStorage.setItem('oxe.preload', 'off'); localStorage.removeItem('oxe.recent-view') })
      await page.reload()
      await openDemoWorkspace(page, workspaceRoot)
      await expect(page.locator('[data-testid="pane-container"]').first()).toBeVisible({ timeout: 15_000 })
      if (variant.motion === 'reduce') await page.evaluate(() => { document.documentElement.dataset.motion = 'reduce' })
      const cdp = await page.context().newCDPSession(page)
      if (variant.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: variant.cpu })
      // Typing into the old view starts before the click, so keys are in flight across the switch.
      await page.locator('[data-testid="pane-container"] .xterm').first().click()
      // The press is measured from a quiet window, no long task for 500 ms (at most 8 s, else the case fails): startup
      // and background work still queued after launch would otherwise land in the measured frames.
      const wait = await page.evaluate(() => new Promise<{ quiet: boolean; ms: number; longTasks: number }>(resolve => {
        // Quiet = no long task (over 50 ms on the main thread) for 500 ms in a row, as the Long Tasks API reports them.
        // (requestIdleCallback never reported an idle period on CI: with frames always due, it only fired on its timeout.)
        const started = performance.now()
        let last = started, longTasks = 0, done = false
        const observer = new PerformanceObserver(list => { for (const entry of list.getEntries()) { longTasks++; last = Math.max(last, entry.startTime + entry.duration) } })
        observer.observe({ type: 'longtask', buffered: false })
        const finish = (quiet: boolean): void => { if (done) return; done = true; observer.disconnect(); resolve({ quiet, ms: Math.round(performance.now() - started), longTasks }) }
        const check = (): void => { if (done) return; if (performance.now() - last >= 500) finish(true); else setTimeout(check, 50) }
        setTimeout(() => finish(false), 8_000)
        setTimeout(check, 50)
      }))
      console.log(`[F72-WAIT] ${variant.name}: quiet ${wait.quiet}, waited ${wait.ms} ms, long tasks ${wait.longTasks}`)
      // TECH LEAD on #363: a window that never goes quiet fails the case; it is never measured anyway.
      expect(wait.quiet, `no quiet window within 8 s (waited ${wait.ms} ms, ${wait.longTasks} long tasks)`).toBe(true)
      await arm(page)
      // No hover first: hovering would prefetch the chunk (rule 4) and the switch would no longer be cold.
      await press(page)
      if (variant.keys) await page.keyboard.type('f72', { delay: 5 })
      await page.waitForTimeout(3_500)
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
      const rec = await page.evaluate(() => (window as unknown as { __f72: Record }).__f72)
      const commit = commitAt(rec)
      console.log(`[F72-DIAG] ${variant.name}: commit ${commit.toFixed(0)} ms, selected ${rec.frames.find(f => f.pressed)?.t.toFixed(0)} ms, busy ${rec.frames.find(f => f.busy)?.t.toFixed(0)} ms, first frame ${rec.frames[0]?.t.toFixed(0)} ms, early skeletons ${JSON.stringify((rec as unknown as { early?: string[] }).early ?? [])}`)
      // Long tasks from 1 s before the press to the first frame, relative to the press (ms), with their source.
      const firstAt = rec.frames[0]?.t ?? 3_000
      const around = ((rec as unknown as { longTasks?: Array<{ start: number; duration: number; source: string }> }).longTasks ?? [])
        .map(task => ({ ...task, start: Math.round(task.start - rec.t0) })).filter(task => task.start + task.duration >= -1_000 && task.start <= firstAt)
      console.log(`[F72-LONGTASKS] ${variant.name}: ${JSON.stringify(around)}`)
      console.log(`[F72-KEYS] ${variant.name}: routing ${JSON.stringify(rec.keys)} other ${JSON.stringify((rec as unknown as { otherKeys?: string[] }).otherKeys ?? [])}`)
      // Content at: the new view up without its skeleton; past 300 ms React's fallback hold can push it to ~600 ms (#363 review L3).
      const contentAt = rec.frames.find(f => f.newUp && !f.skeleton)?.t ?? Infinity
      test.info().annotations.push({ type: 'timings', description: `selected at ${rec.frames.find(f => f.pressed)?.t.toFixed(0)} ms, commit at ${commit.toFixed(0)} ms, content at ${contentAt.toFixed(0)} ms, ${rec.frames.length} frames` })

      expect(commit, 'the new view commits').toBeLessThan(Infinity)
      // 1. Acknowledged by the control within 50 ms.
      const ack = rec.frames.find(f => f.pressed && (f.busy || f.newUp))
      const firstFrame = rec.frames[0]
      if (variant.cpu === 1) expect.soft(ack?.t ?? Infinity, 'selected and busy within 50 ms').toBeLessThanOrEqual(50)
      else if (variant.keys) {
        // CPU ×6 with keys in flight: the terminal is handling input already queued before the first paint, so the rule
        // is the first painted frame, with a cap so a regression cannot hide (docs/design/motion.md, F7.2, TECH LEAD).
        expect.soft(Boolean(firstFrame?.pressed && (firstFrame.busy || firstFrame.newUp)), 'selected and busy in the first frame after the press').toBe(true)
        expect.soft(firstFrame?.t ?? Infinity, 'the first frame after the press within 800 ms').toBeLessThanOrEqual(800)
      } else expect.soft(ack?.t ?? Infinity, 'selected and busy within 300 ms (50 ms at CPU ×6), terminal idle').toBeLessThanOrEqual(300)
      // 2. The old view stays until the commit, never dimmed; no spinner or brand loader at any frame.
      const before = rec.frames.filter(f => f.t < commit)
      expect.soft(before.every(f => f.oldUp), 'the old view stays up until the commit').toBe(true)
      expect.soft(before.some(f => f.dimmed), 'the old view is never dimmed').toBe(false)
      expect.soft(rec.frames.some(f => f.brand), 'no brand loader on a view switch').toBe(false)
      expect.soft(rec.frames.some(f => f.spinner && !f.newUp), 'no bare spinner over the old view').toBe(false)
      // 3. A skeleton only from 300 ms on.
      expect.soft(rec.frames.filter(f => f.skeleton && f.t < 300).map(f => Math.round(f.t)), 'no skeleton before 300 ms').toEqual([])
      // Busy clears once the view is in.
      expect.soft(rec.frames.at(-1)?.busy, 'busy clears after the commit').toBe(false)
      // 5. Focus and announcement at the commit.
      expect.soft(rec.frames.filter(f => f.focusInNew && f.t < commit).length, 'focus does not move before the commit').toBe(0)
      expect.soft(rec.frames.at(-1)?.focusInNew, 'focus lands in the new view').toBe(true)
      expect.soft(rec.announced.filter(a => /\bQuery\b/.test(a)).length, 'the mode name is announced once').toBe(1)
      expect.soft(rec.keys, 'every typed key is accounted for').toHaveLength(variant.keys ? 3 : 0)
      const misrouted = rec.keys.filter(k =>
        k.oldUp === k.newUp || k.where !== (k.newUp ? 'new' : 'old') || (k.t >= commit && !k.newUp)
      )
      expect.soft(misrouted, 'keys stay in Code until the DOM commits, then go to Query').toEqual([])
      // 6. Reduced motion: no cross-fade at any frame. With data-motion="reduce" every animation runs once for 0.01ms
      // (docs/design/motion.md, src/styles/base.css); only an animation that lasts is a fade (#363 CI).
      if (variant.motion === 'reduce') expect.soft(rec.frames.some(f => f.fading), 'no cross-fade with reduced motion').toBe(false)
    } finally { await app.close() }
  })
}

/**
 * T45 (1.4.1): a press while the app is still starting, armed as soon as the mode buttons show, with no wait for a quiet
 * window. Blocking since T45, on the same rules as a press in a settled app: at normal speed selected and busy within
 * 50 ms; at CPU ×6, selected and busy in the first painted frame, that frame within 800 ms. Measured on main
 * 48b767d4 before this: 10 / 19 ms (ubuntu) and 12 / 32 ms (windows); the 1.8 s that opened T45 is gone (T52 and the
 * deferrals after it). The timings still go to the test output.
 */
for (const variant of [{ name: 'normal speed', cpu: 1 }, { name: 'slow CPU ×6', cpu: 6 }] as const) {
  test(`F7.2: a click during startup follows the press rules (${variant.name})`, async () => {
    test.setTimeout(120_000)
    const { app, page } = await launchApp({ locale: 'en-US' })
    try {
      await resizeWindow(app, 1280, 860)
      const cdp = await page.context().newCDPSession(page)
      if (variant.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: variant.cpu })
      await page.locator('button[data-app-mode="data"]').waitFor({ state: 'attached', timeout: 30_000 })
      await arm(page)
      await press(page)
      await page.waitForTimeout(3_500)
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
      const rec = await page.evaluate(() => (window as unknown as { __f72: Record }).__f72)
      const selected = rec.frames.find(f => f.pressed && (f.busy || f.newUp))?.t
      const line = `startup click (${variant.name}): selected ${selected?.toFixed(0) ?? 'never'} ms, busy ${rec.frames.find(f => f.busy)?.t.toFixed(0) ?? 'never'} ms, first frame ${rec.frames[0]?.t.toFixed(0) ?? 'none'} ms, commit ${commitAt(rec).toFixed(0)} ms`
      console.log(`[F72-STARTUP] ${line}`)
      test.info().annotations.push({ type: 'timings', description: line })
      expect(commitAt(rec), 'the new view commits').toBeLessThan(Infinity)
      const firstFrame = rec.frames[0]
      if (variant.cpu === 1) expect(selected ?? Infinity, 'selected and busy within 50 ms').toBeLessThanOrEqual(50)
      else {
        expect(Boolean(firstFrame?.pressed && (firstFrame.busy || firstFrame.newUp)), 'selected and busy in the first frame after the press').toBe(true)
        expect(firstFrame?.t ?? Infinity, 'the first frame after the press within 800 ms').toBeLessThanOrEqual(800)
      }
    } finally { await app.close() }
  })
}
