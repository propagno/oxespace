import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
