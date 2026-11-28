// @vitest-environment jsdom
/**
 * OXE-507 · Opening a workspace of 8 panes over a hidden 8-pane workspace evicted one hidden warm pane per new pane
 * (WARM_WEBGL_POOL_SIZE). Each eviction gave the WebGL context back and xterm fell back to its DOM renderer, which
 * rendered every row and measured glyphs inside the hidden workspace (content-visibility: hidden): a forced layout of
 * the whole hidden workspace per read, 1.5 s of the open on the Windows CI (run 46168647679). The hidden terminal is
 * now collapsed (display: none) before its WebGL goes, and gets its display back before it loads WebGL again.
 * The eviction itself stays synchronous and LRU (tests/acceptance/oxe451/a3-webgl-lru-eviction-budget.test.ts).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import { collapseHiddenTerminal, createTerminalWebglController, createWarmWebglPool, getActiveWebglContextCount, WARM_WEBGL_POOL_SIZE } from '../../src/components/Terminal/webglPool'
import { MAX_WEBGL_CONTEXTS } from '../../src/components/Terminal/webglBudget'
import { isTerminalHostHidden } from '../../src/components/Terminal/terminalVisibility'

interface FakeAddonRecord { paneId: string; displayAtLoad: string; displayAtDispose: string | null }
const { records } = vi.hoisted(() => ({ records: [] as Array<{ paneId: string; displayAtLoad: string; displayAtDispose: string | null }> }))

vi.mock('../../src/components/Terminal/webglAddonLoader', () => {
  class FakeWebglAddon {
    record: FakeAddonRecord | null = null
    onContextLoss(): { dispose: () => void } { return { dispose: () => undefined } }
    activate(terminal: { element?: HTMLElement; paneId: string }): void {
      this.record = { paneId: terminal.paneId, displayAtLoad: terminal.element?.style.display ?? '', displayAtDispose: null }
      records.push(this.record)
      this.terminal = terminal
    }
    terminal: { element?: HTMLElement } | null = null
    // xterm swaps to its DOM renderer here and renders/measures at once: what matters is whether the element is laid out.
    dispose(): void { if (this.record) this.record.displayAtDispose = this.terminal?.element?.style.display ?? '' }
  }
  return {
    loadedWebglAddon: () => FakeWebglAddon,
    loadWebglAddon: () => Promise.resolve(),
    supportsWebgl2: () => true
  }
})

interface FakePane {
  id: string
  host: HTMLElement
  element: HTMLElement
  controller: ReturnType<typeof createTerminalWebglController>
}

function workspace(name: string, panes: number, pool: ReturnType<typeof createWarmWebglPool>): { root: HTMLElement; panes: FakePane[] } {
  const root = document.body.appendChild(document.createElement('div'))
  root.className = 'workspace-host'
  root.dataset.ws = name
  const list: FakePane[] = []
  for (let i = 0; i < panes; i++) {
    const host = root.appendChild(document.createElement('div'))
    const element = host.appendChild(document.createElement('div'))
    element.className = 'xterm'
    const id = `${name}-${i}`
    const terminal = { element, paneId: id, rows: 24, loadAddon(addon: { activate: (t: unknown) => void }) { addon.activate(terminal) }, refresh: vi.fn(), options: {} }
    const controller = createTerminalWebglController({
      terminal: terminal as unknown as Terminal,
      isDisposed: () => false,
      isHidden: () => isTerminalHostHidden(host),
      warmPool: pool
    })
    list.push({ id, host, element, controller })
  }
  return { root, panes: list }
}

/** What TerminalView does: a visible pane enters the pool and loads WebGL; an evicted hidden one releases it. */
function show(pane: FakePane, pool: ReturnType<typeof createWarmWebglPool>): void {
  pool.touchVisible(pane.id, () => { if (isTerminalHostHidden(pane.host)) pane.controller.release() })
  pane.controller.load()
}
function hide(pane: FakePane, pool: ReturnType<typeof createWarmWebglPool>): void {
  pool.markHidden(pane.id, () => pane.controller.release())
}

