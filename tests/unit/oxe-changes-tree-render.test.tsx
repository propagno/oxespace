// OXE-509 · The Changes panel's file tree on a large change set: only the rows in view are mounted, and the tree still
// behaves as one tree (keyboard, roving tab stop, aria, selection). The heavy probe's change set: 300 modified files in
// 25 folders under src/ (the probe's i × 16 lands on even folders only) and 100 new files under untracked/ (427 rows).
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useMemo, useState, type ReactElement } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { GitDiffSummaryFile } from '../../shared/types/git'
import { ChangesTree, VIRTUAL_TREE_MIN_ROWS, type RenderTreeRow } from '../../src/components/Changes/ChangesTree'
import { buildChangeTree, treeWindow, visibleTreeRows } from '../../src/components/Changes/changesModel'
import { useWorkspaceStore } from '../../src/store/workspace.store'
import type { Workspace } from '../../shared/types/workspace'
import { preloadOxe } from '../acceptance/f4/crf4-8-preload'

vi.mock('../../src/hooks/useGitBranch', () => ({ useGitBranch: () => ({ branch: 'main', detached: false, shortSha: null, error: null }) }))

afterEach(() => { cleanup(); vi.restoreAllMocks() })

function heavyFiles(): GitDiffSummaryFile[] {
  const files: GitDiffSummaryFile[] = []
  for (let i = 0; i < 300; i++) {
    const n = i * 16
    files.push({ path: `src/dir-${String(n % 50).padStart(2, '0')}/heavyfile-${String(n).padStart(4, '0')}.ts`, status: 'M', additions: 2, deletions: 0, binary: false } as GitDiffSummaryFile)
  }
  for (let i = 0; i < 100; i++) files.push({ path: `untracked/newfile-${i}.ts`, status: 'A', additions: 1, deletions: 0, binary: false } as GitDiffSummaryFile)
  return files
}

function smallFiles(): GitDiffSummaryFile[] {
  return Array.from({ length: 20 }, (_, i) => ({ path: `src/part-${i % 3}/file-${i}.ts`, status: 'M', additions: 1, deletions: 1, binary: false }) as GitDiffSummaryFile)
}

/** The panel's row markup, reduced to what the tree relies on (the real TreeRow is covered by the panel test below). */
function rowRenderer(selected: string | null, onToggle: (path: string) => void, onSelect: (path: string) => void): RenderTreeRow {
  return (node, depth, open, place) => <button type="button" role="treeitem" aria-level={depth + 1} title={node.path}
    aria-expanded={node.kind === 'dir' ? open : undefined} aria-selected={node.kind === 'file' ? selected === node.path : undefined}
    onClick={() => node.kind === 'dir' ? onToggle(node.path) : onSelect(node.path)}
    {...(place ? { 'data-row-index': place.index, 'aria-posinset': place.posinset, 'aria-setsize': place.setsize } : {})}>{node.name}</button>
}

/** The tree with the panel's state around it: folders collapse on click, a click on a file selects it. */
function Harness({ files, initial = null, onSelect }: { files: GitDiffSummaryFile[]; initial?: string | null; onSelect?: (path: string) => void }): ReactElement {
  const tree = useMemo(() => buildChangeTree(files), [files])
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<string | null>(initial)
  const toggle = (path: string): void => setCollapsed(value => { const next = new Set(value); if (next.has(path)) next.delete(path); else next.add(path); return next })
  const select = (path: string): void => { setSelected(path); onSelect?.(path) }
  return <ChangesTree tree={tree} collapsed={collapsed} selected={selected} label="Changed files" renderRow={rowRenderer(selected, toggle, select)} />
}

function renderTree(files: GitDiffSummaryFile[], selected: string | null = null, onSelect = vi.fn()): { tree: HTMLElement; rerender: (selected: string | null) => void } {
  const view = render(<Harness files={files} initial={selected} onSelect={onSelect} />)
  return { tree: screen.getByRole('tree', { name: 'Changed files' }), rerender: next => { view.unmount(); render(<Harness files={files} initial={next} onSelect={onSelect} />) } }
}

