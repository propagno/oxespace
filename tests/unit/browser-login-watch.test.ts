import type { WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import { LoginWatch, loginChallenge } from '../../electron/main/services/browser-preview/session-login'

const origin = 'https://app.test'
it.each([
  [401, 'mainFrame', origin, false, true],
  [401, 'xhr', origin, true, true],
  [401, 'xhr', origin, false, false],
  [401, 'xhr', 'https://other.test', true, false],
  [401, 'xhr', 'https://app.test:8443', true, false],
  [401, 'subFrame', origin, true, false],
  [401, 'image', origin, true, false],
  [403, 'mainFrame', origin, true, false]
] as const)('handles %i %s %s in saved profile %s', (statusCode, resourceType, site, saved, revoke) => {
  const guest = { getURL: () => origin + '/app' } as WebContents
  expect(loginChallenge({ statusCode, resourceType, url: site + '/session' }, guest, saved)).toBe(revoke)
})

it('only a current document can request manual login and a grant starts one observer', async () => {
  const request = vi.fn()
  let finish!: (value: boolean) => void
  const execute = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve }))
  const watch = new LoginWatch({ isDestroyed: () => false, executeJavaScriptInIsolatedWorld: execute } as unknown as WebContents, request)
  watch.documentReady(false)
  expect(execute).not.toHaveBeenCalled()
  watch.enable(true)
  watch.enable(true)
  expect(execute).toHaveBeenCalledOnce()
  watch.navigation()
  finish(true)
  await Promise.resolve()
  expect(request).not.toHaveBeenCalled()
  watch.documentReady(true)
  finish(true)
  await Promise.resolve()
  expect(request).toHaveBeenCalledOnce()
})
