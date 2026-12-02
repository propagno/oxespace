import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitControlStatus } from '../../shared/types/git'
import { OxeMotionMark } from '../../src/components/Brand/OxeLogo'
import { GitControlPanel } from '../../src/components/GitHub/GitControlPanel'
import { ModeSwitch } from '../../src/components/Navigation/ModeSwitch'
import { NewWorkspaceModal } from '../../src/components/Workspace/NewWorkspaceModal'
import { TitleTooltips } from '../../src/ui/TitleTooltips'

const ROOT = process.cwd()
const readCss = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Onda 1 · OXESpace Signature Motion Vocabulary & OxeMotionMark', () => {
  it('declares compositor-only signature keyframes in src/styles/motion.css with reduced-motion fallbacks', () => {
    const motionCss = readCss('src/styles/motion.css')
    for (const name of ['oxe-cactus-breathe', 'oxe-cactus-wave', 'oxe-text-shimmer', 'oxe-settle-in', 'oxe-flash-highlight']) {
      expect(motionCss).toContain(`@keyframes ${name}`)
    }
    expect(motionCss).toMatch(/:root\[data-motion='reduce'\]\s+\.oxe-text-shimmer/)
    expect(motionCss).toMatch(/:root\[data-motion='reduce'\]\s+\.oxe-settle-in/)
    expect(motionCss).toMatch(/:root\[data-motion='reduce'\]\s+\.oxe-flash-highlight::after/)
  })

  it('fixes SVG joint transforms with transform-box: fill-box and supports all motion phases', () => {
    const logoCss = readCss('src/components/Brand/OxeLogo.module.css')
    expect(logoCss).toMatch(/\.trunk,\s*\.armLeft,\s*\.armRight\s*\{[^}]*transform-box:\s*fill-box/)
    expect(logoCss).toMatch(/\.trunk\s*\{[^}]*transform-origin:\s*center bottom/)
    expect(logoCss).toMatch(/\.armLeft\s*\{[^}]*transform-origin:\s*right bottom/)
    expect(logoCss).toMatch(/\.armRight\s*\{[^}]*transform-origin:\s*left bottom/)

    const { container, rerender } = render(<OxeMotionMark size={16} />)
    const svg = container.querySelector('[data-ui="oxespace-motion"]')!
    expect(svg).toHaveAttribute('data-phase', 'thinking')
    expect(svg.classList.contains('oxe-confirm')).toBe(false)

    rerender(<OxeMotionMark size={16} phase="preparing" />)
    expect(svg).toHaveAttribute('data-phase', 'preparing')

    rerender(<OxeMotionMark size={16} phase="working" />)
    expect(svg).toHaveAttribute('data-phase', 'working')

    rerender(<OxeMotionMark size={16} phase="done" />)
    expect(svg).toHaveAttribute('data-phase', 'done')
    expect(svg.classList.contains('oxe-confirm')).toBe(true)
  })
})

