// @vitest-environment node
import { expect, test, vi } from 'vitest'

const check = vi.hoisted(() => vi.fn(async () => null))
vi.mock('electron', () => ({
  app: { isPackaged: true, on: vi.fn(), getPath: () => '/unused' },
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('electron-log/main.js', () => ({ default: { warn: vi.fn(), info: vi.fn() } }))
vi.mock('electron-updater', () => ({ autoUpdater: { on: vi.fn(), checkForUpdates: check } }))
vi.mock('../../electron/main/services/app-info', () => ({ APP_VERSION: '1.6.24-beta.2' }))
vi.mock('../../electron/main/update-files', () => ({ readPreferences: () => undefined }))
vi.mock('../../electron/main/update-verification', async original => ({
  ...await original<typeof import('../../electron/main/update-verification')>(), hasUpdateTrust: () => true
}))

test('a packaged beta requests a manifest only after a newer release is published', async () => {
  vi.stubEnv('APPIMAGE', '/test.AppImage')
  vi.stubEnv('OXESPACE_UPDATE_FEED_URL', '')
  const releases = [{ tag_name: 'v1.6.23' }, { tag_name: 'v1.6.24-beta.3', draft: true }]
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => releases })))
  try {
    const updater = await import('../../electron/main/updater')
    updater.initAutoUpdater()
    await vi.waitFor(() => expect(updater.getAppUpdateState().status).toBe('not-available'))
    expect(check).not.toHaveBeenCalled()
    releases.push({ tag_name: 'v1.6.24-beta.2' })
    await updater.checkForAppUpdates(true)
    expect(check).not.toHaveBeenCalled()
    releases[1].draft = false
    await updater.checkForAppUpdates(true)
    expect(check).toHaveBeenCalledTimes(1)
  } finally {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  }
})
