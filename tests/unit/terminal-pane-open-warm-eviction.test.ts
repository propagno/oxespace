// @vitest-environment jsdom
/**
 * OXE-507 · Opening a workspace of 8 panes over a hidden 8-pane workspace evicted one hidden warm pane per new pane
 * (WARM_WEBGL_POOL_SIZE). Each eviction gave the WebGL context back and xterm fell back to its DOM renderer, which
 * rendered every row and measured glyphs inside the hidden workspace (content-visibility: hidden): a forced layout of
 * the whole hidden workspace per read, 1.1-1.5 s of the open on the Windows CI (runs 46168647679, 46183185926). The hidden
 * terminal is now collapsed (display: none) and its renderer paused before its WebGL goes, so the fallback renders
 * nothing; it gets its display back before it loads WebGL again, and its renderer resumes once WebGL is in place.
 * The eviction itself stays synchronous and LRU (tests/acceptance/oxe451/a3-webgl-lru-eviction-budget.test.ts).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import { collapseHiddenTerminal, createTerminalWebglController, setTerminalRendererPaused, createWarmWebglPool, getActiveWebglContextCount, WARM_WEBGL_POOL_SIZE } from '../../src/components/Terminal/webglPool'
import { MAX_WEBGL_CONTEXTS } from '../../src/components/Terminal/webglBudget'
import { isCodeViewShown, isTerminalHostHidden } from '../../src/components/Terminal/terminalVisibility'

interface FakeAddonRecord { paneId: string; displayAtLoad: string; pausedAtLoad: boolean; displayAtDispose: string | null; pausedAtDispose: boolean | null }
const { records } = vi.hoisted(() => ({ records: [] as Array<{ paneId: string; displayAtLoad: string; pausedAtLoad: boolean; displayAtDispose: string | null; pausedAtDispose: boolean | null }> }))
type FakeTerm = { element?: HTMLElement; paneId: string; _core: { _renderService: { paused: boolean } } }

vi.mock('../../src/components/Terminal/webglAddonLoader', () => {
  class FakeWebglAddon {
    record: FakeAddonRecord | null = null
    onContextLoss(): { dispose: () => void } { return { dispose: () => undefined } }
    activate(terminal: FakeTerm): void {
      this.record = { paneId: terminal.paneId, displayAtLoad: terminal.element?.style.display ?? '', pausedAtLoad: terminal._core._renderService.paused, displayAtDispose: null, pausedAtDispose: null }
      records.push(this.record)
      this.terminal = terminal
    }
    terminal: FakeTerm | null = null
    // xterm swaps to its DOM renderer here and renders/measures at once unless its RenderService is paused.
    dispose(): void {
      if (!this.record || !this.terminal) return
      this.record.displayAtDispose = this.terminal.element?.style.display ?? ''
      this.record.pausedAtDispose = this.terminal._core._renderService.paused
    }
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
  paused: () => boolean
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
    // xterm's RenderService: its IntersectionObserver handler is what pauses and resumes rendering.
    const renderService = { paused: false, _handleIntersectionChange(entry: { isIntersecting: boolean }) { this.paused = !entry.isIntersecting } }
    const terminal = { element, paneId: id, rows: 24, _core: { _renderService: renderService }, loadAddon(addon: { activate: (t: unknown) => void }) { addon.activate(terminal) }, refresh: vi.fn(), options: {} }
    const controller = createTerminalWebglController({
      terminal: terminal as unknown as Terminal,
      isDisposed: () => false,
      isHidden: () => isTerminalHostHidden(host),
      warmPool: pool
    })
    list.push({ id, host, element, paused: () => renderService.paused, controller })
  }
  return { root, panes: list }
}

/** What TerminalView does: a visible pane enters the pool and loads WebGL; an evicted hidden one releases it. */
function show(pane: FakePane, pool: ReturnType<typeof createWarmWebglPool>): void {
  pool.touchVisible(pane.id, () => { if (isTerminalHostHidden(pane.host)) pane.controller.release({ collapse: isCodeViewShown() }) })
  pane.controller.load()
}
/** OXE-504 · Panes shown together get their WebGL contexts one task apart: let the queued ones run. */
async function drainWebglQueue(): Promise<void> {
  for (let i = 0; i < 24; i++) await new Promise(resolve => setTimeout(resolve, 0))
}
function hide(pane: FakePane, pool: ReturnType<typeof createWarmWebglPool>): void {
  pool.markHidden(pane.id, () => pane.controller.release({ collapse: isCodeViewShown() }))
}

