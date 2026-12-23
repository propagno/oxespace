// @vitest-environment node
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db/index'
import { workspaceRootResolver } from '../../electron/main/ipc/file-system.ipc'
import { FileSystemService } from '../../electron/main/services/file-system.service'
import { parseThreadPathInput, resolveThreadPath } from '../../electron/main/services/conversation/thread-path-resolver'
import { ThreadProjectService } from '../../electron/main/services/conversation/thread-projects'
import { TerminalManager } from '../../electron/main/services/terminal.service'
import { DaemonPtyClient, type DaemonPtyModule } from '../../electron/main/services/terminal/daemon-pty'
import { HOST_GONE_EXIT_CODE, type PtyHostEvent, type PtyHostRequest } from '../../electron/main/services/terminal/pty-host-protocol'
import { utilityPtyModule, type PtyHostProcess } from '../../electron/main/services/terminal/utility-pty'
import { WorkspaceService } from '../../electron/main/services/workspace.service'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})

describe('Item 1 · Windows path resolution and fs root authorization', () => {
  it('parses file:line:col without rejecting the colon in refusedForm', () => {
    expect(parseThreadPathInput('server.mjs:42:7')).toEqual({ path: 'server.mjs', line: 42 })
    expect(parseThreadPathInput('public/index.html:12')).toEqual({ path: 'public/index.html', line: 12 })
  })

  it('resolves newly created agent files and aligns paths to the project root spelling', async () => {
    const root = makeTempDir('oxe-path-link-')
    mkdirSync(join(root, 'public'), { recursive: true })
    writeFileSync(join(root, 'server.mjs'), 'export const ok = true\n')
    writeFileSync(join(root, 'public', 'index.html'), '<h1>ok</h1>\n')

    const res1 = await resolveThreadPath({
      thread: { rootPath: root },
      turnCwd: root.replace(/\\/g, '/'),
      places: [{ id: 'pl-root', kind: 'root', path: root, firstSeenAt: 1, lastWriteAt: null }]
    }, 'server.mjs:1:1')
    expect(res1).toMatchObject({ kind: 'found', placeId: 'pl-root', line: 1, path: join(root, 'server.mjs') })

    const res2 = await resolveThreadPath({
      thread: { rootPath: root },
      turnCwd: null,
      places: [{ id: 'pl-root', kind: 'root', path: root, firstSeenAt: 1, lastWriteAt: null }]
    }, 'public/index.html')
    expect(res2).toMatchObject({ kind: 'found', placeId: 'pl-root', path: join(root, 'public', 'index.html') })
  })

  it('authorizes thread:<projectId> roots across forward/backslash spellings while refusing outside folders', async () => {
    const root = makeTempDir('oxe-fs-root-')
    const outside = makeTempDir('oxe-fs-outside-')
    writeFileSync(join(root, 'server.mjs'), 'console.log(1)\n')
    writeFileSync(join(outside, 'secret.txt'), 'secret\n')

    const db = openInMemoryDatabase()
    try {
      const project = await new ThreadProjectService(db).add(root)
      const workspaceId = `thread:${project.projectId}`
      const resolver = workspaceRootResolver(db)
      const forwardSlashRoot = root.replace(/\\/g, '/')
      expect(resolver(workspaceId, forwardSlashRoot)).toBe(project.contexts[0].rootPath)
      expect(resolver(workspaceId, outside)).toBeNull()

      const fsService = new FileSystemService(resolver)
      await expect(fsService.probePaths({
        workspaceId,
        rootPath: forwardSlashRoot,
        relativePaths: ['server.mjs', 'missing.mjs']
      })).resolves.toEqual(['file', 'missing'])

      await expect(fsService.probePaths({
        workspaceId,
        rootPath: outside,
        relativePaths: ['secret.txt']
      })).rejects.toThrow()
    } finally {
      db.close()
    }
  })
})

