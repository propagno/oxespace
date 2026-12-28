import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useThreadViewModeStore } from '../../src/store/thread-view-mode.store'
import { ThreadHeader } from '../../src/components/Threads/ThreadHeader'
import { THREAD_FONT_DEFAULT, THREAD_FONT_MAX, THREAD_FONT_MIN, useThreadPrefs } from '../../src/store/thread-prefs.store'
import { changeLanguage } from '../../src/i18n'
import type { ConversationThread } from '../../shared/types/thread'

const baseThread = (provider: ConversationThread['provider']): ConversationThread => ({
  id: `t-${provider}`,
  workspaceId: 'ws-1',
  projectId: 'proj-1',
  rootPath: '/repo',
  provider,
  title: 'Check header controls',
  pinned: false,
  status: 'idle',
  nativeSessionId: 'sess-1',
  createdAt: 1,
  updatedAt: 2
})

describe('ThreadHeader text size submenu and multi-provider fork', () => {
  beforeEach(() => {
    useThreadPrefs.setState({ fontSize: THREAD_FONT_DEFAULT })
    Object.defineProperty(window, 'oxe', {
      configurable: true,
      value: {
        thread: {
          collisions: vi.fn(async () => []),
          onPlacesChanged: vi.fn(() => () => {})
        }
      }
    })
  })

  afterEach(async () => {
    cleanup()
    await changeLanguage('en')
  })

  it('restores minimal presentation after showing every tool call', async () => {
    const user = userEvent.setup()
    useThreadViewModeStore.getState().setMode('summary')
    try {
      render(<ThreadHeader thread={baseThread('codex')} pending={false} running={false}
        onTogglePanel={vi.fn()} onCommand={vi.fn()} onDelegate={vi.fn()} onPin={vi.fn()} />)
      for (const expected of ['verbose', 'summary']) {
        await user.click(screen.getByRole('button', { name: 'More actions' }))
        await user.click(await screen.findByText('Show every tool call'))
        expect(useThreadViewModeStore.getState().mode).toBe(expected)
      }
    } finally { useThreadViewModeStore.getState().setMode('normal') }
  })

  it('leaves shared-file warnings to Changes and keeps its toggle available', async () => {
    const onTogglePanel = vi.fn()
    render(<ThreadHeader thread={baseThread('claude')} pending={false} running={false}
      onTogglePanel={onTogglePanel} onCommand={vi.fn()} onDelegate={vi.fn()} onPin={vi.fn()} />)
    expect(window.oxe.thread?.collisions).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Changes' }))
    expect(onTogglePanel).toHaveBeenCalledWith('changes')
  })

  it('exposes inline rename to the keyboard and keeps IME confirmation separate from submitting a title', async () => {
    const user = userEvent.setup()
    const onCommand = vi.fn()
    render(<ThreadHeader thread={baseThread('claude')} pending={false} running={false}
      onTogglePanel={vi.fn()} onCommand={onCommand} onDelegate={vi.fn()} onPin={vi.fn()} />)
    const heading = screen.getByRole('heading', { name: 'Check header controls' })
    heading.focus()
    await user.tab()
    const rename = () => screen.getByRole('button', { name: 'Rename' })
    expect(rename()).toHaveFocus()
    await user.keyboard('{Enter}')
    const field = screen.getByRole('textbox', { name: 'Rename' })
    expect(field).toHaveFocus()
    fireEvent.change(field, { target: { value: 'Revisão' } })
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(field, { key: 'Escape', isComposing: true })
    expect(field).toHaveFocus()
    expect(onCommand).not.toHaveBeenCalled()
    await user.keyboard('{Enter}')
    expect(onCommand).toHaveBeenCalledExactlyOnceWith('/rename Revisão')
    await waitFor(() => expect(rename()).toHaveFocus())
    await user.keyboard('{F2}')
    expect(screen.getByRole('textbox')).toHaveFocus()
    await user.keyboard('Other title{Escape}')
    await waitFor(() => expect(rename()).toHaveFocus())
    expect(onCommand).toHaveBeenCalledTimes(1)
  })

  it('offers Larger, Smaller and Reset text size inside a Text size submenu and keeps the menu open', async () => {
    const user = userEvent.setup()
    render(
      <ThreadHeader
        thread={baseThread('claude')}
        pending={false}
        running={false}
        onTogglePanel={vi.fn()}
        onCommand={vi.fn()}
        onDelegate={vi.fn()}
        onPin={vi.fn()}
      />
    )

    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions' }), { key: 'Enter' })
    const menu = await screen.findByRole('menu', { name: 'More actions' })
    const textSizeTrigger = within(menu).getByRole('menuitem', { name: `Text size · ${THREAD_FONT_DEFAULT} px` })

    await user.hover(textSizeTrigger)
    const submenu = await screen.findByTestId('thread-text-size-submenu')

    const larger = within(submenu).getByRole('menuitem', { name: 'Larger text' })
    const smaller = within(submenu).getByRole('menuitem', { name: 'Smaller text' })
    const reset = within(submenu).getByRole('menuitem', { name: 'Reset text size' })

    expect(larger).not.toHaveAttribute('aria-disabled', 'true')
    expect(smaller).not.toHaveAttribute('aria-disabled', 'true')
    expect(reset).toHaveAttribute('aria-disabled', 'true')

    fireEvent.click(larger)
    expect(useThreadPrefs.getState().fontSize).toBe(THREAD_FONT_DEFAULT + 1)
    expect(screen.getByTestId('thread-text-size-submenu')).toBeInTheDocument()

    fireEvent.click(within(screen.getByTestId('thread-text-size-submenu')).getByRole('menuitem', { name: 'Smaller text' }))
    expect(useThreadPrefs.getState().fontSize).toBe(THREAD_FONT_DEFAULT)

    act(() => { useThreadPrefs.setState({ fontSize: THREAD_FONT_MAX }) })
    expect(within(screen.getByTestId('thread-text-size-submenu')).getByRole('menuitem', { name: 'Larger text' })).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(within(screen.getByTestId('thread-text-size-submenu')).getByRole('menuitem', { name: 'Reset text size' }))
    expect(useThreadPrefs.getState().fontSize).toBe(THREAD_FONT_DEFAULT)

    act(() => { useThreadPrefs.setState({ fontSize: THREAD_FONT_MIN }) })
    expect(within(screen.getByTestId('thread-text-size-submenu')).getByRole('menuitem', { name: 'Smaller text' })).toHaveAttribute('aria-disabled', 'true')
  })

  it.each(['claude', 'codex', 'antigravity'] as const)('enables Fork in More actions for %s and sends /fork', async (provider) => {
    const onCommand = vi.fn()
    render(
      <ThreadHeader
        thread={baseThread(provider)}
        pending={false}
        running={false}
        onTogglePanel={vi.fn()}
        onCommand={onCommand}
        onDelegate={vi.fn()}
        onPin={vi.fn()}
      />
    )

    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions' }), { key: 'Enter' })
    const menu = await screen.findByRole('menu', { name: 'More actions' })
    const fork = within(menu).getByRole('menuitem', { name: 'Fork' })
    expect(fork).not.toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(fork)
    expect(onCommand).toHaveBeenCalledWith('/fork')
  })
})
