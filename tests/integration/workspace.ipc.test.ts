/**
 * The workspace IPC adapter holds orchestration that exists nowhere else: which
 * collaborators run in which order when a workspace or pane goes away, and
 * which mutations are allowed to leave a PTY alive. WorkspaceService knows
 * nothing about the terminal lifecycle, so a service
 * test cannot catch a regression here — dropping `lifecycle?.stop()` from
 * setPaneRootPath would leave every service test green while the pane silently
 * kept its old cwd.
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createFakeIpcMain, type FakeIpcMain } from '../helpers/fake-ipc-main'
import { removeTempDir } from '../helpers/removeTempDir'
import { isWorkspaceCreateRefusal } from '../../shared/types/workspace'
import type { AppDatabase } from '../../electron/main/db'
import type { WorkspaceService } from '../../electron/main/services/workspace.service'

const ipcMain: FakeIpcMain = createFakeIpcMain()
vi.mock('electron', () => ({
  ipcMain,
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  dialog: { showOpenDialog: vi.fn() }
}))

const { registerWorkspaceIpc } = await import('../../electron/main/ipc/workspace.ipc')
const { setAcceptedConfig } = await import('../../electron/main/services/policy')

function setup(): {
  workspaceService: { [K in keyof WorkspaceService]?: ReturnType<typeof vi.fn> }
  lifecycle: { stop: ReturnType<typeof vi.fn>; stopWorkspace: ReturnType<typeof vi.fn> }
  calls: string[]
} {
  // One shared array so assertions can talk about ordering ACROSS
  // collaborators, which is the whole point of testing this layer.
  const calls: string[] = []
  const record = <T>(name: string, result: T) => vi.fn((..._args: unknown[]) => {
    calls.push(name)
    return result
  })

  const workspaceService = {
    delete: record('workspace.delete', undefined),
    closePane: record('workspace.closePane', { id: 'ws-1' }),
    setPaneRootPath: record('workspace.setPaneRootPath', { id: 'pane-1' }),
    createPane: record('workspace.createPane', { id: 'pane-new' }),
    create: record('workspace.create', { id: 'ws-new' }),
    setActive: vi.fn(() => {
      calls.push('workspace.setActive')
      return { id: 'ws-1', rootPath: 'C:/repo' }
    }),
    // Reads: not part of the stop-then-delete order the assertions check.
    get: vi.fn((id: string) => ({ id, rootPath: 'C:/repo' })),
    list: vi.fn((): Array<{ id: string; rootPath: string }> => [])
  }
  const lifecycle = {
    stop: record('lifecycle.stop', undefined),
    stopWorkspace: record('lifecycle.stopWorkspace', undefined)
  }

  registerWorkspaceIpc(
    {} as AppDatabase,
    lifecycle,
    {
      workspaceService: workspaceService as unknown as WorkspaceService,
      // The adapter builds these two but this suite never exercises their
      // channels; stubbing them keeps the fake database from being touched.
      shellProfileService: { list: vi.fn(() => []) } as never,
      agentService: { list: vi.fn(() => []) } as never
    }
  )

  return { workspaceService, lifecycle, calls }
}

test('a split keeps its Code workspace and terminal identity and refuses a stale source', async () => {
  const { openInMemoryDatabase } = await import('../../electron/main/db')
  const { WorkspaceService } = await import('../../electron/main/services/workspace.service')
  const db = openInMemoryDatabase()
  try {
    for (const channel of ipcMain.channels()) ipcMain.removeHandler(channel)
    const service = new WorkspaceService(db)
    registerWorkspaceIpc(db, undefined, { workspaceService: service })
    const a = service.create({ rootPath: 'C:/synthetic/a', layoutPreset: 2, autoStart: false })
    const b = service.create({ rootPath: 'C:/synthetic/b', layoutPreset: 1, autoStart: false })
    const input = { workspaceId: a.id, sourcePaneId: a.panes[1].id }
    const created = await ipcMain.invoke('workspace:create-pane', input) as ReturnType<WorkspaceService['createPane']>
    expect(created.workspace.id).toBe(a.id)
    expect(created.workspace.panes).toHaveLength(3)
    expect(created.workspace.panes.find(pane => pane.id === created.paneId)).toMatchObject({ type: 'terminal' })
    expect(a.panes.map(pane => pane.id)).not.toContain(created.paneId)
    await expect(ipcMain.invoke('workspace:create-pane', { ...input, workspaceId: b.id })).rejects.toThrow()
    await expect(ipcMain.invoke('workspace:create-pane', { ...input, sourcePaneId: null })).rejects.toThrow()
    service.closePane(input.sourcePaneId)
    await expect(ipcMain.invoke('workspace:create-pane', input)).rejects.toThrow()
    await expect(ipcMain.invoke('workspace:split-pane', { paneId: input.sourcePaneId, direction: 'vertical' })).rejects.toThrow()
    expect(service.get(a.id)?.panes).toHaveLength(2)
    expect(service.get(b.id)?.panes).toHaveLength(1)
  } finally { db.close() }
})

describe('workspace IPC adapter', () => {
  let ctx: ReturnType<typeof setup>

  beforeEach(() => {
    ipcMain.removeAllListeners()
    for (const channel of ipcMain.channels()) ipcMain.removeHandler(channel)
    vi.useRealTimers()
    ctx = setup()
  })

  test('deleting a workspace stops its shells before the row goes', async () => {
    await ipcMain.invoke('workspace:delete', 'ws-1')

    // Order matters: deleting the row first would leave stopWorkspace
    // operating on an id the database no longer resolves.
    expect(ctx.calls).toEqual([
      'lifecycle.stopWorkspace',
      'workspace.delete'
    ])
    expect(ctx.lifecycle.stopWorkspace).toHaveBeenCalledWith('ws-1')
  })

  test('B7.4: deleting the last workspace of a project ends its pending policy change; one still open keeps it', async () => {
    const forgetRoot = vi.fn()
    setAcceptedConfig({ forgetRoot } as never)
    try {
      await ipcMain.invoke('workspace:delete', 'ws-1')
      expect(forgetRoot).toHaveBeenCalledWith('C:/repo')
      forgetRoot.mockClear()
      ctx.workspaceService.list!.mockReturnValue([{ id: 'ws-2', rootPath: 'C:/repo' }])
      await ipcMain.invoke('workspace:delete', 'ws-1')
      expect(forgetRoot).not.toHaveBeenCalled()
    } finally {
      setAcceptedConfig(null)
    }
  })

  test('closing a pane stops its PTY first', async () => {
    await ipcMain.invoke('workspace:close-pane', 'pane-1')

    expect(ctx.calls).toEqual(['lifecycle.stop', 'workspace.closePane'])
    expect(ctx.lifecycle.stop).toHaveBeenCalledWith({ paneId: 'pane-1' })
  })

  test('changing a pane root path stops the pane so the new cwd takes effect', async () => {
    await ipcMain.invoke('workspace:set-pane-root-path', { paneId: 'pane-1', rootPath: 'C:/other' })

    expect(ctx.calls).toEqual(['lifecycle.stop', 'workspace.setPaneRootPath'])
  })

  test('activating a workspace only sets it active: R2 took the semantic crawl out', async () => {
    vi.useFakeTimers()
    await expect(ipcMain.invoke('workspace:set-active', 'ws-1')).resolves.toEqual({ id: 'ws-1', rootPath: 'C:/repo' })
    vi.advanceTimersByTime(5_000)
    expect(ctx.calls).toEqual(['workspace.setActive'])
  })

  test('invalid input is rejected before the service is reached', async () => {
    await expect(ipcMain.invoke('workspace:create-pane', { workspaceId: '  ' }))
      .rejects.toThrow(/requires a workspaceId string/)
    await expect(ipcMain.invoke('workspace:delete', 42)).rejects.toThrow()

    expect(ctx.calls).toEqual([])
  })

  describe('workspace root (B11)', () => {
    let scratch: string
    beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), 'oxe-ws-root-')) })
    afterEach(() => removeTempDir(scratch))

    test.each([
      ['a folder that does not exist', () => join(scratch, 'missing', 'folder'), 'notFound'],
      ['a file', () => { const file = join(scratch, 'notes.txt'); writeFileSync(file, 'x'); return file }, 'notDirectory'],
      ['a relative path', () => join('relative', 'folder'), 'notAbsolute']
    ] as const)('refuses %s with a code, before the service writes anything', async (_label, makePath, refusal) => {
      const rootPath = makePath()
      const result = await ipcMain.invoke('workspace:create', { rootPath, layoutPreset: 4 })

      expect(result).toEqual({ ok: false, refusal, message: { code: `workspace.root.${refusal}`, params: { path: rootPath } } })
      expect(isWorkspaceCreateRefusal(result)).toBe(true)
      expect(ctx.workspaceService.create).not.toHaveBeenCalled()
    })

    test('creates the workspace on an existing folder', async () => {
      const result = await ipcMain.invoke('workspace:create', { rootPath: scratch, layoutPreset: 4 })

      expect(result).toEqual({ id: 'ws-new' })
      expect(ctx.workspaceService.create).toHaveBeenCalledWith(expect.objectContaining({ rootPath: scratch, layoutPreset: 4 }))
    })
  })

  test('reorder rejects a non-string id instead of persisting a partial list', async () => {
    await expect(ipcMain.invoke('workspace:reorder', ['ws-1', 7])).rejects.toThrow(/ids\[1\]/)
  })
})
