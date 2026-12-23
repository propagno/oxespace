import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PRELOAD_FALLBACK_MS, REPEAT_ANNOUNCE_MS, Toaster, dismissToast, toast, toastDuration } from '../src/ui/Toast'
import { ANNOUNCE_AFTER_MOUNT_MS } from '../src/ui/ToastStack'

const shown: number[] = []
const raise = (...args: Parameters<typeof toast>): number => { let id = 0; act(() => { id = toast(...args) }); shown.push(id); return id }
const region = (): HTMLElement => screen.getByRole('region', { name: 'Notifications' })
const toasts = (): HTMLElement[] => [...region().querySelectorAll<HTMLElement>('[data-toast]')]
/** The stack is a lazy chunk; async acts let its import and the preload resolve. */
const settle = async (): Promise<void> => { for (let i = 0; i < 3; i++) await act(async () => { await Promise.resolve() }) }
const mount = async (ui: ReactElement): Promise<void> => { await act(async () => { render(ui) }); await settle() }
const tick = (ms: number): void => { act(() => { vi.advanceTimersByTime(ms) }) }

beforeAll(async () => { await import('../src/ui/ToastStack') })
// The idle preload runs at once here; the preload tests below replace it.
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('requestIdleCallback', (run: () => void) => { run(); return 1 }) })
afterEach(() => { act(() => { for (const id of shown.splice(0)) dismissToast(id) }); cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('toastDuration', () => {
  it('is 4 s plus about 60 ms a character, between 4 and 12 s', () => {
    expect(toastDuration({ title: '' })).toBe(4_000)
    expect(toastDuration({ title: 'Path copied' })).toBe(4_000 + 11 * 60)
    expect(toastDuration({ title: 'Saved', description: 'Your query is in the library.' })).toBe(4_000 + (5 + 29) * 60)
    expect(toastDuration({ title: 'x'.repeat(500) })).toBe(12_000)
  })
  it('auto-dismisses error and warning toasts after a bounded duration, and a caller duration always wins', () => {
    expect(toastDuration({ title: 'Push failed', intent: 'danger' })).toBe(8_000)
    expect(toastDuration({ title: 'Missing', intent: 'warning' })).toBe(5_000)
    expect(toastDuration({ title: 'x'.repeat(500), intent: 'warning' })).toBe(8_000)
    expect(toastDuration({ title: 'Path copied', duration: 1_500 })).toBe(1_500)
    expect(toastDuration({ title: 'Push failed', intent: 'danger', duration: 10_000 })).toBe(10_000)
    expect(toastDuration({ title: 'Kept', duration: 0 })).toBe(0)
  })
})

describe('Toaster', () => {
  it('is always in the page as a polite region; only failures are assertive', async () => {
    await mount(<Toaster />)
    expect(region()).toHaveAttribute('aria-live', 'polite')
    expect(region()).toBeEmptyDOMElement()
    raise({ title: 'Committed', intent: 'success' })
    raise({ title: 'Branch is behind', intent: 'warning' })
    raise({ title: 'Push failed', intent: 'danger' })
    const [success, warning, danger] = toasts()
    expect(success).not.toHaveAttribute('role')
    expect(warning).not.toHaveAttribute('role')
    expect(danger).toHaveAttribute('role', 'alert')
    expect(screen.getAllByRole('alert')).toEqual([danger])
  })

  it('never takes focus when it appears', async () => {
    await mount(<><button type="button">Editor</button><Toaster /></>)
    const editor = screen.getByRole('button', { name: 'Editor' })
    editor.focus()
    raise({ title: 'Saved', action: { label: 'Undo', run: () => {} } })
    raise({ title: 'Push failed', intent: 'danger' })
    expect(document.activeElement).toBe(editor)
  })

  it('merges a repeat into the toast showing, with a count, and restarts its timer', async () => {
    await mount(<Toaster />)
    const duration = toastDuration({ title: 'Path copied' })
    const first = raise({ title: 'Path copied', intent: 'success' })
    tick(duration - 100)
    for (let i = 0; i < 3; i++) expect(raise({ title: 'Path copied', intent: 'success' })).toBe(first)
    expect(toasts()).toHaveLength(1)
    expect(within(toasts()[0]).getByText('×4')).toHaveAttribute('aria-hidden', 'true')
    tick(duration - 100)
    expect(toasts()).toHaveLength(1)
    tick(200)
    expect(toasts()).toHaveLength(0)
  })

  it('keeps toasts that differ in intent or description apart', async () => {
    await mount(<Toaster />)
    raise({ title: 'Path copied', intent: 'success' })
    raise({ title: 'Path copied', intent: 'info' })
    raise({ title: 'Path copied', intent: 'success', description: 'C:/projects' })
    expect(toasts()).toHaveLength(3)
    expect(screen.queryByText(/×/)).toBeNull()
  })

  it('merges only the same message: "Copy path" and "Copy relative path" stay two toasts', async () => {
    // The merge key is the message as shown (its catalog key with its values): different keys never merge, so
    // alternating the two copies does not hide which one ran (homologation #245).
    await mount(<Toaster />)
    for (let i = 0; i < 2; i++) {
      raise({ title: 'Path copied', intent: 'success' })
      raise({ title: 'Relative path copied', intent: 'success' })
    }
    expect(toasts()).toHaveLength(2)
    expect(within(toasts()[0]).getByText('×2')).toHaveAttribute('aria-hidden', 'true')
    expect(within(toasts()[1]).getByText('×2')).toHaveAttribute('aria-hidden', 'true')
  })

  it('announces a burst of repeats once, with the final count', async () => {
    await mount(<Toaster />)
    raise({ title: 'Text copied', intent: 'success' })
    const spoken = toasts()[0].querySelector('.sr-only')!
    const observer = new MutationObserver(() => {})
    observer.observe(spoken, { childList: true, characterData: true, subtree: true })
    for (let i = 0; i < 3; i++) { tick(100); raise({ title: 'Text copied', intent: 'success' }) }
    expect(spoken).toHaveTextContent('')
    tick(REPEAT_ANNOUNCE_MS - 1)
    expect(spoken).toHaveTextContent('')
    tick(1)
    expect(spoken).toHaveTextContent('Repeated 4 times')
    expect(observer.takeRecords()).toHaveLength(1)
    observer.disconnect()
  })

  it('pauses while the pointer is over the stack and resumes with the time left', async () => {
    await mount(<Toaster />)
    const duration = toastDuration({ title: 'Committed' })
    raise({ title: 'Committed', intent: 'success' })
    tick(1_000)
    fireEvent.mouseEnter(region())
    tick(60_000)
    expect(toasts()).toHaveLength(1)
    fireEvent.mouseLeave(region())
    tick(duration - 1_000 - 50)
    expect(toasts()).toHaveLength(1)
    tick(100)
    expect(toasts()).toHaveLength(0)
  })

  it('runs onTimeout only when its time runs out: never on ✕, Escape, its action or a dismissToast (T40)', async () => {
    await mount(<Toaster />)
    const ended = vi.fn(), closed = vi.fn(), acted = vi.fn()
    raise({ title: 'Ends', duration: 5_000, onTimeout: ended, onDismiss: closed })
    tick(5_100)
    expect(ended).toHaveBeenCalledTimes(1)
    expect(closed).not.toHaveBeenCalled()
    const other = vi.fn()
    raise({ title: 'Closed', duration: 5_000, onTimeout: other })
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }))
    raise({ title: 'Acted', duration: 5_000, onTimeout: other, action: { label: 'Do', run: acted } })
    fireEvent.click(screen.getByRole('button', { name: 'Do' }))
    const id = raise({ title: 'Withdrawn', duration: 5_000, onTimeout: other })
    act(() => dismissToast(id))
    tick(20_000)
    expect(acted).toHaveBeenCalledTimes(1)
    expect(other).not.toHaveBeenCalled()
  })

  it('after a toast\'s action is clicked, later toasts still run out: the stack is not left paused (HML, B20 #486)', async () => {
    await mount(<><button type="button">Editor</button><Toaster /></>)
    const acted = vi.fn()
    raise({ title: 'Kept?', duration: 5_000, action: { label: 'Keep', run: acted } })
    const keep = screen.getByRole('button', { name: 'Keep' })
    act(() => { keep.focus() })
    act(() => { keep.click() })
    expect(acted).toHaveBeenCalledTimes(1)
    expect(toasts()).toHaveLength(0)
    const ended = vi.fn()
    raise({ title: 'Later', duration: 5_000, onTimeout: ended })
    tick(5_100)
    expect(ended).toHaveBeenCalledTimes(1)
    expect(toasts()).toHaveLength(0)
  })

  it('a toast taken down by code while it held focus does not leave the stack paused', async () => {
    await mount(<Toaster />)
    const id = raise({ title: 'Withdrawn', duration: 5_000 })
    act(() => { screen.getByRole('button', { name: 'Dismiss notification' }).focus() })
    act(() => dismissToast(id))
    const ended = vi.fn()
    raise({ title: 'Next', duration: 5_000, onTimeout: ended })
    tick(5_100)
    expect(ended).toHaveBeenCalledTimes(1)
  })

  it('pauses while the window is hidden: a toast nobody can see does not run out', async () => {
    await mount(<Toaster />)
    const ended = vi.fn()
    raise({ title: 'Unseen', duration: 5_000, onTimeout: ended })
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    tick(60_000)
    expect(ended).not.toHaveBeenCalled()
    visibility.mockReturnValue('visible')
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    tick(5_100)
    expect(ended).toHaveBeenCalledTimes(1)
    visibility.mockRestore()
  })

  it('pauses while focus is inside the stack', async () => {
    await mount(<><button type="button">Editor</button><Toaster /></>)
    raise({ title: 'Committed', intent: 'success' })
    act(() => { screen.getByRole('button', { name: 'Dismiss notification' }).focus() })
    tick(60_000)
    expect(toasts()).toHaveLength(1)
    act(() => { screen.getByRole('button', { name: 'Editor' }).focus() })
    tick(toastDuration({ title: 'Committed' }) + 10)
    expect(toasts()).toHaveLength(0)
  })

  it('has a named close button on every toast', async () => {
    await mount(<Toaster />)
    raise({ title: 'Committed', intent: 'success' })
    raise({ title: 'Push failed', intent: 'danger' })
    const close = screen.getAllByRole('button', { name: 'Dismiss notification' })
    expect(close).toHaveLength(2)
    fireEvent.click(close[1])
    expect(screen.queryByText('Push failed')).toBeNull()
    expect(screen.getByText('Committed')).toBeInTheDocument()
  })

  it('closes the focused toast on Escape and hands focus on without losing it', async () => {
    await mount(<><button type="button">Editor</button><Toaster /></>)
    const editor = screen.getByRole('button', { name: 'Editor' })
    raise({ title: 'First', intent: 'danger' })
    raise({ title: 'Second', intent: 'danger' })
    editor.focus()
    const [first, second] = screen.getAllByRole('button', { name: 'Dismiss notification' })
    act(() => { first.focus() })
    fireEvent.keyDown(first, { key: 'Escape' })
    expect(screen.queryByText('First')).toBeNull()
    expect(document.activeElement).toBe(second)
    fireEvent.keyDown(second, { key: 'Escape' })
    expect(toasts()).toHaveLength(0)
    expect(document.activeElement).toBe(editor)
  })

  it('ignores Escape from outside the stack', async () => {
    await mount(<><button type="button">Editor</button><Toaster /></>)
    raise({ title: 'Push failed', intent: 'danger' })
    fireEvent.keyDown(screen.getByRole('button', { name: 'Editor' }), { key: 'Escape' })
    expect(toasts()).toHaveLength(1)
  })
})

