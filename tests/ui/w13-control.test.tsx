import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { GitControlStatus } from '../../shared/types/git'
import type { GitHubWorkspaceStatus } from '../../shared/types/github'
import { GitControlPanel } from '../../src/components/GitHub/GitControlPanel'
import { pullRequestTarget } from '../../src/components/GitHub/pullRequestTarget'

const original = window.oxe
afterEach(() => { cleanup(); window.oxe = original; vi.restoreAllMocks() })
const status = (name: string): GitControlStatus => ({
  branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0, checkedAt: 1,
  files: [{ path: name, status: 'M.', staged: true, untracked: false, unstaged: false, conflicted: false }]
})
const panel = (rootPath: string, workspaceId = 'w13') => <GitControlPanel rootPath={rootPath} workspaceId={workspaceId} />

it('shares one pending status per exact workspace and root, even with the same branch', async () => {
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const getStatus = vi.fn(async ({ workspaceId, rootPath }) => {
    await pending
    return status(workspaceId + rootPath + '.ts')
  })
  window.oxe = { git: { getStatus } } as never
  const first = render(panel('/a'))
  render(panel('/a'))
  render(panel('/b'))
  render(panel('/a', 'different'))
  await act(async () => {})
  first.unmount()
  await act(async () => release())
  for (const label of ['w13/a.ts', 'w13/b.ts', 'different/a.ts']) {
    expect(screen.getByTitle('Open ' + label + ' in the editor')).toBeVisible()
  }
  expect(getStatus).toHaveBeenCalledTimes(3)
})

it('never carries a commit draft into a different worktree', async () => {
  const getStatus = vi.fn(async ({ rootPath }) => status(rootPath + '.ts'))
  window.oxe = { git: { getStatus } } as never
  const view = render(panel('/one'))
  const input = await screen.findByRole('textbox', { name: 'Commit message' })
  fireEvent.change(input, { target: { value: 'only for one' } })
  view.rerender(panel('/two'))
  await waitFor(() => expect(screen.getByText('two.ts')).toBeVisible())
  expect(screen.getByRole('textbox', { name: 'Commit message' })).toHaveValue('')
  view.rerender(panel('/one'))
  expect(await screen.findByRole('textbox', { name: 'Commit message' })).toHaveValue('only for one')
})

it('requires the advertised upstream to name the exact branch and provider', () => {
  const local = status('one.ts')
  const remote = { isGitRepository: true, branch: 'main', cli: { available: true, authenticated: true, user: 'qa', host: 'github.com' },
    repository: { fullName: 'demo/repo', remoteName: 'origin', detected: true } } as GitHubWorkspaceStatus
  expect(pullRequestTarget(local, remote)).toContain('demo/repo')
  expect(pullRequestTarget({ ...local, upstream: 'origin/another' }, remote)).toBeNull()
  expect(pullRequestTarget(local, { ...remote, cli: { ...remote.cli, host: 'gitlab.example' } })).toBeNull()
})
