// OXE-498 · The overlays a key opens (command bar, command menu, Usage & limits) are warmed by the idle preload, so their
// first opening renders at once instead of suspending the window's boundary (~300 ms of React's fallback hold plus the
// chunk and its stylesheet: 330–815 ms on CI). Behavioural: the real idle preload runs, the real chunks are watched.
import { act, cleanup, render, screen } from '@testing-library/react'
import { Suspense, createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chunk } from '../src/lib/chunk'

vi.mock('../src/components/CommandBar/CommandBarHost', () => ({ CommandBarHost: () => createElement('div', { 'data-testid': 'command-bar-stub' }) }))
vi.mock('../src/components/CommandMenu/CommandMenu', () => ({ CommandMenu: () => createElement('div', { 'data-testid': 'command-menu-stub' }) }))
vi.mock('../src/commands/CommandContributors', () => ({ CodeCommandContributor: () => null, ThreadCommandContributor: () => null }))
vi.mock('../src/components/Usage/UsageModal', () => ({ UsageModal: () => createElement('div', { 'data-testid': 'usage-stub' }) }))
// The other idle targets stay out of the way: only the overlays are watched.
vi.mock('../src/components/Settings/SettingsHost', () => ({ preloadSettings: vi.fn(async () => undefined) }))
vi.mock('../src/components/Workspace/usageChunk', () => ({ USAGE_CHUNK: { load: vi.fn(async () => ({})), get: () => undefined } }))

const { OVERLAY_CHUNKS, CommandBarHost, CommandMenu, UsageModal } = await import('../src/app/overlayChunks')
const { preloadOverlays, runIdlePreload } = await import('../src/lib/idlePreload')

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear() })

/** The window is idle at once: requestIdleCallback runs its task on the next microtask. */
function idleAtOnce(): void {
  vi.stubGlobal('requestIdleCallback', (task: () => void) => { queueMicrotask(task); return 1 })
  vi.stubGlobal('cancelIdleCallback', () => undefined)
}

describe('OXE-498 · first opening of the overlays', () => {
  it('o pré-carregamento em ocioso aquece a barra, o menu de comandos e o modal de uso', async () => {
    idleAtOnce()
    expect(OVERLAY_CHUNKS.commandBar.get()).toBeUndefined()
    // A machine that skips the view preload (no deviceMemory) still warms the overlays, with Settings.
    const loaded = await runIdlePreload(() => false, { recent: 'code', env: { navigator: {} } })
    expect(loaded).toEqual(['settings'])
    expect(OVERLAY_CHUNKS.commandBar.get()).toBeDefined()
    expect(OVERLAY_CHUNKS.commandMenu.get()).toBeDefined()
    expect(OVERLAY_CHUNKS.usage.get()).toBeDefined()
  })

  it('uma sobreposição pré-carregada abre sem suspender', async () => {
    idleAtOnce()
    await preloadOverlays(Object.values(OVERLAY_CHUNKS))
    const fallback = createElement('div', { 'data-testid': 'suspended' })
    // One synchronous render, no await: a lazy part that suspended would show the fallback here.
    act(() => {
      render(createElement(Suspense, { fallback }, [
        createElement(CommandBarHost as never, { key: 'bar' }),
        createElement(CommandMenu as never, { key: 'menu' }),
        createElement(UsageModal as never, { key: 'usage' })
      ]))
    })
    expect(screen.queryByTestId('suspended')).toBeNull()
    expect(screen.getByTestId('command-bar-stub')).toBeInTheDocument()
    expect(screen.getByTestId('command-menu-stub')).toBeInTheDocument()
    expect(screen.getByTestId('usage-stub')).toBeInTheDocument()
  })

  it('uma falha no pré-carregamento deixa a sobreposição carregar sob demanda', async () => {
    let attempts = 0
    const failing = chunk(async () => { attempts++; if (attempts === 1) throw new Error('offline'); return { ok: true } })
    const after = chunk(async () => ({ later: true }))
    const slots: Array<() => void> = []
    const preload = preloadOverlays([failing, after], task => { slots.push(task) })
    // One chunk per idle slot: nothing loads before the window is idle.
    expect(attempts).toBe(0)
    while (slots.length || attempts === 0 || !after.get()) {
      const next = slots.shift()
      if (next) next()
      await Promise.resolve()
    }
    await preload
    expect(failing.get()).toBeUndefined()
    expect(after.get()).toEqual({ later: true })
    // The first opening loads it again.
    await expect(failing.load()).resolves.toEqual({ ok: true })
    expect(attempts).toBe(2)
  })
})
