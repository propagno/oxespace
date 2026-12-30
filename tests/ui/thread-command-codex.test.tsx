import { useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThreadApi, ThreadCommandResult, ThreadSnapshot } from '../../shared/types/thread'
import ThreadCommandDialog from '../../src/components/Threads/ThreadCommandDialog'
import { codexCommandPanel, type ThreadPanelState } from '../../src/components/Threads/threadCommandPanels'
import { applyMode } from '../../src/design/mode'
import { changeLanguage } from '../../src/i18n'

const snapshot = { thread: { id: 'conversation', provider: 'codex', title: 'Demo' }, events: [] } as unknown as ThreadSnapshot
const goal = (status = 'active', tokenBudget: number | null = 100): ThreadPanelState => ({
  kind: 'panel', codexGoal: { objective: 'Review the patch', status, tokensUsed: 125, tokenBudget, timeUsedSeconds: 90 }
})
const available = { id: 'notes@demo', name: 'notes', marketplace: 'demo', version: '1.0', installed: false, enabled: false, canInstall: true }
const installed = { ...available, installed: true, enabled: true, canInstall: false }
const applied: ThreadCommandResult = { kind: 'applied' }
const command = vi.fn<NonNullable<ThreadApi['command']>>()
const calls = () => command.mock.calls.map(([, text]) => text)
const button = (name: string | RegExp) => screen.getByRole('button', { name })

beforeEach(async () => { command.mockReset(); await changeLanguage('en') })
afterEach(async () => { cleanup(); await changeLanguage('en') })

function setup(initial: ThreadPanelState, provider = 'codex') {
  const user = userEvent.setup()
  function Host() {
    const [panel, setPanel] = useState(initial)
    const [pending, setPending] = useState(false)
    const [error, setError] = useState('')
    const action = async (run: () => Promise<unknown>) => {
      setPending(true)
      setError('')
      try { await run() } catch (cause) { setError(String(cause)) } finally { setPending(false) }
    }
    const runCommand = async (text: string) => {
      const result = await command(snapshot.thread.id, text)
      setPanel(await codexCommandPanel(command, snapshot.thread.id, text, result, panel))
    }
    return <ThreadCommandDialog panel={panel} snapshot={{ ...snapshot, thread: { ...snapshot.thread, provider } } as ThreadSnapshot}
      error={error} pending={pending} onError={setError} onClose={vi.fn()} action={action} runCommand={runCommand} />
  }
  render(<Host />)
  return user
}

