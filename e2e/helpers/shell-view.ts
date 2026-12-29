import type { Page } from '@playwright/test'
import headless from '@xterm/headless'

// attach() transfers terminal queries to the view. A replay-only observer leaves
// ConPTY waiting for DA1 and cursor reports. Feed only live data into xterm,
// exactly once, and keep the test's output assertions on the real PTY replay.
export async function mountShellView(page: Page, paneId: string): Promise<() => Promise<void>> {
  const view = new headless.Terminal({ cols: 100, rows: 24 })
  const writes: Promise<void>[] = []
  const subscription = view.onData(data => {
    const write = page.evaluate(input => window.oxe.terminal.write(input), { paneId, data })
    writes.push(write)
    // Observe failures during teardown, even if the shell is already stopping.
    void write.catch(() => undefined)
  })
  await page.exposeFunction('observeShellFrame', (chunk: string) => view.write(chunk))
  const off = await page.evaluateHandle(id => {
    const bridge = window as Window & { observeShellFrame?: (chunk: string) => Promise<void> }
    return window.oxe.terminal.onData(id, event => { void bridge.observeShellFrame?.(event.data) })
  }, paneId)
  return async () => {
    try {
      await off.evaluate(unsubscribe => unsubscribe())
      await Promise.all(writes)
    } finally {
      subscription.dispose()
      view.dispose()
      await off.dispose()
    }
  }
}
