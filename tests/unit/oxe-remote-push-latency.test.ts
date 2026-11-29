/**
 * OXE-518 · The phone link hears the desktop at once: a workspace change made on the desktop is pushed to a
 * `workspaces` subscriber without waiting the topic's 2 s read, and terminal output after a quiet moment leaves
 * without the 150 ms debounce, its redaction hold ending after 60 ms instead of 250 ms. A fake desktop, fake timers.
 */
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createFakeIpcMain, type FakeIpcMain } from '../helpers/fake-ipc-main'
import type { AppDatabase } from '../../electron/main/db'
import type { WorkspaceService } from '../../electron/main/services/workspace.service'
import type { RemoteTopicFrame } from '../../electron/main/services/remote/connection'
import type { RemoteDesktop, RemoteWorkspaceRow } from '../../electron/main/services/remote/desktop'

const ipcMain: FakeIpcMain = createFakeIpcMain()
vi.mock('electron', () => ({ ipcMain, BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null }, dialog: { showOpenDialog: vi.fn() } }))

const { createTopics, TERMINAL_FLUSH_MS } = await import('../../electron/main/services/remote/topics')
const { desktopWorkspacesChanged, onDesktopWorkspacesChanged } = await import('../../electron/main/services/remote/desktop-changes')
const { registerWorkspaceIpc } = await import('../../electron/main/ipc/workspace.ipc')

const ROOT = process.platform === 'win32' ? 'C:\\Users\\dev\\proj' : '/home/dev/proj'
afterEach(() => { vi.useRealTimers() })

function workspaceRow(paneName: string): RemoteWorkspaceRow {
  return { id: 'ws-1', name: 'Project', rootPath: ROOT, active: true, color: null, panes: [{ id: 'p1', type: 'terminal', displayName: paneName, agentName: null, shellName: 'bash' }] }
}

/** A pane whose ring holds what `print` appended; every print tells the topic, like the PTY batcher does. */
function terminalDesktop() {
  let ring = ''
  const listeners = new Set<(paneId: string) => void>()
  const desktop = {
    roots: () => [ROOT],
    terminal: (_paneId: string, seq: number) => ({ session: 'session-1', seq: ring.length, data: ring.slice(Math.min(seq, ring.length)), truncated: false, cols: 80, rows: 24 }),
    onTerminalOutput: (listener: (paneId: string) => void) => { listeners.add(listener); return () => listeners.delete(listener) }
  } as unknown as RemoteDesktop
  return { desktop, print: (text: string) => { ring += text; for (const listener of listeners) listener('p1') }, seq: () => ring.length }
}
const sessionCursor = (seq: number): string => `${createHash('sha256').update('session-1').digest('base64url').slice(0, 22)}:${seq}`
const textOf = (frames: RemoteTopicFrame[]): string => frames.map(frame => (frame.data as { data?: string }).data ?? '').join('')

