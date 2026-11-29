/**
 * OXE-518 · The phone link hears the desktop at once: a workspace change made on the desktop is pushed to a
 * `workspaces` subscriber without waiting the topic's 2 s read, and terminal output leaves at once, without the 150 ms
 * debounce; only a tail that may still become a secret (the redactor's own patterns) waits, up to 250 ms, so a secret
 * printed in two pieces up to 250 ms apart is still redacted whole. A fake desktop, fake timers.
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

const { createTopics, TERMINAL_FLUSH_MS, TERMINAL_PUSH_MS } = await import('../../electron/main/services/remote/topics')
const { clean, TerminalWindow } = await import('../../electron/main/services/remote/text')
const { possibleSecretStart } = await import('../../electron/main/services/remote/secret-prefix')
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

  test('plain output is not held: it reaches the phone at once, and output while it prints goes out together', async () => {
    vi.useFakeTimers()
    expect(TERMINAL_FLUSH_MS).toBe(250)
    expect(TERMINAL_PUSH_MS).toBeLessThanOrEqual(33)
    const { desktop, print, seq } = terminalDesktop()
    print('$ ')
    const topics = createTopics({ desktop, phoneWrite: () => new Set(), onWorkspacesChanged: () => () => {}, debounceMs: 150, pollMs: 2_000 })
    const frames: RemoteTopicFrame[] = []
    const handle = topics.terminal.open({ deviceId: 'd1', target: 'p1', cursor: sessionCursor(seq()) }, frame => frames.push(frame))!
    print('echo MARK1\r\nMARK1\r\n$ ')
    await vi.advanceTimersByTimeAsync(1)
    expect(textOf(frames)).toBe('echo MARK1\r\nMARK1\r\n$ ')
    const before = frames.length
    print('line 1\r\n')
    await vi.advanceTimersByTimeAsync(1)
    print('line 2\r\n')
    print('line 3\r\n')
    await vi.advanceTimersByTimeAsync(TERMINAL_PUSH_MS)
    expect(textOf(frames.slice(before))).toBe('line 1\r\nline 2\r\nline 3\r\n')
    handle.close()
  })

  test('a secret printed in two pieces 200 ms apart is redacted whole; a held word that is no secret is released', async () => {
    vi.useFakeTimers()
    const { desktop, print, seq } = terminalDesktop()
    print('$ ')
    const topics = createTopics({ desktop, phoneWrite: () => new Set(), onWorkspacesChanged: () => () => {}, debounceMs: 150, pollMs: 2_000 })
    const frames: RemoteTopicFrame[] = []
    const handle = topics.terminal.open({ deviceId: 'd1', target: 'p1', cursor: sessionCursor(seq()) }, frame => frames.push(frame))!
    const token = `ghp_${'A1b2C3d4E5'.repeat(4)}`
    print(`token ${token.slice(0, 14)}`)
    await vi.advanceTimersByTimeAsync(200)
    // "token " went out at once; nothing of the token did.
    expect(textOf(frames)).toBe('token ')
    print(`${token.slice(14)} done\r\n`)
    await vi.advanceTimersByTimeAsync(TERMINAL_PUSH_MS + 1)
    expect(textOf(frames)).toBe('token [redacted] done\r\n')

    // A word that may start a secret waits; the next batch shows it is none, and it goes out with it.
    const from = frames.length
    print('Downloading')
    await vi.advanceTimersByTimeAsync(100)
    expect(textOf(frames.slice(from))).toBe('')
    print(' 42%\r\n')
    await vi.advanceTimersByTimeAsync(TERMINAL_PUSH_MS + 1)
    expect(textOf(frames.slice(from))).toBe('Downloading 42%\r\n')
    // Nothing follows it: it goes out on its own when the hold ends.
    const last = frames.length
    print('waiting')
    await vi.advanceTimersByTimeAsync(TERMINAL_FLUSH_MS + 1)
    expect(textOf(frames.slice(last))).toBe('waiting')
    handle.close()
  })

  test('every secret shape the redactor knows, cut anywhere, is redacted whole; plain lines are never held', { timeout: 120_000 }, () => {
    const filter = (text: string) => { const out = clean(text, [], Number.MAX_SAFE_INTEGER); return { text: out.text, redacted: out.redacted } }
    const samples = [
      `sk-ant-${'k'.repeat(40)}`, `sk-${'a1'.repeat(10)}`, `ghp_${'A1b2C3d4E5'.repeat(4)}`, `github_pat_${'Z9'.repeat(15)}`, `glpat-${'b2'.repeat(10)}`,
      `xoxb-${'1'.repeat(12)}`, `AIza${'C'.repeat(35)}`, `AKIA${'D'.repeat(16)}`, `sk_live_${'e5'.repeat(10)}`, `npm_${'f'.repeat(36)}`,
      `lin_api_${'g'.repeat(32)}`, `eyJ${'h'.repeat(10)}.eyJ${'i'.repeat(10)}.${'j'.repeat(10)}`, `Bearer ${'k1'.repeat(10)}`,
      'password=hunter2hunter2', '"api_key": "abc123def456"', 'https://user:s3cretpassw0rd@example.com/x',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nq0w9e8r7t6y5\n-----END RSA PRIVATE KEY-----'
    ]
    for (const secret of samples) {
      const line = `x ${secret} done\r\n`
      const expected = filter(line).text
      expect(expected, secret).not.toContain(secret)
      for (let cut = 1; cut < line.length - 1; cut++) {
        const window = new TerminalWindow(filter)
        const out = window.take(line.slice(0, cut)).text + window.take(line.slice(cut)).text + window.flush().text
        expect(out, `${JSON.stringify(secret)} cut at ${cut}`).toBe(expected)
      }
    }
    // Lines and prompts hold nothing.
    for (const plain of ['build ok\r\n', 'MARK1\r\nPS C:\\work> ', '$ ', 'done.\n', '\x1b[32mpassed\x1b[0m\r\n']) {
      expect(possibleSecretStart(plain), JSON.stringify(plain)).toBe(plain.length)
    }
  })
})