describe('OXE-507 · opening panes over a hidden warm workspace', () => {
  beforeEach(() => { records.length = 0 })
  afterEach(() => { document.body.innerHTML = '' })

  test('abrir panes novos sobre um workspace escondido libera o WebGL dos escondidos com o terminal recolhido', async () => {
    const pool = createWarmWebglPool({ maxWarm: WARM_WEBGL_POOL_SIZE, idleMs: 0 })
    const before = getActiveWebglContextCount()
    const a = workspace('a', 8, pool)
    for (const pane of a.panes) show(pane, pool)
    await drainWebglQueue()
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
    await drainWebglQueue()
    const released = records.filter(r => r.paneId.startsWith('a-'))
    expect(released).toHaveLength(8)
    // Every hidden pane's DOM fallback ran against a collapsed terminal with a paused renderer: it rendered nothing.
    expect(released.map(r => r.displayAtDispose)).toEqual(Array(8).fill('none'))
    expect(released.map(r => r.pausedAtDispose)).toEqual(Array(8).fill(true))
    expect(a.panes.every(p => p.element.style.display === 'none' && p.controller.isCollapsed() && p.paused() && p.controller.isRendererPaused())).toBe(true)
    // The panes being opened are never collapsed.
    expect(b.panes.every(p => p.element.style.display === '' && !p.controller.isCollapsed() && !p.paused() && p.controller.hasAddon())).toBe(true)
    expect(getActiveWebglContextCount() - before).toBe(8)

    // Back to A: B goes to the background, and each A pane gets its display back before WebGL loads again.
    b.root.classList.add('workspace-host-hidden')
    for (const pane of b.panes) hide(pane, pool)
    a.root.classList.remove('workspace-host-hidden')
    for (const pane of a.panes) show(pane, pool)
    await drainWebglQueue()
    const reloaded = records.filter(r => r.paneId.startsWith('a-')).slice(8)
    expect(reloaded).toHaveLength(8)
    expect(reloaded.map(r => r.displayAtLoad)).toEqual(Array(8).fill(''))
    // WebGL went in while the renderer was still paused; it resumes after, so that render is the only one.
    expect(reloaded.map(r => r.pausedAtLoad)).toEqual(Array(8).fill(true))
    expect(a.panes.every(p => p.element.style.display === '' && !p.controller.isCollapsed() && !p.paused() && p.controller.hasAddon())).toBe(true)

    for (const pane of [...a.panes, ...b.panes]) { pool.remove(pane.id); pane.controller.release() }
    expect(getActiveWebglContextCount()).toBe(before)
    pool.dispose()
  })

  test('um pane visível que perde o WebGL não é recolhido, e um pane escondido continua recolhido até ser mostrado', async () => {
    const pool = createWarmWebglPool({ maxWarm: WARM_WEBGL_POOL_SIZE, idleMs: 0 })
    const ws = workspace('c', 2, pool)
    const [visible, other] = ws.panes
    show(visible, pool)
    show(other, pool)
    await drainWebglQueue()
    // A visible pane released (e.g. the DOM fallback at the context limit) keeps its layout.
    visible.controller.release()
    expect(visible.element.style.display).toBe('')
    expect(visible.controller.isCollapsed()).toBe(false)
    expect(visible.paused()).toBe(false)

    // A hidden pane is collapsed on release; a load while still hidden keeps it collapsed.
    ws.root.classList.add('workspace-host-hidden')
    // The LRU eviction's release (inside OxeCode) collapses it.
    other.controller.release({ collapse: true })
    expect(other.element.style.display).toBe('none')
    expect(other.paused()).toBe(true)
    other.controller.load()
    expect(other.element.style.display).toBe('none')
    expect(other.paused()).toBe(true)
    ws.root.classList.remove('workspace-host-hidden')
    other.controller.load()
    expect(other.element.style.display).toBe('')
    expect(other.paused()).toBe(false)
    expect(other.controller.hasAddon()).toBe(true)

    for (const pane of ws.panes) { pool.remove(pane.id); pane.controller.release() }
    pool.dispose()
  })

  test('sair do OxeCode devolve só o contexto, sem recolher nem pausar; a expulsão LRU dentro do OxeCode recolhe e pausa', async () => {
    const pool = createWarmWebglPool({ maxWarm: WARM_WEBGL_POOL_SIZE, idleMs: 0 })
    const ws = workspace('d', 2, pool)
    for (const pane of ws.panes) show(pane, pool)
    await drainWebglQueue()
    expect(ws.panes.every(p => p.controller.hasAddon())).toBe(true)

    // Leaving OxeCode: every workspace host is hidden, and the idle release (OXE-494) evicts all hidden panes.
    ws.root.classList.add('workspace-host-hidden')
    for (const pane of ws.panes) hide(pane, pool)
    expect(pool.evictAllHidden()).toBe(2)
    expect(ws.panes.every(p => !p.controller.hasAddon())).toBe(true)
    expect(ws.panes.every(p => p.element.style.display === '' && !p.controller.isCollapsed() && !p.paused() && !p.controller.isRendererPaused())).toBe(true)

    // Back in OxeCode, another workspace on screen: the LRU eviction of a hidden pane collapses and pauses it.
    ws.root.classList.remove('workspace-host-hidden')
    for (const pane of ws.panes) show(pane, pool)
    const shownWs = workspace('e', 1, pool)
    show(shownWs.panes[0], pool)
    await drainWebglQueue()
    ws.root.classList.add('workspace-host-hidden')
    for (const pane of ws.panes) hide(pane, pool)
    expect(pool.evictOldestHidden()).toBe(true)
    const evicted = ws.panes.find(p => !p.controller.hasAddon())!
    expect([evicted.element.style.display, evicted.controller.isCollapsed(), evicted.paused()]).toEqual(['none', true, true])

    for (const pane of [...ws.panes, ...shownWs.panes]) { pool.remove(pane.id); pane.controller.release() }
    pool.dispose()
  })

  test('setTerminalRendererPaused is a no-op without the xterm RenderService', () => {
    expect(setTerminalRendererPaused({} as unknown as Terminal, true)).toBe(false)
    expect(setTerminalRendererPaused({ _core: { _renderService: {} } } as unknown as Terminal, true)).toBe(false)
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
