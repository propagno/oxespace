import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReviewPullRequest } from '../src/components/Changes/ReviewPullRequest'

const original = window.oxe
afterEach(() => { cleanup(); window.oxe = original })

function setup(pr: unknown = null, provider = 'github', cli = 'ok') {
  const local = { branch: 'ui/chat', upstream: 'origin/ui/chat', ahead: 0 }
  const remote = { branch: local.branch, isGitRepository: true, cli: { available: true, authenticated: true, user: 'demo', host: 'github.com' },
    repository: { detected: true, fullName: 'demo/repo', remoteName: 'origin', defaultBranch: 'main' } }
  const create = vi.fn(async () => ({ ok: true, message: 'Created' }))
  const state = vi.fn(async () => ({ provider, cli, pr }))
  const git = vi.fn(async () => local)
  window.oxe = { ...original, git: { getStatus: git }, github: { getWorkspaceStatus: async () => remote, createPullRequest: create }, pullRequest: { state } } as unknown as typeof window.oxe
  const ui = render(<ReviewPullRequest workspaceId="demo" rootPath="/demo" branch="ui/chat" draft={() => ({ prTitle: 'Sidebar', prBody: 'Review' })} />)
  return { create, git, remote, state, ui }
}

async function form() {
  const container = document
  await waitFor(() => expect(container.querySelector('form')).toBeTruthy())
  const node = container.querySelector('form')!
  fireEvent.click(node.querySelector('button')!)
  return node
}

describe('Review sidebar', () => {
  it.each(['missing', 'signed-out'])('withholds creation when the provider is %s', async cli => {
    const { create, ui } = setup(null, 'github', cli)
    await waitFor(() => expect(ui.container.querySelector('.review-pr-line button')).toBeEnabled())
    expect(ui.container.querySelector('form')).toBeNull()
    expect(screen.getByRole('status').textContent).toBeTruthy()
    expect(create).not.toHaveBeenCalled()
  })

  it('only submits after explicit input and never twice during revalidation', async () => {
    const { create } = setup()
    const node = await form()
    expect(create).not.toHaveBeenCalled()
    fireEvent.submit(node)
    fireEvent.submit(node)
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    expect(create).toHaveBeenCalledWith({ workspaceId: 'demo', rootPath: '/demo', title: 'Sidebar', body: 'Review', head: 'ui/chat', base: 'main', draft: true })
  })
  it('rejects a repository change during review', async () => {
    const { create, remote, git } = setup()
    const node = await form()
    remote.repository.fullName = 'demo/another'
    fireEvent.submit(node)
    await waitFor(() => expect(git).toHaveBeenCalledTimes(2))
    await screen.findByRole('status')
    expect(create).not.toHaveBeenCalled()
  })
  it('does not send from an unmounted panel', async () => {
    const { create, ui, git } = setup()
    fireEvent.submit(await form())
    ui.unmount()
    await waitFor(() => expect(git).toHaveBeenCalledTimes(2))
    expect(create).not.toHaveBeenCalled()
  })
  it('displays the provider checks and reviewers without inventing discussion content', async () => {
    const { git } = setup({ number: 22, url: 'https://github.com/demo/repo/pull/22', title: 'Actual review', state: 'open', base: 'main', head: 'ui/chat', draft: false,
      checks: [{ name: 'Accessibility', state: 'fail', duration: 7 }], reviewers: [{ name: 'Lia', vote: 'commented' }] })
    await screen.findByText('Accessibility')
    expect(screen.getByText('Lia')).toBeTruthy()
    expect(document.querySelector('[data-check="fail"]')).toBeTruthy()
    expect(document.querySelector('form')).toBeNull()
    expect(git).not.toHaveBeenCalled()
  })
  it('preserves each disclosure across a refresh before the browser emits toggle', async () => {
    const { ui, state } = setup({ number: 22, url: '', title: 'Review', state: 'open', base: 'main', head: 'ui/chat', draft: false,
      checks: [{ name: 'Lint', state: 'pass', duration: 1 }], reviewers: [{ name: 'Lia', vote: 'commented' }] })
    const sections = () => Array.from(ui.container.querySelectorAll('details'))
    const toggle = (index: number) => fireEvent.click(sections()[index].querySelector('summary')!)
    const refresh = async () => {
      fireEvent.click(ui.container.querySelector('.review-pr-line button')!)
      await screen.findByText('Lia')
      return sections().map(section => section.open)
    }
    await screen.findByText('Lia')
    toggle(0)
    expect(await refresh()).toEqual([false, true])
    toggle(1)
    expect(await refresh()).toEqual([false, false])
    toggle(0)
    expect(await refresh()).toEqual([true, false])
    expect(state).toHaveBeenCalledTimes(4)
  })
  it('keeps Azure work item labels visible and avoids links for invalid targets', async () => {
    setup({ number: 22, url: '', title: 'Review', state: 'open', base: 'main', head: 'ui/chat', draft: false,
      checks: [{ name: 'Lint', state: 'skipped', duration: null }], reviewers: [],
      workItems: [{ id: 41, url: 'file:///invalid' }] }, 'azure')
    const item = await screen.findByText('AB#41')
    expect(item.closest('a')).toBeNull()
    expect(document.querySelector('[data-check="skipped"] svg')).toBeTruthy()
    expect(document.querySelectorAll('details')).toHaveLength(1)
    expect(document.querySelector('summary')?.textContent).not.toContain('0 / 0')
  })
  it('does not expose GitHub creation to an Azure checkout', async () => {
    const { git } = setup(null, 'azure')
    await screen.findByText(/no pull request|nenhum pull request|nenhuma pull request/i)
    expect(git).not.toHaveBeenCalled()
    expect(document.querySelector('form')).toBeNull()
  })
})
