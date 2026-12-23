import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ThreadEvent, ThreadSnapshot } from '../shared/types/thread'
import { changeSummary, threadChanges, turnChanges } from '../src/components/Threads/threadChanges'
import { parseThreadPatch, splitThreadPatch } from '../shared/threadPatch'
import { ThreadChangesPanel } from '../src/components/Threads/ThreadChangesPanel'
import { ThreadActivityGroup } from '../src/components/Threads/ThreadActivityGroup'
import { ThreadFileActivity, ThreadInlineEvidence } from '../src/components/Threads/ThreadFileActivity'

afterEach(cleanup)
const patch = '--- a/file.ts\n+++ b/file.ts\n@@ -8,2 +8,2 @@\n-old\n+new\n context\n'
function tool(id: string): ThreadEvent { return { type: 'tool', id, name: 'fileChange', state: 'completed', detail: 'file.ts', files: [{ path: '/repo/file.ts', kind: 'update', state: 'completed', source: 'native-patch', artifactId: id, additions: 1, deletions: 1 }] } }
const thread: ThreadSnapshot['thread'] = { id: 't', workspaceId: 'ws', projectId: 'p', rootPath: '/repo', provider: 'codex', nativeSessionId: null, title: 'Review', pinned: false, status: 'idle', createdAt: 1, updatedAt: 1 }
describe('transparent file changes', () => {
  it('reviews the selected edit inline and opens current content only on the editor action', async () => {
    const event = tool('first')
    if (event.type !== 'tool') throw Error('Expected tool')
    event.files!.push({ ...event.files![0], path: '/repo/other.ts', artifactId: 'second' })
    const artifact = vi.fn().mockResolvedValue({ content: patch, source: 'native-patch' })
    const onOpen = vi.fn()
    const previous = Object.getOwnPropertyDescriptor(window, 'oxe')
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { artifact } } })
    try {
      const user = userEvent.setup()
      render(<ThreadFileActivity event={event} root="/repo" threadId="t" workspaceId="ws" onOpen={onOpen} />)
      expect(artifact).not.toHaveBeenCalled()
      const edited = screen.getByRole('button', { name: /Edited\s*other\.ts/ })
      expect(edited).toHaveAttribute('aria-expanded', 'false')
      await user.click(edited)
      expect(edited).toHaveAttribute('aria-expanded', 'true')
      expect(await screen.findByText('− old')).toBeVisible()
      expect(screen.getByText('+ new')).toBeVisible()
      expect(artifact).toHaveBeenCalledWith('t', 'second')
      await user.keyboard('{Enter}')
      expect(screen.queryByText('+ new')).toBeNull()
      await user.click(screen.getAllByText('+1')[1])
      expect(await screen.findByText('+ new')).toBeVisible()
      expect(onOpen).not.toHaveBeenCalled()
      await user.click(screen.getByRole('button', { name: /Open in editor.*other\.ts/ }))
      expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ file: event.files![1] }))
    } finally {
      if (previous) Object.defineProperty(window, 'oxe', previous)
      else Reflect.deleteProperty(window, 'oxe')
    }
  })

  it('retains file navigation when there is no recorded diff', () => {
    const event = tool('plain')
    if (event.type !== 'tool') throw Error('Expected tool')
    delete event.files![0].artifactId
    const onOpen = vi.fn()
    render(<ThreadFileActivity event={event} root="/repo" threadId="t" onOpen={onOpen} />)
    fireEvent.click(screen.getByText('file.ts'))
    expect(onOpen).toHaveBeenCalledOnce()
  })

  it('opens the recorded diff from a single-file step too', () => {
    const event = tool('one')
    if (event.type !== 'tool') throw Error('Expected tool')
    const { container } = render(<ThreadActivityGroup events={[event]} mode="normal" rootPath="/repo" threadId="t" />)
    const pill = screen.getByText('file.ts')
    fireEvent.click(pill)
    expect(container.querySelector('.thread-inline-evidence')).toBeInTheDocument()
    fireEvent.click(pill)
    expect(container.querySelector('.thread-inline-evidence')).toBeNull()
  })

  it('drops the previous artifact immediately on a change of evidence', async () => {
    const previous = Object.getOwnPropertyDescriptor(window, 'oxe')
    const artifact = vi.fn().mockResolvedValueOnce({ content: 'first evidence', source: 'tool-input' })
      .mockResolvedValueOnce({ content: 'second evidence', source: 'tool-input' })
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { artifact } } })
    try {
      const view = render(<ThreadInlineEvidence threadId="t" artifactId="a" />)
      expect(await screen.findByText('first evidence')).toBeVisible()
      view.rerender(<ThreadInlineEvidence threadId="t" artifactId="b" />)
      expect(screen.queryByText('first evidence')).toBeNull()
      expect(await screen.findByText('second evidence')).toBeVisible()
    } finally {
      if (previous) Object.defineProperty(window, 'oxe', previous)
      else Reflect.deleteProperty(window, 'oxe')
    }
  })

  it('counts hunk lines correctly, including removed content that starts with dashes', () => {
    expect(parseThreadPatch(patch)).toMatchObject({ additions: 1, deletions: 1, hunks: [{ lines: [{ oldLineNo: 8, newLineNo: null }, { oldLineNo: null, newLineNo: 8 }, { oldLineNo: 9, newLineNo: 9 }] }] })
    expect(parseThreadPatch('@@ -1 +1 @@\n----\n++++\n')).toMatchObject({ additions: 1, deletions: 1 })
    expect(parseThreadPatch('--- a\n+++ b')).toMatchObject({ additions: 0, deletions: 0, hunks: [] })
  })
  it('does not add repeated edits as net turn totals or treat tool inputs as verified patches', () => {
    expect(changeSummary(threadChanges([tool('one')]))).toMatchObject({ files: 1, exact: true, additions: 1 })
    expect(changeSummary(threadChanges([tool('one'), tool('two')]))).toMatchObject({ files: 1, operations: 2, exact: false, additions: undefined })
    const event = tool('input')
    if (event.type === 'tool') event.files![0].source = 'tool-input'
    expect(changeSummary(threadChanges([event])).exact).toBe(false)
    const aggregate = { type: 'turn-diff' as const, id: 'turn-diff:turn', turnId: 'turn', files: [{ path: 'file.ts', kind: 'update' as const, source: 'native-patch' as const, state: 'completed' as const, additions: 2, deletions: 1 }] }
    expect(changeSummary(turnChanges([tool('one'), tool('two'), aggregate]))).toMatchObject({ exact: true, files: 1, additions: 2, deletions: 1 })
    const observation: ThreadEvent = { type: 'turn-diff', id: 'verified-diff:turn', turnId: 'turn', files: [{ path: 'README.md', kind: 'update', source: 'working-tree-observation', state: 'completed' }] }
    expect(turnChanges([aggregate, observation]).map(entry => entry.file.path)).toEqual(['file.ts', 'README.md'])
  })
  it('opens a large file manifest incrementally through its last path', () => {
    const event = tool('many')
    if (event.type !== 'tool') throw Error('Expected tool')
    event.files = Array.from({ length: 101 }, (_, i) => ({ path: '/repo/file-' + i + '.ts', kind: 'update' }))
    render(<ThreadFileActivity event={event} root="/repo" threadId="t" onOpen={() => {}} />)
    expect(screen.queryByText('file-100.ts')).toBeNull()
    fireEvent.click(screen.getByText('50 / 101'))
    fireEvent.click(screen.getByText('100 / 101'))
    expect(screen.getByText('file-100.ts')).toBeVisible()
    fireEvent.click(screen.getByText('101 / 101'))
    expect(screen.queryByText('file-100.ts')).toBeNull()
  })

  it('explains why a file operation failed instead of showing only an ambiguous status', () => {
    const event = tool('failed')
    if (event.type === 'tool') {
      event.state = 'failed'
      event.output = 'Interrupted because OXESpace restarted before this operation completed.'
      event.files![0].state = 'failed'
    }
    render(<ThreadFileActivity event={event as Extract<ThreadEvent, { type: 'tool' }>} root="/repo" threadId="t" onOpen={() => {}} />)
    expect(screen.getByRole('alert')).toHaveTextContent('OXESpace restarted')
    expect(screen.getByText('Failed')).toBeVisible()
  })
  it('splits provider aggregate patches, retaining deletes, renames and binary file identities', () => {
    const result = splitThreadPatch('diff --git a/deleted.ts b/deleted.ts\n--- a/deleted.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n' + 'diff --git a/old.ts b/new.ts\nrename from old.ts\nrename to new.ts\n' + 'diff --git a/image.png b/image.png\nBinary files differ\n')
    expect(result.map(file => ({ path: file.path, kind: file.kind, previousPath: file.previousPath }))).toEqual([{ path: 'deleted.ts', kind: 'delete', previousPath: undefined }, { path: 'new.ts', kind: 'rename', previousPath: 'old.ts' }, { path: 'image.png', kind: 'update', previousPath: undefined }])
  })
  it('offers project files and search in the same Thread workbench', async () => {
    const user = userEvent.setup()
    render(<ThreadChangesPanel snapshot={{ thread, events: [tool('one')] }} panel="files" onClose={() => {}} />)
    await user.click(screen.getByRole('button', { name: /^Select workbench panel: / }))
    expect(await screen.findByRole('menuitemradio', { name: 'Files' })).toBeVisible()
    expect(screen.getByRole('menuitemradio', { name: 'Search' })).toBeVisible()
    // The Scripts panel left 1.5.0 (product owner, 2026-11-12).
    expect(screen.queryByRole('menuitemradio', { name: 'Scripts' })).toBeNull()
    expect(screen.getByRole('menuitemradio', { name: 'Android device' })).toBeVisible()
    expect(screen.getByRole('menuitemradio', { name: 'Browser' })).toBeVisible()
    for (const removed of ['Session changes', 'Project changes', 'Source control', 'Agents', 'Plan', 'Activity', 'Diagnostics']) expect(screen.queryByRole('menuitemradio', { name: removed })).toBeNull()
  })
  it('renders native agent lifecycle as one row named by its task, with the result and the child ID inline', () => {
    const event: ThreadEvent = { type: 'subagent', id: 'delegate', action: 'spawnAgent', state: 'completed', senderThreadId: 'native-A', receiverThreadIds: ['child-A'], agents: [{ threadId: 'child-A', status: 'completed', message: 'Audit complete' }], prompt: 'Audit authentication', model: 'gpt-5', reasoningEffort: 'high' }
    render(<ThreadChangesPanel snapshot={{ thread, events: [event] }} panel="background" onClose={() => {}} />)
    // Lane Q: the task's description names the row, its kind beside it; the child ID is a detail, not the label.
    expect(screen.getByText('Audit authentication')).toBeVisible()
    expect(screen.getByText('Started agent')).toBeVisible()
    expect(screen.getByText('Audit complete')).not.toBeVisible()
    screen.getByText('Audit authentication').click()
    expect(screen.getByText('Audit complete')).toBeVisible()
    expect(screen.getByText('Task ID child-A')).toBeVisible()
  })
})
