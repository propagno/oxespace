import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import type { Workspace } from '../../shared/types/workspace'
import type { IntegrationGroup } from '../../shared/types/integration'
import { IntegrationPanel } from '../../src/components/Integration/IntegrationPanel'
import { useIntegrationStore } from '../../src/store/integration.store'
import { TooltipProvider } from '../../src/ui'

const initial = useIntegrationStore.getState()
afterEach(() => { cleanup(); useIntegrationStore.setState(initial, true) })

function mountPanel() {
  const workspace = { id: 'ws', name: 'Demo', rootPath: '/demo', panes: [] } as unknown as Workspace
  const group: IntegrationGroup = { id: 'a', name: 'Alpha', members: [], goal: 'Demo', status: 'active', description: null, activeWorkspaceId: null, createdAt: 1, updatedAt: 1 }
  const updateGroup = vi.fn(async () => group)
  const deleteGroup = vi.fn(async () => {})
  useIntegrationStore.setState({
    groups: [group, { ...group, id: 'b', name: 'Bravo' }],
    activeGroupId: group.id, load: async () => {}, loadHandoffs: async () => {}, updateGroup, deleteGroup
  })
  render(<TooltipProvider><IntegrationPanel activePaneId={null} workspace={workspace} workspaces={[workspace]} onRunInTerminal={vi.fn()} onSelectWorkspace={vi.fn()} /></TooltipProvider>)
  return { user: userEvent.setup(), trigger: screen.getByRole('button', { name: 'Group actions' }), updateGroup, deleteGroup }
}

it('exposes the current group, navigates the status menu and restores focus on Escape', async () => {
  const { user, trigger, updateGroup } = mountPanel()
  const bravo = screen.getByRole('button', { name: /^Bravo/ })
  await user.click(bravo)
  expect(bravo).toHaveAttribute('aria-current', 'true')
  trigger.focus()
  await user.keyboard('{ArrowDown}')
  expect(await screen.findByRole('menuitemradio', { name: 'Active' })).toHaveAttribute('aria-checked', 'true')
  await user.keyboard('{Escape}')
  await waitFor(() => expect(trigger).toHaveFocus())
  await user.click(trigger)
  await user.click(await screen.findByRole('menuitemradio', { name: 'Paused' }))
  expect(updateGroup).toHaveBeenCalledWith({ groupId: 'b', status: 'paused' })
})

it('requires an explicit confirmation for the selected group and lets Escape cancel', async () => {
  const { user, trigger, deleteGroup } = mountPanel()
  const openRemoval = async () => {
    await user.click(trigger)
    await user.click(await screen.findByRole('menuitem', { name: 'Remove integration' }))
    return screen.findByRole('dialog', { name: /Alpha/ })
  }
  await openRemoval()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(trigger).toHaveFocus())
  expect(deleteGroup).not.toHaveBeenCalled()
  const dialog = await openRemoval()
  await user.click(within(dialog).getByRole('button', { name: 'Remove integration' }))
  expect(deleteGroup).toHaveBeenCalledWith('a')
})