describe('Onda 1 · Group C #2 TitleTooltips orphan dismissal', () => {
  it('dismisses an open tooltip immediately when its target unmounts from the DOM', async () => {
    vi.useFakeTimers()
    const { rerender } = render(
      <>
        <TitleTooltips />
        <button type="button" title="Nova conversa">New</button>
      </>
    )
    fireEvent.pointerOver(screen.getByText('New'))
    act(() => { vi.advanceTimersByTime(420) })
    expect(screen.getByRole('tooltip')).toHaveTextContent('Nova conversa')

    rerender(<TitleTooltips />)
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('dismisses on click and suppresses immediate post-click pointerover re-open', () => {
    vi.useFakeTimers()
    render(
      <>
        <TitleTooltips />
        <button type="button" title="Configurações">Settings</button>
      </>
    )
    const btn = screen.getByText('Settings')
    fireEvent.pointerOver(btn)
    act(() => { vi.advanceTimersByTime(420) })
    expect(screen.getByRole('tooltip')).toHaveTextContent('Configurações')

    // Click dismisses and restores title; an immediate bounce pointerover must NOT re-open it.
    fireEvent.pointerDown(btn)
    fireEvent.click(btn)
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(btn).toHaveAttribute('title', 'Configurações')

    fireEvent.pointerOver(btn)
    act(() => { vi.advanceTimersByTime(420) })
    expect(screen.queryByRole('tooltip')).toBeNull()

    // After the brief suppression window expires, normal hover works again.
    act(() => { vi.advanceTimersByTime(100) })
    fireEvent.pointerOver(btn)
    act(() => { vi.advanceTimersByTime(420) })
    expect(screen.getByRole('tooltip')).toHaveTextContent('Configurações')
  })

  it('dismisses on route/window events (hashchange, popstate, resize, auxclick) and when hidden', async () => {
    vi.useFakeTimers()
    render(
      <>
        <TitleTooltips />
        <button type="button" title="Switch view">Switch</button>
      </>
    )
    const btn = screen.getByText('Switch')

    for (const trigger of [
      () => fireEvent(window, new Event('hashchange')),
      () => fireEvent(window, new Event('popstate')),
      () => fireEvent(window, new Event('resize')),
      () => fireEvent(btn, new MouseEvent('auxclick', { bubbles: true }))
    ]) {
      act(() => { vi.advanceTimersByTime(500) })
      fireEvent.pointerOver(btn)
      act(() => { vi.advanceTimersByTime(420) })
      expect(screen.getByRole('tooltip')).toHaveTextContent('Switch view')
      trigger()
      expect(screen.queryByRole('tooltip')).toBeNull()
    }

    // Target becoming hidden while tooltip is open dismisses via MutationObserver.
    act(() => { vi.advanceTimersByTime(500) })
    fireEvent.pointerOver(btn)
    act(() => { vi.advanceTimersByTime(420) })
    expect(screen.getByRole('tooltip')).toHaveTextContent('Switch view')
    btn.setAttribute('hidden', '')
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })
})

describe('Onda 1 · NewWorkspaceModal focus-within & smooth layout disclosure', () => {
  it('moves the focus ring to .new-workspace-folder-zone:focus-within and removes inner input focus ring', () => {
    const css = readCss('src/styles/features/workspace-setup.css')
    expect(css).toMatch(/\.new-workspace-folder-zone:focus-within\s*\{[^}]*border-color:\s*var\(--bd-focus\)[^}]*outline:\s*2px solid var\(--focus-ring\)/)
    expect(css).toMatch(/\.new-workspace-folder-input:focus-visible\s*\{[^}]*outline:\s*none[^}]*box-shadow:\s*none/)
    expect(css).toMatch(/\.new-workspace-layout-disclosure\s*\{[^}]*grid-template-rows:\s*0fr/)
    expect(css).toMatch(/\.new-workspace-layout-disclosure\.is-open\s*\{[^}]*grid-template-rows:\s*1fr/)
  })

  it('toggles smooth disclosure state for extra layouts (8-16) cleanly', () => {
    render(
      <NewWorkspaceModal
        agentProfiles={[]}
        shellProfiles={[{ id: 'sh-1', name: 'PowerShell', executable: 'pwsh', args: [], isBuiltin: true }]}
        onLaunch={vi.fn().mockResolvedValue(undefined)}
        onPickFolder={vi.fn().mockResolvedValue(null)}
        onClose={vi.fn()}
      />
    )
    const disclosure = document.querySelector('.new-workspace-layout-disclosure')!
    expect(disclosure).toHaveAttribute('data-open', 'false')
    expect(disclosure).toHaveAttribute('aria-hidden', 'true')

    fireEvent.click(screen.getByTestId('wizard-more-layouts-btn'))
    expect(disclosure).toHaveAttribute('data-open', 'true')
    expect(disclosure).not.toHaveAttribute('aria-hidden')
    expect(screen.getByTestId('wizard-layout-card-8')).toBeInTheDocument()
  })
})

describe('Onda 1 · Spatial motion across ModeSwitch, Overlays & GitControlPanel', () => {
  it('defines crisp @starting-style entrance for CommandBar and SlashOverlay', () => {
    const cmdCss = readCss('src/components/CommandBar/CommandBar.module.css')
    expect(cmdCss).toMatch(/@starting-style\s*\{[\s\S]*?\.surface\s*\{[^}]*scale\(0\.985\)/)
    expect(cmdCss).toMatch(/transition:[^;]*var\(--duration-fast\)\s+var\(--ease-out\)/)

    const compCss = readCss('src/styles/components.css')
    expect(compCss).toMatch(/@starting-style\s*\{\s*\.slash-overlay\s*\{[^}]*scale\(0\.985\)/)
  })

  it('renders ModeSwitch sliding indicator without data-appearance and keeps ARIA intact', () => {
    const { container } = render(<ModeSwitch mode="thread" onSelect={vi.fn()} />)
    const list = container.querySelector('[role="tablist"]')!
    const tabs = list.querySelectorAll('[role="tab"]')
    expect(tabs).toHaveLength(4)
    expect(tabs[1]).toHaveAttribute('data-state', 'active')
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true')
    expect(list.querySelector('[aria-hidden="true"]')).toBeTruthy()
  })

  it('marks a staged/unstaged file row with data-just-moved="true" and clears it after ~350ms', async () => {
    let staged = false
    const getStatus = vi.fn().mockImplementation(async (): Promise<GitControlStatus> => ({
      branch: 'main',
      upstream: 'origin/main',
      ahead: 0,
      behind: 0,
      files: [{ path: 'src/app.ts', staged, unstaged: !staged, untracked: false, conflicted: false, status: staged ? 'M.' : '.M' }],
      checkedAt: Date.now()
    }))
    const stageFile = vi.fn().mockImplementation(async () => { staged = true })
    window.oxe = {
      git: { getStatus },
      github: { stageFile, unstageFile: vi.fn() }
    } as unknown as typeof window.oxe

    render(<GitControlPanel workspaceId="ws-1" rootPath="C:\\repo-flash" />)
    const stageBtn = await screen.findByRole('button', { name: /Stage src\/app\.ts/i })

    fireEvent.click(stageBtn)

    await waitFor(() => {
      const movedRow = document.querySelector('.git-control-file[data-just-moved="true"]')
      expect(movedRow).not.toBeNull()
      expect(movedRow?.textContent).toContain('src/app.ts')
    })

    await waitFor(() => {
      expect(document.querySelector('.git-control-file[data-just-moved="true"]')).toBeNull()
    }, { timeout: 1200 })
  })
})