const rowsOf = (tree: HTMLElement): HTMLElement[] => Array.from(tree.querySelectorAll<HTMLElement>('[role="treeitem"]'))
const focused = (): HTMLElement => document.activeElement as HTMLElement

/** jsdom has no layout: give the tree a scroll position and announce it, as the browser would. */
function scrollTo(tree: HTMLElement, top: number): void {
  Object.defineProperty(tree, 'scrollTop', { configurable: true, value: top, writable: true })
  fireEvent.scroll(tree)
}

describe('OXE-509 · the changed-files tree on a large change set', () => {
  test('the rows model lists what is on screen and the window covers the viewport plus the overscan', () => {
    const rows = visibleTreeRows(buildChangeTree(heavyFiles()), new Set())
    expect(rows).toHaveLength(427)
    expect(rows[0]).toMatchObject({ depth: 0, posinset: 1, setsize: 2, open: true })
    expect(rows[0].node.path).toBe('src')
    expect(rows[1]).toMatchObject({ depth: 1, posinset: 1, setsize: 25 })
    expect(rows[2].node.path).toBe('src/dir-00/heavyfile-0000.ts')
    expect(visibleTreeRows(buildChangeTree(heavyFiles()), new Set(['src']))).toHaveLength(102)
    expect(treeWindow(452, 28, 0, 560, 12)).toEqual({ start: 0, end: 32 })
    expect(treeWindow(452, 28, 2800, 560, 12)).toEqual({ start: 88, end: 132 })
    expect(treeWindow(452, 28, 99_999, 560, 12)).toEqual({ start: 440, end: 452 })
  })

  test('a large change set mounts only the rows in view', () => {
    const { tree } = renderTree(heavyFiles())
    const rows = rowsOf(tree)
    expect(rows.length).toBeGreaterThan(10)
    expect(rows.length).toBeLessThan(VIRTUAL_TREE_MIN_ROWS)
    expect(screen.getByRole('treeitem', { name: /heavyfile-0000\.ts/ })).toBeInTheDocument()
    // Every mounted row says where it sits, since its siblings may not be mounted.
    for (const row of rows) {
      expect(row).toHaveAttribute('aria-level')
      expect(row).toHaveAttribute('aria-posinset')
      expect(row).toHaveAttribute('aria-setsize')
    }
    expect(screen.getByRole('treeitem', { name: 'src' })).toHaveAttribute('aria-expanded', 'true')
    // The spacer stands for the rows left out, so the scroll height is the whole tree's.
    const gaps = Array.from(tree.querySelectorAll<HTMLElement>('li[aria-hidden="true"]'))
    const spacer = gaps.reduce((sum, gap) => sum + parseFloat(gap.style.height), 0)
    expect(spacer).toBe((427 - rows.length) * 28)
    // One tab stop.
    expect(rows.filter(row => row.tabIndex === 0)).toHaveLength(1)
  })

  test('scrolling mounts the rows that come into view and keeps the count bounded', () => {
    const { tree } = renderTree(heavyFiles())
    scrollTo(tree, 320 * 28)
    const rows = rowsOf(tree)
    expect(rows.length).toBeLessThan(VIRTUAL_TREE_MIN_ROWS)
    expect(screen.getByRole('treeitem', { name: 'untracked' })).toBeInTheDocument()
    expect(screen.queryByRole('treeitem', { name: /heavyfile-0000\.ts/ })).toBeNull()
  })

  test('keyboard moves through a large tree and scrolls the focused row into view', async () => {
    const { tree } = renderTree(heavyFiles())
    const first = screen.getByRole('treeitem', { name: 'src' })
    act(() => first.focus())
    fireEvent.keyDown(first, { key: 'End' })
    await waitFor(() => expect(focused()).toHaveAttribute('title', 'untracked/newfile-99.ts'))
    expect(focused()).toHaveAttribute('aria-level', '2')
    expect(focused()).toHaveAttribute('aria-posinset', '100')
    // ← from a file goes to its folder, 100 rows up and out of the mounted window.
    fireEvent.keyDown(focused(), { key: 'ArrowLeft' })
    await waitFor(() => expect(focused()).toHaveAttribute('title', 'untracked'))
    fireEvent.keyDown(focused(), { key: 'Home' })
    await waitFor(() => expect(focused()).toBe(screen.getByRole('treeitem', { name: 'src' })))
    // ↓ walks row by row past the first window.
    for (let step = 0; step < 60; step++) fireEvent.keyDown(focused(), { key: 'ArrowDown' })
    await waitFor(() => expect(focused()).toHaveAttribute('data-row-index', '60'))
    fireEvent.keyDown(focused(), { key: 'ArrowUp' })
    await waitFor(() => expect(focused()).toHaveAttribute('data-row-index', '59'))
    // The focused row is the single tab stop.
    await waitFor(() => expect(rowsOf(tree).filter(row => row.tabIndex === 0)).toEqual([focused()]))
  })

  test('a folder collapses and expands from the keyboard in a large tree', async () => {
    renderTree(heavyFiles())
    const folder = screen.getByRole('treeitem', { name: 'dir-00' })
    act(() => folder.focus())
    fireEvent.keyDown(folder, { key: 'ArrowLeft' })
    expect(screen.getByRole('treeitem', { name: 'dir-00' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('treeitem', { name: 'heavyfile-0000.ts' })).toBeNull()
    fireEvent.keyDown(screen.getByRole('treeitem', { name: 'dir-00' }), { key: 'ArrowRight' })
    expect(screen.getByRole('treeitem', { name: 'dir-00' })).toHaveAttribute('aria-expanded', 'true')
    fireEvent.keyDown(screen.getByRole('treeitem', { name: 'dir-00' }), { key: 'ArrowRight' })
    await waitFor(() => expect(focused()).toHaveAttribute('title', 'src/dir-00/heavyfile-0000.ts'))
  })

  test('the selected file is mounted and stays the tab stop wherever it is', () => {
    const { tree, rerender } = renderTree(heavyFiles(), 'untracked/newfile-99.ts')
    const selected = screen.getByRole('treeitem', { name: /newfile-99\.ts/ })
    expect(selected).toHaveAttribute('aria-selected', 'true')
    expect(selected.tabIndex).toBe(0)
    expect(rowsOf(tree).length).toBeLessThan(VIRTUAL_TREE_MIN_ROWS)
    // A selection far from the viewport (‹ › or a request) is mounted too.
    rerender('src/dir-30/heavyfile-2480.ts')
    expect(screen.getByRole('treeitem', { name: 'heavyfile-2480.ts' })).toHaveAttribute('aria-selected', 'true')
  })

  test('the focused row keeps focus when the wheel scrolls it away', () => {
    const { tree } = renderTree(heavyFiles())
    const row = screen.getByRole('treeitem', { name: /heavyfile-0000\.ts/ })
    act(() => row.focus())
    scrollTo(tree, 300 * 28)
    expect(screen.getByRole('treeitem', { name: /heavyfile-0000\.ts/ })).toBe(row)
    expect(focused()).toBe(row)
  })

  test('clicking a mounted file selects it', () => {
    const onSelect = vi.fn()
    renderTree(heavyFiles(), null, onSelect)
    fireEvent.click(screen.getByRole('treeitem', { name: 'heavyfile-0400.ts' }))
    expect(onSelect).toHaveBeenCalledWith('src/dir-00/heavyfile-0400.ts')
    expect(screen.getByRole('treeitem', { name: 'heavyfile-0400.ts' })).toHaveAttribute('aria-selected', 'true')
  })

  test('a small change set keeps every row in the DOM, nested as before', () => {
    const { tree } = renderTree(smallFiles())
    const rows = rowsOf(tree)
    expect(rows).toHaveLength(visibleTreeRows(buildChangeTree(smallFiles()), new Set()).length)
    expect(rows.some(row => row.hasAttribute('data-row-index'))).toBe(false)
    expect(tree.querySelectorAll('li[aria-hidden="true"]')).toHaveLength(0)
    expect(tree.querySelectorAll('ul[role="none"]').length).toBeGreaterThan(0)
  })

  test('the Changes panel lists the first file of a 400-file change set with a bounded tree', async () => {
    const files = heavyFiles()
    preloadOxe({
      'git.getBranch': () => ({ branch: 'main', shortSha: null }),
      'git.getDiffSummary': () => ({ files, additions: 400, deletions: 0, compiledAt: 1 }),
      'git.getFileOriginal': () => ({ content: '', truncated: false }),
      'fs.readFile': () => ({ content: '' }),
      'github.listBranches': () => [],
      'github.listWorktrees': () => [],
      'github.resolveWorktreeBase': () => ({ baseRef: 'main' })
    })
    const workspace = { id: 'ws-1', name: 'demo', rootPath: '/repo', defaultShellProfileId: null, panes: [] } as unknown as Workspace
    useWorkspaceStore.setState({ workspaces: [workspace], activeWorkspaceId: 'ws-1', shellProfiles: [] })
    const { ChangesPanel } = await import('../../src/components/Changes/ChangesPanel')
    render(<ChangesPanel workspaceId="ws-1" rootPath="/repo" />)
    const tree = await screen.findByRole('tree', { name: 'Changed files' }, { timeout: 10_000 })
    await waitFor(() => expect(screen.getByRole('treeitem', { name: /heavyfile-0000\.ts/ })).toHaveAttribute('aria-selected', 'true'))
    expect(rowsOf(tree).length).toBeLessThan(VIRTUAL_TREE_MIN_ROWS)
    // ‹ › still walk every file, mounted or not.
    fireEvent.click(screen.getAllByRole('button', { name: 'Next file' })[0])
    await waitFor(() => expect(screen.getByRole('treeitem', { name: /heavyfile-0400\.ts/ })).toHaveAttribute('aria-selected', 'true'))
  })
})

// OXE-509 · the files come first: the branch and worktree lists only fill the pickers, so they start after the first
// summary instead of competing with its git processes, on the first open of a checkout too.
describe('OXE-509 · the Changes panel asks for the summary before the branch lists', () => {
  const workspace = { id: 'ws-1', name: 'demo', rootPath: '/repo', defaultShellProfileId: null, panes: [] } as unknown as Workspace
  const order = (invoked: Array<[string, unknown[]]>, key: string): number => invoked.findIndex(([name]) => name === key)

  test('first open: the worktree base starts the summary, the files show while the branch lists are still pending', async () => {
    const files = heavyFiles()
    const ipc = preloadOxe({
      'git.getBranch': () => ({ branch: 'feat/x', shortSha: null }),
      'git.getDiffSummary': () => ({ files, additions: 400, deletions: 0, compiledAt: 1 }),
      'git.getFileOriginal': () => ({ content: '', truncated: false }),
      'fs.readFile': () => ({ content: '' }),
      'github.listBranches': () => new Promise(() => undefined),
      'github.listWorktrees': () => new Promise(() => undefined),
      'github.resolveWorktreeBase': () => ({ baseRef: 'main' })
    })
    useWorkspaceStore.setState({ workspaces: [workspace], activeWorkspaceId: 'ws-1', shellProfiles: [] })
    const { ChangesPanel } = await import('../../src/components/Changes/ChangesPanel')
    render(<ChangesPanel workspaceId="ws-1" rootPath="/cold-repo" />)
    await waitFor(() => expect(screen.getByRole('treeitem', { name: /heavyfile-0000\.ts/ })).toHaveAttribute('aria-selected', 'true'))
    const summary = order(ipc.invoked, 'git.getDiffSummary')
    expect(ipc.invoked[summary][1][0]).toMatchObject({ rootPath: '/cold-repo', base: 'main', mode: 'merge-base' })
    expect(order(ipc.invoked, 'github.resolveWorktreeBase')).toBeLessThan(summary)
    // The lists start only after the summary has settled.
    await waitFor(() => expect(order(ipc.invoked, 'github.listBranches')).toBeGreaterThan(summary))
    expect(order(ipc.invoked, 'github.listWorktrees')).toBeGreaterThan(summary)
  })

  test('a later open asks for the remembered base at once, before any list', async () => {
    const files = smallFiles()
    const ipc = preloadOxe({
      'git.getBranch': () => ({ branch: 'feat/x', shortSha: null }),
      'git.getDiffSummary': () => ({ files, additions: 20, deletions: 20, compiledAt: 1 }),
      'git.getFileOriginal': () => ({ content: '', truncated: false }),
      'fs.readFile': () => ({ content: '' }),
      'github.listBranches': () => [{ name: 'main', remote: false }],
      'github.listWorktrees': () => [],
      'github.resolveWorktreeBase': () => ({ baseRef: 'main' })
    })
    useWorkspaceStore.setState({ workspaces: [workspace], activeWorkspaceId: 'ws-1', shellProfiles: [] })
    const { ChangesPanel } = await import('../../src/components/Changes/ChangesPanel')
    const first = render(<ChangesPanel workspaceId="ws-1" rootPath="/warm-repo" />)
    await screen.findByRole('treeitem', { name: /file-0\.ts/ }, { timeout: 10_000 })
    await waitFor(() => expect(order(ipc.invoked, 'github.listBranches')).toBeGreaterThan(-1))
    first.unmount()
    ipc.invoked.length = 0
    render(<ChangesPanel workspaceId="ws-1" rootPath="/warm-repo" />)
    await screen.findByRole('treeitem', { name: /file-0\.ts/ }, { timeout: 10_000 })
    const summary = order(ipc.invoked, 'git.getDiffSummary')
    expect(summary).toBeGreaterThan(-1)
    expect(ipc.invoked[summary][1][0]).toMatchObject({ base: 'main' })
    await waitFor(() => expect(order(ipc.invoked, 'github.listBranches')).toBeGreaterThan(summary))
    expect(order(ipc.invoked, 'github.resolveWorktreeBase')).toBeGreaterThan(summary)
    // The lists agree with the remembered base: one summary, no reload.
    await waitFor(() => expect(order(ipc.invoked, 'github.listWorktrees')).toBeGreaterThan(summary))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(ipc.invoked.filter(([name]) => name === 'git.getDiffSummary')).toHaveLength(1)
  })

  test('when the lists choose another base, the summary is read again for it', async () => {
    const ipc = preloadOxe({
      'git.getBranch': () => ({ branch: 'feat/x', shortSha: null }),
      'git.getDiffSummary': (input: unknown) => ({ files: [{ path: `src/${(input as { base: string }).base}.ts`, status: 'M', additions: 1, deletions: 0, binary: false }], additions: 1, deletions: 0, compiledAt: 1 }),
      'git.getFileOriginal': () => ({ content: '', truncated: false }),
      'fs.readFile': () => ({ content: '' }),
      // The worktree base is not a branch the lists know: chooseBase falls back to main, as before.
      'github.listBranches': () => [{ name: 'main', remote: false }],
      'github.listWorktrees': () => [],
      'github.resolveWorktreeBase': () => ({ baseRef: 'gone-base' })
    })
    useWorkspaceStore.setState({ workspaces: [workspace], activeWorkspaceId: 'ws-1', shellProfiles: [] })
    const { ChangesPanel } = await import('../../src/components/Changes/ChangesPanel')
    render(<ChangesPanel workspaceId="ws-1" rootPath="/moved-repo" />)
    await screen.findByRole('treeitem', { name: /main\.ts/ }, { timeout: 10_000 })
    const bases = ipc.invoked.filter(([name]) => name === 'git.getDiffSummary').map(([, args]) => (args[0] as { base: string }).base)
    expect(bases).toEqual(['gone-base', 'main'])
    expect(screen.queryByRole('treeitem', { name: /gone-base\.ts/ })).toBeNull()
  })
})
