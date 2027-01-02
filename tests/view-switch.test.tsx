import { act, cleanup, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SKELETON_AFTER_MS, useViewSwitch } from '../src/app/viewSwitch'
import { ModeSwitch } from '../src/components/Navigation/ModeSwitch'
import type { AppView } from '../src/keyboard/keybindings'

// The view chunks: OxeQuery's is controlled by the test, so a switch can be slow or fast at will.
let release: () => void = () => undefined
let loaded = false
vi.mock('../src/components/Navigation/ModeViews', () => ({
  NEW_CONVERSATION_CHUNK: null,
  VIEW_CHUNKS: {
    data: { load: () => new Promise<void>(resolve => { release = () => { loaded = true; resolve() } }), get: () => (loaded ? {} : undefined) }
  }
}))

function Harness({ onCommit, skeleton = false }: { onCommit: (view: AppView) => void; skeleton?: boolean }) {
  const [view, setView] = useState<AppView>('code')
  const { select } = useViewSwitch(view, next => { onCommit(next); setView(next) })
  return <>
    <ModeSwitch mode={view} onSelect={select} />
    <div data-view={view} data-testid="current">{view}{skeleton && view === 'data' && <span data-view-skeleton="" />}</div>
  </>
}

beforeEach(() => { vi.useFakeTimers(); loaded = false; document.querySelectorAll('[aria-live]').forEach(node => node.replaceChildren()) })
afterEach(() => { cleanup(); vi.useRealTimers() })
const button = (name: string) => screen.getByRole('tab', { name })