describe('OXE-507 · opening panes over a hidden warm workspace', () => {
  beforeEach(() => { records.length = 0 })
  afterEach(() => { document.body.innerHTML = '' })

  test('abrir panes novos sobre um workspace escondido libera o WebGL dos escondidos com o terminal recolhido', () => {
    const pool = createWarmWebglPool({ maxWarm: WARM_WEBGL_POOL_SIZE, idleMs: 0 })
    const before = getActiveWebglContextCount()
    const a = workspace('a', 8, pool)
    for (const pane of a.panes) show(pane, pool)
    expect(getActiveWebglContextCount() - before).toBe(8)

    // Workspace A goes to the background, warm.
    a.root.classList.add('workspace-host-hidden')
    for (const pane of a.panes) hide(pane, pool)

    // Workspace B opens with 8 panes: each new pane evicts the oldest hidden pane of A, at once (LRU budget).
    const b = workspace('b', 8, pool)
    for (const [index, pane] of b.panes.entries()) {
      show(pane, pool)
      expect(pool.size()).toBeLessThanOrEqual(WARM_WEBGL_POOL_SIZE)
      expect(a.panes[index].controller.hasAddon()).toBe(false)
      expect(getActiveWebglContextCount() - before).toBeLessThanOrEqual(MAX_WEBGL_CONTEXTS)
    }
    const released = records.filter(r => r.paneId.startsWith('a-'))
    expect(released).toHaveLength(8)
    // Every hidden pane's DOM fallback ran against a collapsed terminal, never a laid-out one.
    expect(released.map(r => r.displayAtDispose)).toEqual(Array(8).fill('none'))
    expect(a.panes.every(p => p.element.style.display === 'none' && p.controller.isCollapsed())).toBe(true)
    // The panes being opened are never collapsed.
    expect(b.panes.every(p => p.element.style.display === '' && !p.controller.isCollapsed() && p.controller.hasAddon())).toBe(true)
    expect(getActiveWebglContextCount() - before).toBe(8)

    // Back to A: B goes to the background, and each A pane gets its display back before WebGL loads again.
    b.root.classList.add('workspace-host-hidden')
    for (const pane of b.panes) hide(pane, pool)
    a.root.classList.remove('workspace-host-hidden')
    for (const pane of a.panes) show(pane, pool)
    const reloaded = records.filter(r => r.paneId.startsWith('a-')).slice(8)
    expect(reloaded).toHaveLength(8)
    expect(reloaded.map(r => r.displayAtLoad)).toEqual(Array(8).fill(''))
    expect(a.panes.every(p => p.element.style.display === '' && !p.controller.isCollapsed() && p.controller.hasAddon())).toBe(true)

    for (const pane of [...a.panes, ...b.panes]) { pool.remove(pane.id); pane.controller.release() }
    expect(getActiveWebglContextCount()).toBe(before)
    pool.dispose()
  })

  test('um pane visível que perde o WebGL não é recolhido, e um pane escondido continua recolhido até ser mostrado', () => {
    const pool = createWarmWebglPool({ maxWarm: WARM_WEBGL_POOL_SIZE, idleMs: 0 })
    const ws = workspace('c', 2, pool)
    const [visible, other] = ws.panes
    show(visible, pool)
    show(other, pool)
    // A visible pane released (e.g. the DOM fallback at the context limit) keeps its layout.
    visible.controller.release()
    expect(visible.element.style.display).toBe('')
    expect(visible.controller.isCollapsed()).toBe(false)

    // A hidden pane is collapsed on release; a load while still hidden keeps it collapsed.
    ws.root.classList.add('workspace-host-hidden')
    other.controller.release()
    expect(other.element.style.display).toBe('none')
    other.controller.load()
    expect(other.element.style.display).toBe('none')
    ws.root.classList.remove('workspace-host-hidden')
    other.controller.load()
    expect(other.element.style.display).toBe('')
    expect(other.controller.hasAddon()).toBe(true)

    for (const pane of ws.panes) { pool.remove(pane.id); pane.controller.release() }
    pool.dispose()
  })

  test('collapseHiddenTerminal keeps the element\'s own display and does nothing without an element or twice', () => {
    const element = document.createElement('div')
    element.style.display = 'flex'
    const restore = collapseHiddenTerminal({ element } as unknown as Terminal)
    expect(element.style.display).toBe('none')
    expect(collapseHiddenTerminal({ element } as unknown as Terminal)).toBeNull()
    restore?.()
    expect(element.style.display).toBe('flex')
    expect(collapseHiddenTerminal({ element: undefined } as unknown as Terminal)).toBeNull()
  })
})
