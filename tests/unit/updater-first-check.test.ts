// @vitest-environment node
import { expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  checkForUpdates: vi.fn(async () => null),
  setFeedURL: vi.fn(), on: vi.fn(), autoDownload: true, autoInstallOnAppQuit: true
}))
vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '1.6.24-beta.5', getPath: () => 'fixture', on: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] }, ipcMain: { handle: vi.fn() }
}))
vi.mock('electron-log/main.js', () => ({ default: { info: vi.fn(), warn: vi.fn() } }))
vi.mock('electron-updater', () => ({ autoUpdater: fake }))
vi.mock('../../electron/main/update-files', () => ({
  readPreferences: () => ({ mode: 'off', channel: 'stable', pinnedVersion: null })
}))

it('keeps an immediate manual check while the packaged updater starts with automatic checks off', async () => {
  vi.stubEnv('APPIMAGE', '/tmp/synthetic.AppImage')
  vi.stubEnv('OXESPACE_UPDATE_FEED_URL', 'http://127.0.0.1:1/')
  try {
    const { initAutoUpdater, checkForAppUpdates } = await import('../../electron/main/updater')
    const first = checkForAppUpdates(true)
    initAutoUpdater()
    const state = await first
    expect(state.status).toBe('not-available')
    expect(fake.setFeedURL).toHaveBeenCalledTimes(1)
    expect(fake.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(fake.autoDownload).toBe(false)
    expect(fake.autoInstallOnAppQuit).toBe(false)
  } finally {
    vi.unstubAllEnvs()
  }
})
