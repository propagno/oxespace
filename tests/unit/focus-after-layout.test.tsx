import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { focusPaneAfterLayout } from '../../src/keyboard/focusAfterLayout'

/**
 * OXE-568 · Ctrl+Shift+F, Ctrl+Shift+Enter and Ctrl+Shift+\ left the focus on <body> (QA-Code run 46300300495, J8):
 * the element that had it was hidden or removed by the new layout. Each now ends on the surface it opened or the pane.
 */
const frames = (): void => { vi.advanceTimersByTime(40) }

function pane(id: string): { container: HTMLElement; terminal: HTMLTextAreaElement } {
  const container = document.body.appendChild(document.createElement('section'))
  container.dataset.testid = 'pane-container'
  container.dataset.paneId = id
  container.tabIndex = -1
  const terminal = container.appendChild(document.createElement('textarea'))
  window.addEventListener('oxe:focus-pane', (event) => { if ((event as CustomEvent<{ paneId: string }>).detail.paneId === id) terminal.focus() })
  return { container, terminal }
}

describe('OXE-568 · layout commands leave the focus somewhere visible', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    // jsdom lays nothing out: every connected element counts as visible here.
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (this: HTMLElement) {
      return (this.isConnected ? [{}] : []) as unknown as DOMRectList
    })
  })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); document.body.innerHTML = '' })

  test('maximizar e restaurar pelo teclado mantêm o foco no pane', () => {
    const { terminal } = pane('p1')
    document.body.focus()
    focusPaneAfterLayout(() => 'p1')
    frames()
    expect(document.activeElement).toBe(terminal)
  })

  test('a pane without a terminal takes the focus itself', () => {
    const container = document.body.appendChild(document.createElement('section'))
    container.dataset.testid = 'pane-container'
    container.dataset.paneId = 'browser'
    container.tabIndex = -1
    focusPaneAfterLayout(() => 'browser')
    frames()
    expect(document.activeElement).toBe(container)
  })

  test('a refused split leaves a visible focus where it was', () => {
    pane('p1')
    const other = document.body.appendChild(document.createElement('button'))
    other.focus()
    focusPaneAfterLayout(() => 'p1', { whenLost: true })
    frames()
    expect(document.activeElement).toBe(other)
  })

  test('Ctrl+Shift+F leva o foco para a busca e devolve ao fechar', () => {
    const { terminal } = pane('p1')
    // Find in files was open with the focus in its field; closing removes the field and the focus with it.
    const panel = document.body.appendChild(document.createElement('div'))
    const field = panel.appendChild(document.createElement('input'))
    field.focus()
    panel.remove()
    expect(document.activeElement).toBe(document.body)
    focusPaneAfterLayout(() => 'p1', { whenLost: true })
    frames()
    expect(document.activeElement).toBe(terminal)
  })

  test('a pane of a workspace not on screen is never focused', () => {
    const { container, terminal } = pane('hidden')
    vi.spyOn(container, 'getClientRects').mockReturnValue([] as unknown as DOMRectList)
    focusPaneAfterLayout(() => 'hidden')
    frames()
    expect(document.activeElement).not.toBe(terminal)
    expect(document.activeElement).not.toBe(container)
  })
})
