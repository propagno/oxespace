import type { Page } from '@playwright/test'

/**
 * Optional companion to TUI-reveal-stub. Observe in the renderer before
 * Playwright's click resolves. Frame callbacks indicate scheduling, not pixels.
 * The frozen acceptance spec independently verifies content and the 300 ms gate.
 */
export async function observeWorkspaceReveal(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded')
  page.on('console', message => {
    if (message.text().startsWith('[workspace-reveal] ')) console.log(message.text())
  })
  await page.evaluate(() => {
    let sequence = 0
    document.addEventListener('click', event => {
      if (!(event.target instanceof Element) || !event.target.closest('[data-testid="sidebar-workspace-select"]')) return
      const start = performance.now()
      const click = ++sequence
      const inputDelayMs = Math.round(start - event.timeStamp)
      const host = () => document.querySelector('.workspace-host:not(.workspace-host-hidden)')
      const previous = host()
      const elapsed = () => Math.round(performance.now() - start)
      let firstFrameMs: number | null = null
      let switchedFrameMs: number | null = null
      let nextFrameMs: number | null = null
      let frame = 0
      const stalls: number[] = []
      const tasks = PerformanceObserver.supportedEntryTypes.includes('longtask')
        ? new PerformanceObserver(list => {
          for (const entry of list.getEntries()) {
            if (entry.startTime + entry.duration >= start && stalls.length < 10) stalls.push(Math.round(entry.duration))
          }
        }) : null
      tasks?.observe({ type: 'longtask' })
      const sample = () => {
        firstFrameMs ??= elapsed()
        if (switchedFrameMs !== null) { nextFrameMs = elapsed(); return }
        const current = host()
        if (current && current !== previous) switchedFrameMs = elapsed()
        frame = requestAnimationFrame(sample)
      }
      frame = requestAnimationFrame(sample)
      setTimeout(() => {
        cancelAnimationFrame(frame)
        tasks?.disconnect()
        console.log('[workspace-reveal] ' + JSON.stringify({
          click, inputDelayMs, firstFrameMs, switchedFrameMs, nextFrameMs, longTasksMs: stalls
        }))
      }, 1000)
    }, true)
  })
}
