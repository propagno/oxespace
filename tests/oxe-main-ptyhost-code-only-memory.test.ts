// @vitest-environment node
// OXE-576 · A session that only uses OxeCode pays for no OxeChat or diagnostics warm-up in the main process: the
// agents' catalogs are read when OxeChat's list is first read, and the integrity check runs when a snapshot first asks.
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { removeTempDir } from './helpers/removeTempDir'

type Handler = (event: unknown, ...args: unknown[]) => unknown

class FakeIpcMain extends EventEmitter {
  readonly handlers = new Map<string, Handler>()
  handle(channel: string, handler: Handler): void {
    if (this.handlers.has(channel)) throw new Error(`Duplicate handler for '${channel}'`)
    this.handlers.set(channel, handler)
  }
  handleOnce(channel: string, handler: Handler): void {
    this.handle(channel, (event, ...args) => { this.removeHandler(channel); return handler(event, ...args) })
  }
  removeHandler(channel: string): void { this.handlers.delete(channel) }
  async invoke(channel: string, ...args: unknown[]): Promise<unknown> {
    const handler = this.handlers.get(channel)
    if (!handler) throw new Error(`No handler registered for '${channel}'`)
    return await handler({}, ...args)
  }
}

const hooks = vi.hoisted(() => ({
  ipcMain: null as unknown as FakeIpcMain,
  userData: '',
  scheduleCatalogWarm: vi.fn(() => ({ cancel: () => undefined, done: Promise.resolve([]) }))
}))
vi.mock('electron', () => ({
  ipcMain: hooks.ipcMain,
  app: { on: vi.fn(), once: vi.fn(), isPackaged: false, getPath: () => hooks.userData || tmpdir(), getVersion: () => '1.6.3', getAppPath: () => tmpdir(), getAppMetrics: () => [] },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null, getFocusedWindow: () => null },
  WebContentsView: class {}, clipboard: {}, ClipboardItem: class {}, dialog: { showSaveDialog: vi.fn(async () => ({ canceled: true })) }, shell: {},
  safeStorage: { isEncryptionAvailable: () => false }, session: { fromPartition: () => ({}) }, net: { isOnline: () => true }
}))
vi.mock('electron-log/main.js', () => ({ default: { transports: { file: { getFile: () => ({ path: join(hooks.userData || tmpdir(), 'logs', 'main.log') }) } } } }))
vi.mock('../electron/main/updater', () => ({ getAppUpdateState: () => ({ preferences: null }) }))
vi.mock('../electron/main/services/conversation/thread-catalog-warm', () => ({ scheduleCatalogWarm: hooks.scheduleCatalogWarm }))

hooks.ipcMain = new FakeIpcMain()
const ipc = hooks.ipcMain

const { openInMemoryDatabase } = await import('../electron/main/db/index')
const { registerThreadIpc, CATALOG_WARM_AFTER_LIST_MS } = await import('../electron/main/ipc/thread.ipc')
const { registerDiagnosticsIpc, resetDiagnosticsIpcForTests } = await import('../electron/main/ipc/diagnostics.ipc')
const { IPC_CHANNELS } = await import('../shared/types/ipc')

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  try { for (const fn of cleanups.splice(0).reverse()) await fn() } finally { ipc.handlers.clear(); ipc.removeAllListeners(); hooks.scheduleCatalogWarm.mockClear() }
})
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)) }

describe('OXE-576 · main-process warm-ups wait for their feature', () => {
  it('o recurso não roda numa sessão só OxeCode', async () => {
    const db = openInMemoryDatabase()
    cleanups.push(() => db.close())
    const runtime = registerThreadIpc(db, { bridge: join(tmpdir(), 'bridge.cjs'), prepare: async () => ({}), end: () => {} } as never)
    cleanups.push(() => runtime.stop())
    const manager = await runtime.manager
    manager.create({ workspaceId: 'thread:p1', projectId: 'p1', rootPath: tmpdir(), provider: 'claude' })
    await settle()
    // OxeCode only: OxeChat's list was never read, so no agent CLI is asked for its catalog.
    expect(hooks.scheduleCatalogWarm).not.toHaveBeenCalled()

    await ipc.invoke(IPC_CHANNELS.thread.list)
    await vi.waitFor(() => expect(hooks.scheduleCatalogWarm).toHaveBeenCalledTimes(1))
    expect(hooks.scheduleCatalogWarm.mock.calls[0]).toEqual([expect.anything(), CATALOG_WARM_AFTER_LIST_MS])
    await ipc.invoke(IPC_CHANNELS.thread.list)
    await settle()
    expect(hooks.scheduleCatalogWarm).toHaveBeenCalledTimes(1)
  })

  it('the integrity check is not warmed at start-up; the first snapshot asks for it off the thread', async () => {
    hooks.userData = mkdtempSync(join(tmpdir(), 'oxe-576-'))
    cleanups.push(() => { resetDiagnosticsIpcForTests(); removeTempDir(hooks.userData); hooks.userData = '' })
    const snapshot = { generatedAt: 1, appVersion: '1.6.3', platform: 'win32', arch: 'x64', nodeVersion: '22', electronVersion: '44', workspaceCount: 1, checks: [] }
    const service = {
      getSnapshot: vi.fn(() => snapshot),
      getSnapshotAsync: vi.fn(async () => snapshot),
      warmIntegrityCheck: vi.fn(),
      scheduleIntegrityCheck: vi.fn(),
      useOffThreadCheck: vi.fn()
    }
    registerDiagnosticsIpc({} as never, {} as never, {}, service as never)
    await settle()
    expect(service.warmIntegrityCheck).not.toHaveBeenCalled()
    expect(service.scheduleIntegrityCheck).not.toHaveBeenCalled()
    await expect(ipc.invoke(IPC_CHANNELS.diagnostics.getSnapshot)).resolves.toBe(snapshot)
    expect(service.getSnapshotAsync).toHaveBeenCalledTimes(1)
  })
})