describe('OXE-518 · the phone hears the desktop at once', () => {
  test('a desktop workspace change reaches the subscriber without the 2 s poll', async () => {
    vi.useFakeTimers()
    let name = 'first'
    const desktop = { roots: () => [ROOT], workspaces: () => [workspaceRow(name)] } as unknown as RemoteDesktop
    const topics = createTopics({ desktop, phoneWrite: () => new Set(), onWorkspacesChanged: () => () => {}, debounceMs: 150, pollMs: 2_000 })
    const frames: RemoteTopicFrame[] = []
    const handle = topics.workspaces.open({ deviceId: 'd1' }, frame => frames.push(frame))!
    expect(frames).toHaveLength(1)
    name = 'renamed on the desktop'
    desktopWorkspacesChanged()
    await vi.advanceTimersByTimeAsync(150)
    expect(frames).toHaveLength(2)
    expect(JSON.stringify(frames[1].data)).toContain('renamed on the desktop')
    handle.close()
    // A closed subscription hears nothing more.
    name = 'after close'
    desktopWorkspacesChanged()
    await vi.advanceTimersByTimeAsync(2_500)
    expect(frames).toHaveLength(2)
  })

  test('workspace mutations announce a desktop change, reads do not', async () => {
    for (const channel of ipcMain.channels()) ipcMain.removeHandler(channel)
    const workspaceService = {
      list: vi.fn(() => []),
      updatePaneName: vi.fn(() => ({ id: 'ws-1' })),
      updateEditorState: vi.fn(() => ({ id: 'ws-1' })),
      delete: vi.fn(async () => undefined),
      get: vi.fn((id: string) => ({ id, rootPath: ROOT }))
    }
    registerWorkspaceIpc({} as AppDatabase, { stop: vi.fn(), stopWorkspace: vi.fn() }, {
      workspaceService: workspaceService as unknown as WorkspaceService,
      shellProfileService: { list: vi.fn(() => []) } as never,
      agentService: { list: vi.fn(() => []) } as never
    })
    const heard = vi.fn()
    const off = onDesktopWorkspacesChanged(heard)
    try {
      await ipcMain.invoke('workspace:list')
      await ipcMain.invoke('workspace:shell-profiles')
      await ipcMain.invoke('workspace:update-editor-state', { workspaceId: 'ws-1', editorState: {} }).catch(() => undefined)
      expect(heard).not.toHaveBeenCalled()
      // A synchronous answer stays the value itself.
      expect(await ipcMain.invoke('workspace:update-pane-name', { paneId: 'p1', displayName: 'Renamed' })).toEqual({ id: 'ws-1' })
      expect(heard).toHaveBeenCalledTimes(1)
      await ipcMain.invoke('workspace:delete', 'ws-1')
      await Promise.resolve()
      expect(heard).toHaveBeenCalledTimes(2)
      // A refused input announces nothing.
      await ipcMain.invoke('workspace:update-pane-name', { paneId: '' }).catch(() => undefined)
      expect(heard).toHaveBeenCalledTimes(2)
    } finally { off() }
  })

  test('terminal output after quiet reaches the phone within the hold, and a split secret is still redacted', async () => {
    vi.useFakeTimers()
    expect(TERMINAL_FLUSH_MS).toBeLessThanOrEqual(60)
    const { desktop, print, seq } = terminalDesktop()
    print('$ ')
    const topics = createTopics({ desktop, phoneWrite: () => new Set(), onWorkspacesChanged: () => () => {}, debounceMs: 150, pollMs: 2_000 })
    const frames: RemoteTopicFrame[] = []
    const handle = topics.terminal.open({ deviceId: 'd1', target: 'p1', cursor: sessionCursor(seq()) }, frame => frames.push(frame))!

    // Quiet terminal: the echo is out by the end of the hold, never after the old 150 + 250 ms.
    print('echo MARK1\r\nMARK1\r\n$ ')
    await vi.advanceTimersByTimeAsync(TERMINAL_FLUSH_MS + 1)
    expect(textOf(frames)).toContain('MARK1')

    // Output while a push is recent goes out as one, at most `debounceMs` after the last.
    const before = frames.length
    print('a')
    await vi.advanceTimersByTimeAsync(1)
    print('b')
    print('c')
    await vi.advanceTimersByTimeAsync(150 + TERMINAL_FLUSH_MS + 1)
    expect(textOf(frames.slice(before))).toBe('abc')

    // A token printed in two batches 16 ms apart is redacted whole.
    await vi.advanceTimersByTimeAsync(1_000)
    const token = `ghp_${'A1b2C3d4E5'.repeat(4)}`
    const from = frames.length
    print(`token ${token.slice(0, 14)}`)
    await vi.advanceTimersByTimeAsync(16)
    print(`${token.slice(14)} done\r\n`)
    await vi.advanceTimersByTimeAsync(400)
    const sent = textOf(frames.slice(from))
    expect(sent).toContain('done')
    expect(sent).not.toContain(token.slice(4, 14))
    expect(sent).not.toContain(token.slice(14))
    handle.close()
  })
})
