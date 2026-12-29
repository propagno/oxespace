import { ReviewNotes } from '../../src/components/Review/ReviewNoteList'
import { afterEach, expect, it } from 'vitest'
import { act, cleanup, renderHook, render, fireEvent, screen } from '@testing-library/react'
import { moveTool, parseToolLayout, TOOL_ORDER, toolLayoutKey, useToolLayout } from '../../src/components/Threads/useToolLayout'
import { useDiffCommentsStore } from '../../src/store/diff-comments.store'
import { inCheckout, formatReviewNotes, lineRange, locateNote, locateText, type ReviewNote } from '../../src/components/Review/reviewNotes'
import { revealPreference } from '../../src/components/Settings/SettingsCenter'
import { pullRequestTarget } from '../../src/components/GitHub/pullRequestTarget'
import type { GitDiffFile, GitDiffLine } from '../../shared/types/git'
import type { GitHubWorkspaceStatus } from '../../shared/types/github'

afterEach(() => {
  cleanup()
  localStorage.clear()
  useDiffCommentsStore.setState({ comments: [] })
})

it('keeps panel order and dimensions per project without persisting operational state', () => {
  const view = renderHook(({ id }) => useToolLayout(id), { initialProps: { id: 'repo-1' } })
  const order = moveTool(TOOL_ORDER, 'preview', 'changes')
  act(() => { view.result.current.update({ order, left: true, browserRatio: 0.5 }) })
  expect(view.result.current.layout.order[0]).toBe('preview')
  view.rerender({ id: 'repo-2' })
  expect(view.result.current.layout.left).toBe(false)
  act(() => { view.result.current.update({ panelRatio: 0.4 }) })
  view.rerender({ id: 'repo-1' })
  expect(view.result.current.layout.browserRatio).toBe(0.5)
  act(() => { view.result.current.update(null) })
  expect(view.result.current.layout.order).toEqual(TOOL_ORDER)
  view.rerender({ id: 'repo-2' })
  expect(view.result.current.layout.panelRatio).toBe(0.4)
  expect(toolLayoutKey('repo-2', 'remote')).not.toBe(toolLayoutKey('repo-2', 'local'))
  expect(toolLayoutKey('', 'local')).toBeNull()
  expect(parseToolLayout('{').order).toEqual(TOOL_ORDER)
  expect(parseToolLayout(JSON.stringify({ version: 0, order, left: true })).left).toBe(false)
  expect(parseToolLayout(JSON.stringify({ version: 1, order: order.map(() => 'plan'), left: true })).left).toBe(false)
  const clean = parseToolLayout(JSON.stringify({ version: 1, order, panelRatio: 44, command: 'secret' }))
  expect(clean.panelRatio).toBeUndefined()
  expect(clean).not.toHaveProperty('command')
})

const note: ReviewNote = { id: 'note', workspaceId: 'w', checkout: 'a', filePath: 'index.ts', side: 'new',
  lineNo: 1, endLine: 2, lineContent: 'one\ntwo', body: 'clarify', createdAt: 1 }
const lines = ['other', 'one', 'two'].map((content, index) => ({ content, newLineNo: index + 1, oldLineNo: null, type: 'added' } as GitDiffLine))

it('keeps a range on the correct side and only proposes unambiguous reanchoring', () => {
  expect(lineRange(lines, 'new', 2)).toEqual(['one', 'two'])
  expect(lineRange(lines, 'old', 2)).toEqual([])
  expect(locateNote(note, { path: 'index.ts', hunks: [{ lines }] } as GitDiffFile)).toBe(2)
  expect(locateText(note, 'x\none\ntwo')).toBe(2)
  expect(locateText(note, 'x\none\ntwo\none\ntwo')).toBeNull()
  expect(locateText(note, 'x\none')).toBeNull()
  expect(formatReviewNotes([note])).toContain('L1–L2')
  expect(inCheckout(note, 'w', 'b')).toBe(false)
  expect(inCheckout({ ...note, review: { root: 'a' } as ReviewNote['review'] }, 'w', 'a')).toBe(false)
})

it('keeps newer edits and requires explicit resolution, including after delivery', () => {
  const state = useDiffCommentsStore.getState()
  useDiffCommentsStore.setState({ comments: [note] })
  const latest = () => useDiffCommentsStore.getState().comments[0]
  expect(state.revise(note, { body: 'updated' })).toBe(true)
  expect(state.revise(note, { body: 'stale' })).toBe(false)
  expect(state.reserveBatch([note], [note], 'batch')).toEqual([])
  state.markSent(['note'], 100)
  expect(latest()).toMatchObject({ sentAt: 100, body: 'updated' })
  expect(latest().resolvedAt).toBeUndefined()
  expect(state.revise(latest(), { resolvedAt: 200 })).toBe(true)
  expect(latest().resolvedAt).toBe(200)
  expect(state.revise(latest(), { resolvedAt: undefined })).toBe(true)
  expect(latest().resolvedAt).toBeUndefined()
  state.revise(latest(), { body: 'revised' })
  expect(latest().sentAt).toBeUndefined()
})

it('opens nested preference groups and focuses the requested control', () => {
  const page = document.createElement('div')
  page.innerHTML = '<details><summary>More</summary><details><summary>Input</summary><label>Confirmação<input /></label></details></details>'
  document.body.append(page)
  const stop = revealPreference(page, 'confirmacao')
  expect(page.querySelectorAll('details[open]')).toHaveLength(2)
  expect(page.querySelector('input')).toHaveFocus()
  stop()
  page.remove()
})

it('does not offer a pull request for a missing provider, a different remote or a stale branch', () => {
  const local = { branch: 'fix', upstream: 'origin/fix', ahead: 0, behind: 0, files: [], checkedAt: 1 }
  const remote = { isGitRepository: true, branch: 'fix', cli: { available: true, authenticated: true, user: 'qa', host: 'github.com' },
    repository: { fullName: 'qa/test', remoteName: 'origin', detected: true } } as GitHubWorkspaceStatus
  expect(pullRequestTarget(local, remote)).toContain('qa/test')
  expect(pullRequestTarget(local, { ...remote, branch: 'main' })).toBeNull()
  expect(pullRequestTarget(local, { ...remote, cli: { ...remote.cli, authenticated: false } })).toBeNull()
  expect(pullRequestTarget({ ...local, upstream: 'other/fix' }, remote)).toBeNull()
})

it('retains the draft across disclosure and refuses to overwrite an intervening revision', async () => {
  const locations = new Map([[note.id, note.lineNo]])
  const view = render(<ReviewNotes notes={[note]} locations={locations} />)
  const summary = view.container.querySelector('summary')!
  fireEvent.click(summary)
  fireEvent.click(await screen.findByRole('button', { name: 'Edit comment' }))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'local draft' } })
  fireEvent.click(summary)
  expect(summary.closest('details')?.open).toBe(false)
  fireEvent.click(summary)
  expect(summary.closest('details')?.open).toBe(true)
  view.rerender(<ReviewNotes notes={[{ ...note, body: 'newer text' }]} locations={locations} />)
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('local draft')
  expect((screen.getByRole('button', { name: 'Save comment' }) as HTMLButtonElement).disabled).toBe(true)
})