describe('Toaster before the stack loads', () => {
  it('preloads the stack at idle after the first paint', async () => {
    let idle: (() => void) | undefined
    const requestIdleCallback = vi.fn((run: () => void) => { idle = run; return 7 })
    vi.stubGlobal('requestIdleCallback', requestIdleCallback)
    await mount(<Toaster />)
    expect(requestIdleCallback).toHaveBeenCalledWith(expect.any(Function), { timeout: PRELOAD_FALLBACK_MS })
    expect(screen.queryByRole('region', { name: 'Notifications' })).toBeNull()
    await act(async () => { idle!() }); await settle()
    expect(region()).toBeEmptyDOMElement()
  })

  it('falls back to a timer without requestIdleCallback', async () => {
    vi.stubGlobal('requestIdleCallback', undefined)
    await mount(<Toaster />)
    tick(PRELOAD_FALLBACK_MS - 1); await settle()
    expect(screen.queryByRole('region', { name: 'Notifications' })).toBeNull()
    tick(1); await settle()
    expect(region()).toBeEmptyDOMElement()
  })

  it('keeps toasts raised before it loads, then shows and announces them in the region', async () => {
    vi.stubGlobal('requestIdleCallback', () => 1)
    raise({ title: 'Could not read the settings', intent: 'danger' })
    raise({ title: 'Workspace restored', intent: 'info' })
    await mount(<Toaster />)
    // The live region comes first, empty, so the toasts that follow are a change screen readers hear.
    expect(region()).toHaveAttribute('aria-live', 'polite')
    expect(region()).toBeEmptyDOMElement()
    const observer = new MutationObserver(() => {})
    observer.observe(region(), { childList: true })
    tick(ANNOUNCE_AFTER_MOUNT_MS)
    const added = observer.takeRecords().flatMap(record => [...record.addedNodes])
    observer.disconnect()
    expect(added).toHaveLength(2)
    expect(toasts().map(item => item.textContent)).toEqual([expect.stringContaining('Could not read the settings'), expect.stringContaining('Workspace restored')])
    expect(screen.getByRole('alert')).toHaveTextContent('Could not read the settings')
    expect(toasts()[1]).not.toHaveAttribute('role')
  })
})