describe('Item 6 · Bounded terminal & PTY shutdown timeouts', () => {
  it.each([true, false])('bounds daemon shutdown even when shell exits are pending (exit delivered=%s)', async deliverExit => {
    vi.useFakeTimers()
    const db = openInMemoryDatabase()
    try {
      const workspace = new WorkspaceService(db).create({ rootPath: process.cwd(), layout: '1x1', autoStart: false })
      const daemon: DaemonPtyModule = {
        mode: 'daemon',
        spawn: vi.fn(() => {
          const exits: Array<(ev: { exitCode: number }) => void> = []
          return {
            pid: 0,
            process: 'pwsh',
            cols: 80,
            rows: 24,
            handleFlowControl: false,
            write: vi.fn(),
            resize: vi.fn(),
            clear: vi.fn(),
            pause: vi.fn(),
            resume: vi.fn(),
            kill: vi.fn(() => { if (deliverExit) for (const fn of exits) fn({ exitCode: 0 }) }),
            onData: vi.fn(() => ({ dispose: vi.fn() })),
            onExit: vi.fn((fn: (ev: { exitCode: number }) => void) => { exits.push(fn); return { dispose: vi.fn() } })
          }
        }),
        listSessions: vi.fn(async () => []),
        attachSession: vi.fn(),
        detachClient: vi.fn(() => new Promise<void>(() => undefined)),
        shutdown: vi.fn(() => new Promise<{ terminated: number }>(() => undefined)),
        dispose: vi.fn()
      }
      const manager = new TerminalManager(db, { platform: 'win32', pty: daemon, daemon })
      manager.setAgentsFullAccess(false)
      await manager.start({ workspaceId: workspace.id, paneId: workspace.panes[0].id })

      let resolved = false
      const done = manager.stopAllAndDrain({ deadlineMs: 400 }).then(() => { resolved = true })
      expect(daemon.shutdown).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(450)
      await done
      expect(resolved).toBe(true)
      expect(daemon.dispose).toHaveBeenCalledTimes(1)
    } finally {
      db.close()
    }
  })

  it('DaemonPtyClient.shutdown times out and detaches when a daemon never responds', async () => {
    const endpoint = process.platform === 'win32'
      ? `\\\\.\\pipe\\oxe-test-hang-${Date.now()}-${Math.random().toString(36).slice(2)}`
      : join(makeTempDir('oxe-daemon-sock-'), 'daemon.sock')
    const server = createServer(socket => {
      let buf = ''
      socket.setEncoding('utf8')
      socket.on('data', chunk => {
        buf += chunk
        const idx = buf.indexOf('\n')
        if (idx >= 0) {
          const line = buf.slice(0, idx)
          buf = buf.slice(idx + 1)
          const req = JSON.parse(line) as { id: number; type: string }
          if (req.type === 'hello') {
            socket.write(`${JSON.stringify({ id: req.id, ok: true, result: { protocolVersion: 1, pid: process.pid } })}\n`)
          }
          // Intentionally never reply to 'shutdown'
        }
      })
    })
    await new Promise<void>(resolve => server.listen(endpoint, resolve))
    try {
      const client = new DaemonPtyClient({ endpoint, token: 'test-token', connectTimeoutMs: 1_000 })
      await client.connect()
      expect(client.supportsCheckedWorktreeDiff).toBe(false)
      const started = Date.now()
      await expect(client.shutdown(120)).rejects.toThrow(/timed out/i)
      expect(Date.now() - started).toBeLessThan(1_500)
      expect(client.connected).toBe(false)
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('utilityPtyModule.dispose ends all hosted PTYs immediately even if host does not emit onExit', () => {
    const kills = vi.fn()
    const host: PtyHostProcess = {
      postMessage: (_req: PtyHostRequest) => undefined,
      onMessage: (_cb: (ev: PtyHostEvent) => void) => undefined,
      onExit: (_cb: (code: number) => void) => undefined,
      kill: kills
    }
    const mod = utilityPtyModule(() => host)
    const pty = mod.spawn('pwsh.exe', [], { cols: 80, rows: 24 })
    const exitCodes: number[] = []
    pty.onExit(({ exitCode }) => exitCodes.push(exitCode))
    mod.dispose()
    expect(kills).toHaveBeenCalledTimes(1)
    expect(exitCodes).toEqual([HOST_GONE_EXIT_CODE])
  })
})