describe('switching views (F7.2, docs/design/motion.md)', () => {
  it('hands a focused terminal to Query in the commit that hides the terminal', async () => {
    function TerminalHarness() {
      const [view, setView] = useState<AppView>('code')
      const { select } = useViewSwitch(view, setView)
      return <>
        <ModeSwitch mode={view} onSelect={select} />
        <div className={view === 'code' ? 'workspace-host' : 'workspace-host-hidden'}
          data-view={view === 'code' ? 'code' : undefined}><textarea aria-label="Terminal" /></div>
        {view === 'data' && <div data-view="data"><section data-testid="query-region" /></div>}
      </>
    }
    render(<TerminalHarness />)
    const terminal = screen.getByRole('textbox')
    terminal.focus()
    act(() => { button('Query').click() })
    await act(async () => { vi.advanceTimersByTime(20); await vi.dynamicImportSettled() })
    act(() => { terminal.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true })) })
    await act(async () => { release() })
    expect(terminal).toHaveFocus()
    await act(async () => { vi.advanceTimersByTime(40) })
    expect(screen.getByTestId('query-region')).toHaveFocus()
  })

  it('keeps a typing burst together while Query loads and cancels a pending handoff', async () => {
    const commit = vi.fn()
    render(<Harness onCommit={commit} />)
    act(() => { button('Query').click() })
    await act(async () => { vi.advanceTimersByTime(20); await vi.dynamicImportSettled() })
    const source = screen.getByTestId('current')
    const type = () => source.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }))
    act(() => { type() })
    await act(async () => { release() })
    await act(async () => { vi.advanceTimersByTime(20); type(); vi.advanceTimersByTime(22) })
    expect(commit).not.toHaveBeenCalled()
    act(() => { button('Code').click() })
    await act(async () => { vi.advanceTimersByTime(SKELETON_AFTER_MS) })
    expect(commit).not.toHaveBeenCalled()
  })

  it('a shortcut (Ctrl+3) selects and marks the button busy in the same task, as a click does (HML on #363)', () => {
    render(<Harness onCommit={() => undefined} />)
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '3', code: 'Digit3', ctrlKey: true, bubbles: true })) })
    expect(button('Query')).toHaveAttribute('aria-selected', 'true')
    expect(button('Query')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByTestId('current')).toHaveTextContent('code')
  })

  it('the button is selected and busy at once; the current view stays until the next one is ready', async () => {
    const commit = vi.fn()
    render(<Harness onCommit={commit} />)
    act(() => { button('Query').click() })
    expect(button('Query')).toHaveAttribute('aria-selected', 'true')
    expect(button('Query')).toHaveAttribute('aria-busy', 'true')
    expect(button('Code')).toHaveAttribute('aria-selected', 'false')
    expect(screen.getByTestId('current')).toHaveTextContent('code')
    await act(async () => { vi.advanceTimersByTime(20); await vi.dynamicImportSettled(); await Promise.resolve(); release(); await Promise.resolve(); await Promise.resolve() })
    expect(commit).toHaveBeenCalledWith('data')
    expect(screen.getByTestId('current')).toHaveTextContent('data')
    expect(button('Query')).toHaveAttribute('aria-busy', 'false')
  })

  it('past 300 ms it commits anyway, so the new view can show its own skeleton', async () => {
    const commit = vi.fn()
    render(<Harness onCommit={commit} />)
    act(() => { button('Query').click() })
    await act(async () => { vi.advanceTimersByTime(SKELETON_AFTER_MS - 1) })
    expect(commit).not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(commit).toHaveBeenCalledWith('data')
  })

  it('the latest choice wins, and a view already loaded switches without waiting', async () => {
    const commit = vi.fn()
    render(<Harness onCommit={commit} />)
    act(() => { button('Query').click() })
    act(() => { button('Code').click() })
    expect(button('Code')).toHaveAttribute('aria-selected', 'true')
    await act(async () => { vi.advanceTimersByTime(SKELETON_AFTER_MS * 2) })
    expect(commit).not.toHaveBeenCalled()
    expect(screen.getByTestId('current')).toHaveTextContent('code')
  })

  it('returns to Code in the click task and ignores the previous pending import', async () => {
    const commit = vi.fn()
    render(<Harness onCommit={commit} />)
    act(() => { button('Query').click() })
    await act(async () => { vi.advanceTimersByTime(SKELETON_AFTER_MS) })
    expect(commit).toHaveBeenCalledWith('data')
    act(() => { button('Code').click() })
    expect(screen.getByTestId('current')).toHaveTextContent('code')
    expect(button('Code')).toHaveAttribute('aria-busy', 'false')
    await act(async () => { release() })
    expect(commit.mock.calls).toEqual([['data'], ['code']])
    act(() => { button('Query').click() })
    expect(screen.getByTestId('current')).toHaveTextContent('data')
  })

  it('announces the view and moves focus into it at the commit, not at the click', async () => {
    render(<Harness onCommit={() => undefined} />)
    act(() => { button('Query').click() })
    expect(document.querySelector('[data-testid="focus-announcer"], [aria-live="polite"]')?.textContent ?? '').not.toContain('Query')
    await act(async () => { vi.advanceTimersByTime(20); await vi.dynamicImportSettled(); await Promise.resolve(); release(); await Promise.resolve(); await Promise.resolve() })
    await act(async () => { vi.advanceTimersByTime(20) })
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe('Query')
    expect(screen.getByTestId('current')).toHaveFocus()
  })

  it('leaves focus in a dialog the switch opened, and still announces the view (oxepod e2e: Connect in OxeQuery)', async () => {
    render(<><Harness onCommit={() => undefined} /><div role="dialog" aria-label="New connection"><input aria-label="Password" /></div></>)
    act(() => { button('Query').click() })
    act(() => { screen.getByLabelText('Password').focus() })
    await act(async () => { vi.advanceTimersByTime(20); await vi.dynamicImportSettled(); await Promise.resolve(); release(); await Promise.resolve(); await Promise.resolve() })
    await act(async () => { vi.advanceTimersByTime(20) })
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe('Query')
    expect(screen.getByLabelText('Password')).toHaveFocus()
  })

  it('keeps focus in an open menu when the switch arrives (OXE-387: Ctrl+2, then View in the menu bar)', async () => {
    render(<><Harness onCommit={() => undefined} /><div role="menu" aria-label="View"><div role="menuitem" tabIndex={-1}>Density</div></div></>)
    act(() => { button('Query').click() })
    act(() => { screen.getByRole('menuitem', { name: 'Density' }).focus() })
    await act(async () => { vi.advanceTimersByTime(20); await vi.dynamicImportSettled(); await Promise.resolve(); release(); await Promise.resolve(); await Promise.resolve() })
    await act(async () => { vi.advanceTimersByTime(20) })
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe('Query')
    expect(screen.getByRole('menuitem', { name: 'Density' })).toHaveFocus()
    expect(screen.getByTestId('current')).not.toHaveFocus()
  })

  it('on the slow path, focus and the announcement wait for the content, not the skeleton (#363 review M1)', async () => {
    const { rerender } = render(<Harness onCommit={() => undefined} skeleton />)
    act(() => { button('Query').click() })
    await act(async () => { vi.advanceTimersByTime(SKELETON_AFTER_MS + 50) })
    expect(screen.getByTestId('current')).toHaveTextContent('data')
    expect(document.querySelector('[aria-live="polite"]')?.textContent ?? '').not.toBe('Query')
    expect(screen.getByTestId('current')).not.toHaveFocus()
    rerender(<Harness onCommit={() => undefined} skeleton={false} />)
    await act(async () => { await Promise.resolve(); vi.advanceTimersByTime(20) })
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe('Query')
    expect(screen.getByTestId('current')).toHaveFocus()
  })
})
