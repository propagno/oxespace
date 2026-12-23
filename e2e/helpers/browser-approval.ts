import type { Page } from '@playwright/test'

/** Only for routine actions in isolated Browser fixtures. An unexpected consent
 * dialog blocks the IPC call, so checking after the call returns is too late. */
export async function withoutBrowserApproval<T>(page: Page, action: string, run: () => Promise<T>): Promise<T> {
  const dialog = page.getByTestId('approval-dialog')
  const watch = new AbortController()
  const prompt = Symbol('unexpected approval')
  try {
    const visible = dialog.waitFor({ state: 'visible', timeout: 0, signal: watch.signal })
    const result = await Promise.race([visible.then((): typeof prompt => prompt), Promise.resolve().then(run)])
    if (result === prompt) {
      await dialog.locator('[data-intent="deny"]').first().click({ timeout: 2000 })
      throw new Error(`Unexpected browser approval during ${action}. Denied by the test.`)
    }
    return result
  } finally {
    // The following action may deliberately test a protected operation.
    watch.abort()
  }
}