describe('Codex command panels', () => {
  it('opens the goal from the status menu, without a mutation, and treats reserved words as goal text', async () => {
    const user = setup({ kind: 'panel', title: 'Conversation status', rows: [] })
    expect(command).not.toHaveBeenCalled()
    command.mockResolvedValueOnce({ kind: 'panel', codexGoal: null })
    await user.click(button('Codex controls'))
    await user.click(await screen.findByRole('menuitem', { name: /Conversation goal/ }))
    expect(await screen.findByText('No goal set')).toBeVisible()
    expect(button('Set goal')).toBeDisabled()
    await user.type(screen.getByRole('textbox', { name: 'Goal' }), 'clear')
    expect(calls()).toEqual(['/goal'])
    command.mockResolvedValueOnce(applied).mockResolvedValueOnce({ kind: 'panel', codexGoal: { objective: 'clear', status: 'active' } })
    await user.click(button('Set goal'))
    expect(await screen.findByText('Active')).toBeVisible()
    expect(calls()).toEqual(['/goal', '/goal set clear', '/goal'])
    expect(command.mock.calls.every(([id]) => id === 'conversation')).toBe(true)
  })

  it('separates consumption from task completion, pauses, resumes, and confirms clearing', async () => {
    const user = setup(goal())
    expect(screen.getByRole('meter', { name: 'Tokens used' })).toHaveAttribute('aria-valuenow', '100')
    expect(screen.getByText('125 / 100')).toBeVisible()
    expect(screen.getByText(/1m 30s/)).toBeVisible()
    command.mockResolvedValueOnce(applied).mockResolvedValueOnce(goal('paused'))
      .mockResolvedValueOnce(applied).mockResolvedValueOnce(goal())
      .mockResolvedValueOnce(applied).mockResolvedValueOnce({ kind: 'panel', codexGoal: null })
    await user.click(button('Pause'))
    await user.click(await screen.findByRole('button', { name: 'Resume' }))
    await user.click(button('Clear goal'))
    expect(button('Cancel')).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(calls()).toEqual(['/goal pause', '/goal', '/goal resume', '/goal'])
    await user.click(button('Clear goal'))
    await user.click(within(screen.getByRole('dialog', { name: 'Clear this goal?' })).getByRole('button', { name: 'Clear goal' }))
    expect(await screen.findByText('No goal set')).toBeVisible()
    expect(calls().slice(-2)).toEqual(['/goal clear', '/goal'])
  })

  it('validates exact integers, reloads the budget and confirms removal', async () => {
    const user = setup(goal())
    const field = screen.getByLabelText('Token budget')
    for (const value of ['0', '4.5', '-1', '1e3', '01', '1000000000000000']) {
      fireEvent.change(field, { target: { value } })
      expect(field).toHaveAttribute('aria-invalid', 'true')
      expect(button('Save budget')).toBeDisabled()
    }
    expect(command).not.toHaveBeenCalled()
    fireEvent.change(field, { target: { value: '500' } })
    command.mockResolvedValueOnce(applied).mockResolvedValueOnce(goal('active', 500))
      .mockResolvedValueOnce(applied).mockResolvedValueOnce(goal('active', null))
    await user.click(button('Save budget'))
    expect(await screen.findByText('125 / 500')).toBeVisible()
    await user.click(button('Remove limit'))
    await user.click(button('Remove limit'))
    expect(await screen.findByText('No token limit')).toBeVisible()
    expect(screen.queryByRole('meter')).toBeNull()
    expect(calls()).toEqual(['/goal budget 500', '/goal', '/goal budget clear', '/goal'])
  })

  it('keeps the original and edited goals after a rejected replacement', async () => {
    const user = setup(goal())
    const field = screen.getByLabelText('Goal')
    fireEvent.change(field, { target: { value: 'Updated goal' } })
    await user.click(button('Replace goal'))
    expect(command).not.toHaveBeenCalled()
    command.mockRejectedValueOnce(Error('Service unavailable'))
    await user.click(button('Replace goal'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Service unavailable')
    expect(screen.getByText('Review the patch')).toBeVisible()
    expect(field).toHaveValue('Updated goal')
    expect(calls()).toEqual(['/goal set Updated goal'])
  })

  it('filters the catalog, respects install restrictions, and uses the name to install and ID to uninstall', async () => {
    const user = setup({ kind: 'panel', codexPlugins: [available,
      { ...available, name: 'locked', id: 'locked@demo', canInstall: false, reason: 'Policy' },
      { ...installed, name: 'other', id: 'bad id' }] })
    expect(button(/^Install locked/)).toBeDisabled()
    expect(button(/^Uninstall other/)).toBeDisabled()
    expect(screen.getByText('Policy')).toBeVisible()
    const search = screen.getByRole('searchbox')
    await user.type(search, 'NOTES')
    expect(screen.queryByText('locked')).toBeNull()
    await user.click(button(/^Install notes/))
    await user.click(button('Cancel'))
    expect(command).not.toHaveBeenCalled()
    command.mockResolvedValueOnce({ kind: 'panel', title: 'Plugin installed · sign-in required', text: 'Calendar' })
      .mockResolvedValueOnce({ kind: 'panel', codexPlugins: [installed] })
      .mockResolvedValueOnce(applied).mockResolvedValueOnce({ kind: 'panel', codexPlugins: [available] })
    await user.click(button(/^Install notes/))
    await user.click(button('Install'))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Sign in.*Calendar/)
    await user.click(button(/^Uninstall notes/))
    expect(button('Uninstall')).toHaveAttribute('data-variant', 'danger')
    await user.click(button('Uninstall'))
    expect(await screen.findByText('Available')).toBeVisible()
    expect(calls()).toEqual(['/plugins install notes', '/plugins', '/plugins uninstall notes@demo', '/plugins'])
  })

  it('keeps reconciliation warnings through a failed refresh and retries only the read', async () => {
    const user = setup({ kind: 'panel', codexPlugins: [] })
    command.mockResolvedValueOnce({ kind: 'panel', title: 'Plugin reconciliation incomplete', text: 'notes@demo',
      rows: [{ label: 'Details', detail: 'Offline', id: '/ignored' }] })
      .mockRejectedValueOnce(Error('Timeout')).mockResolvedValueOnce({ kind: 'panel', codexPlugins: [] })
    await user.click(button('Reconcile plugins'))
    expect(command).not.toHaveBeenCalled()
    await user.click(button('Reconcile plugins'))
    expect(await screen.findByText(/Could not verify/)).toBeVisible()
    expect(screen.getByText('notes@demo')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Reconcile plugins' })).toBeNull()
    await user.click(button('Refresh'))
    expect(await screen.findByText('No plugins available')).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent(/notes@demo.*Offline/)
    expect(calls()).toEqual(['/plugins reconcile', '/plugins', '/plugins'])
  })

  it('shows effort separately in Portuguese and restores the previous tier without changing effort', async () => {
    await changeLanguage('pt-BR')
    const fast = (tier: string): ThreadPanelState => ({ kind: 'panel', codexFast: { tier, offered: true, effort: 'high' } })
    const user = setup(fast('flex'))
    expect(screen.getByText('Esforço de raciocínio')).toBeVisible()
    expect(screen.getByText('Alto')).toBeVisible()
    command.mockResolvedValueOnce(applied).mockResolvedValueOnce(fast('priority'))
      .mockResolvedValueOnce(applied).mockResolvedValueOnce(fast('flex'))
    await user.click(button('Ativar modo rápido'))
    expect(command).not.toHaveBeenCalled()
    await user.click(button('Ativar modo rápido'))
    expect(await screen.findByText('Ativado · prioridade')).toBeVisible()
    await user.click(button('Desativar modo rápido'))
    expect(await screen.findByText('Desativado')).toBeVisible()
    expect(screen.getByText('Alto')).toBeVisible()
    expect(calls()).toEqual(['/fast on', '/fast', '/fast off', '/fast'])
  })

  it('blocks priority service when unavailable', () => {
    setup({ kind: 'panel', codexFast: { tier: null, offered: false } })
    expect(button('Enable fast mode')).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent(/unavailable/)
    expect(command).not.toHaveBeenCalled()
  })

  it.each(['light', 'dark'] as const)('keeps controls accessible during a pending mutation in %s mode', async mode => {
    const previous = document.documentElement.dataset.mode
    applyMode(mode)
    try {
      const user = setup(goal())
      let finish!: (response: ThreadCommandResult) => void
      command.mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValueOnce(goal('paused'))
      button('Pause').focus()
      await user.keyboard('{Enter}')
      expect(button('Pause')).toBeDisabled()
      expect(button('Refresh')).toHaveAttribute('aria-busy', 'true')
      expect(button('Clear goal')).toBeDisabled()
      await user.click(button('Pause'))
      expect(calls()).toEqual(['/goal pause'])
      finish(applied)
      expect(await screen.findByText('Paused')).toBeVisible()
      expect(button('Resume')).toBeEnabled()
      expect(calls()).toEqual(['/goal pause', '/goal'])
    } finally {
      if (previous === undefined) delete document.documentElement.dataset.mode
      else document.documentElement.dataset.mode = previous
    }
  })

  it('keeps unfinished objective edits while saving a separate token budget', async () => {
    const user = setup(goal())
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Keep editing' } })
    fireEvent.change(screen.getByLabelText('Token budget'), { target: { value: '250' } })
    command.mockResolvedValueOnce(applied).mockResolvedValueOnce(goal('active', 250))
    await user.click(button('Save budget'))
    expect(await screen.findByText('125 / 250')).toBeVisible()
    expect(screen.getByLabelText('Goal')).toHaveValue('Keep editing')
    expect(calls()).toEqual(['/goal budget 250', '/goal'])
  })

  it('does not expose unrelated controls if the follow-up GET returns the wrong panel', async () => {
    const user = setup(goal())
    command.mockResolvedValueOnce(applied).mockResolvedValueOnce({ kind: 'panel', codexPlugins: [], text: 'Unexpected response' })
    await user.click(button('Pause'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Unexpected response')
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reconcile plugins' })).toBeNull()
    expect(calls()).toEqual(['/goal pause', '/goal'])
  })

  it('filters the entire catalog before limiting the results and conveys disabled plugins in Portuguese', async () => {
    await changeLanguage('pt-BR')
    const list = Array.from({ length: 30 }, (_, i) => ({ ...available, id: String(i), name: 'tool-' + i }))
    const user = setup({ kind: 'panel', codexPlugins: [...list, { ...installed, enabled: false }] })
    expect(screen.getAllByRole('listitem')).toHaveLength(30)
    expect(button('Mostrar mais plugins')).toBeVisible()
    await user.type(screen.getByRole('searchbox', { name: 'Buscar plugin' }), 'notes')
    expect(screen.getByText('Instalado · desativado')).toBeVisible()
    expect(button(/^Desinstalar notes/)).toBeEnabled()
    expect(command).not.toHaveBeenCalled()
  })

  it('leaves other providers and legacy text-only responses alone', async () => {
    setup({ kind: 'panel', title: 'Conversation status', rows: [] }, 'claude')
    expect(screen.queryByRole('button', { name: 'Codex controls' })).toBeNull()
    const legacy: ThreadCommandResult = { kind: 'panel', text: 'Old format' }
    expect(await codexCommandPanel(command, 'conversation', '/goal', legacy, null)).toBe(legacy)
    expect(command).not.toHaveBeenCalled()
  })
})
