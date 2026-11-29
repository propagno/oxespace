/**
 * OXE-541 · On 1.6.3 an Antigravity pane printed words with a slash ("concluir/criar", "release/1.6.3", "8/9"), and the
 * terminal's link check listed each of their "folders" through `fs:list-tree`: one call per folder, per pane, every
 * 10 s, and main threw (and Electron logged) ENOENT for each word. Now only path-like tokens are checked, with one
 * batched `fs:probe-paths` call shared by every pane, and a missing path is an answer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileProbeKind } from '../../shared/types/filesystem'
import { findPathsInLine, looksLikeFilePath } from '../../src/components/Terminal/terminalPathLinks'
import { attach } from '../../src/components/Terminal/terminalPathsAttach'
import { inlinePathExists } from '../../src/components/Threads/threadInlinePath'
import { FILE_PROBE_TTL_MS, probeFileKind, resetFileProbeForTest } from '../../src/lib/fileProbe'
import { parseProjectPath } from '../../src/lib/projectPath'
import { useWorkspaceStore } from '../../src/store/workspace.store'

const ROOT = '/home/a/project'
/** What the Antigravity agent printed (words from the person's run), plus one real file and one missing one. */
const LINE = 'Vou concluir/criar o stub em OxeCode/stub, propagno/oxespace release/1.6.3 passo 8/9 OXE-445/.oxe/STATE.md e src/app.ts:12'

type Provide = (lineNumber: number, callback: (links: Array<{ text: string }> | undefined) => void) => void

function fakePane(line: string): { terminal: never; provide: () => Promise<string[]> } {
  let provider: Provide | null = null
  const terminal = {
    buffer: { active: { getLine: () => ({ translateToString: () => line }) } },
    registerLinkProvider: (value: { provideLinks: Provide }) => { provider = value.provideLinks; return { dispose: () => { provider = null } } }
  }
  return {
    terminal: terminal as never,
    provide: () => new Promise(resolve => provider!(1, links => resolve((links ?? []).map(link => link.text))))
  }
}

let probePaths: ReturnType<typeof vi.fn>
let listTree: ReturnType<typeof vi.fn>
let disk: Record<string, FileProbeKind>

beforeEach(() => {
  resetFileProbeForTest()
  disk = { 'src/app.ts': 'file', src: 'directory' }
  probePaths = vi.fn(async ({ relativePaths }: { relativePaths: string[] }) => relativePaths.map(path => disk[path] ?? 'missing'))
  listTree = vi.fn(async () => { throw new Error('ENOENT: no such file or directory, realpath') })
  Object.assign(window, { oxe: { fs: { probePaths, listTree } } })
  useWorkspaceStore.setState({ workspaces: [{ id: 'ws-1', rootPath: ROOT } as never] })
})

afterEach(() => {
  resetFileProbeForTest()
  vi.useRealTimers()
})

describe('terminal path links probe only path-like tokens', () => {
  it('takes no word with a slash for a file, keeps real paths, extensionless names and dotfiles', () => {
    expect(findPathsInLine(LINE, ROOT).map(found => found.text)).toEqual(['OXE-445/.oxe/STATE.md', 'src/app.ts:12'])
    for (const word of ['concluir/criar', 'OxeCode/stub', 'propagno/oxespace', 'release/1.6.3', '8/9', 'src/components']) {
      expect(looksLikeFilePath(word), word).toBe(false)
    }
    for (const path of ['src/app.ts', 'docs/Makefile', 'config/.env', 'a/b.h', 'pkg/README']) expect(looksLikeFilePath(path), path).toBe(true)
  })

  it('counts the IPC: before, 7 folder listings per pane (6 of them ENOENT); now one probe for 4 panes, none on a repeat hover', async () => {
    // Before: every token parseProjectPath took listed its folder, per pane (terminalPathsAttach's old dirCache).
    const before = new Set(LINE.split(/\s+/).map(token => parseProjectPath(token.replace(/[.,:]+$/, ''), ROOT)).filter(Boolean)
      .map(path => path!.relativePath.includes('/') ? path!.relativePath.slice(0, path!.relativePath.lastIndexOf('/')) : ''))
    expect([...before].sort()).toEqual(['8', 'OXE-445/.oxe', 'OxeCode', 'concluir', 'propagno', 'release', 'src'])

    const panes = Array.from({ length: 4 }, () => fakePane(LINE))
    const handles = panes.map(pane => attach(pane.terminal, document.createElement('div'), 'ws-1'))
    const links = await Promise.all(panes.map(pane => pane.provide()))
    expect(links).toEqual(Array(4).fill(['src/app.ts:12']))
    expect(probePaths).toHaveBeenCalledTimes(1)
    expect(probePaths).toHaveBeenCalledWith({ workspaceId: 'ws-1', rootPath: ROOT, relativePaths: ['OXE-445/.oxe/STATE.md', 'src/app.ts'] })
    expect(listTree).not.toHaveBeenCalled()

    // Hovering the same output again, in any pane, asks nothing.
    await Promise.all(panes.map(pane => pane.provide()))
    expect(probePaths).toHaveBeenCalledTimes(1)
    handles.forEach(handle => handle.dispose())
  })

  it('shares answers between panes for 10 s, then asks once again', async () => {
    let clock = 1_000
    resetFileProbeForTest(() => clock)
    expect(await probeFileKind('ws-1', ROOT, 'src/new.ts')).toBe('missing')
    disk['src/new.ts'] = 'file'
    expect(await probeFileKind('ws-1', ROOT, 'src/new.ts')).toBe('missing')
    expect(probePaths).toHaveBeenCalledTimes(1)
    clock += FILE_PROBE_TTL_MS
    expect(await probeFileKind('ws-1', ROOT, 'src/new.ts')).toBe('file')
    expect(probePaths).toHaveBeenCalledTimes(2)
  })

  it('turns a refused root into "unknown" without throwing, and a chat path that is not there into false', async () => {
    probePaths.mockRejectedValueOnce(new Error('Workspace ws-x not found'))
    await expect(probeFileKind('ws-x', ROOT, 'src/app.ts')).resolves.toBeNull()
    await expect(inlinePathExists('ws-1', { root: ROOT, relativePath: 'concluir/criar.md' })).resolves.toBe(false)
    await expect(inlinePathExists('ws-1', { root: ROOT, relativePath: 'src/app.ts' })).resolves.toBe(true)
    expect(listTree).not.toHaveBeenCalled()
  })
})
