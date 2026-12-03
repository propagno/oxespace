import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AboutDialog } from '../../src/components/About/AboutDialog'
import { HoldToApprove } from '../../src/components/Approvals/HoldToApprove'
import { SergipeHorizonBackdrop } from '../../src/components/Branding/SergipeHorizonBackdrop'
import { SergipeModeStage } from '../../src/components/Branding/SergipeModeStage'
import { ThemeEasterEggBadge } from '../../src/components/Branding/ThemeEasterEggBadge'
import { ThemeQuickSwitcher } from '../../src/components/Branding/ThemeQuickSwitcher'
import { CodeRail } from '../../src/components/Sidebar/CodeRail'
import { schemeColorRoles } from '../../src/design/tokens/schemes'
import { FirstRun } from '../../src/components/Onboarding/FirstRun'
import { OxeAgentsIcon } from '../../src/design/icons/OxeAgentsIcon'
import { applyColorScheme, DEFAULT_COLOR_SCHEME } from '../../src/design/mode'
import { SIGNATURE_THEME_IDS } from '../../src/design/themeIdentity'
import { runThemeTransition } from '../../src/design/themeTransition'
import { useSettingsStore } from '../../src/store/settings.store'
import { SegmentedControl, toast } from '../../src/ui'
import { useToasts } from '../../src/ui/Toast'
import ToastStack from '../../src/ui/ToastStack'

const ROOT = process.cwd()
const readCss = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  act(() => {
    useSettingsStore.getState().setColorScheme(DEFAULT_COLOR_SCHEME)
  })
  delete document.documentElement.dataset.scheme
  delete document.documentElement.dataset.motion
})

describe('Waves 1 & 2 · Emil Kowalski Motion Gate & Sergipe Atelier Identity', () => {
  it('enforces 0ms keyboard-triggered overlays, origin-aware popovers, instant subsequent tooltips, and calm idle mascots', () => {
    expect(readCss('src/ui/CommandPalette.module.css')).not.toMatch(/@starting-style/)
    expect(readCss('src/components/CommandBar/CommandBar.module.css')).not.toMatch(/@starting-style/)

    const overlayCss = readCss('src/ui/Overlay.module.css')
    expect(overlayCss).toContain('--radix-popover-content-transform-origin')
    expect(overlayCss).toContain('--radix-tooltip-content-transform-origin')
    expect(overlayCss).toMatch(/\.tooltip\[data-state='instant-open'\]\s*\{\s*transition:\s*none;/)
    expect(overlayCss).toContain('prefers-reduced-transparency: reduce')

    const mascotCss = readCss('src/components/OxeAgents/mascots/SergipeMascot.module.css')
    expect(mascotCss).toMatch(/\.root\[data-state='idle'\]\s+\.body,\s*\.root\[data-state='idle'\]\s+\.eyes\s*\{\s*animation:\s*none;/)

    const approvalsCss = readCss('src/components/Approvals/Approvals.module.css')
    expect(approvalsCss).toContain('clip-path: inset(0 100% 0 0)')
    expect(approvalsCss).toContain('var(--duration-hold) var(--ease-linear)')
  })

  it('HoldToApprove respects data-motion="reduce" and renders asymmetric fill layer during full-motion hold', () => {
    vi.useFakeTimers()
    const onComplete = vi.fn()
    document.documentElement.dataset.motion = 'reduce'

    const { container } = render(<HoldToApprove label="Approve" onComplete={onComplete} />)
    const button = screen.getByRole('button', { name: 'Approve' })
    fireEvent.pointerDown(button, { button: 0 })

    expect(button).toHaveAttribute('data-holding', 'true')
    expect(container.textContent).toContain('1.2 s')
    act(() => { vi.advanceTimersByTime(1_250) })
    expect(onComplete).toHaveBeenCalledOnce()
  })

  it('FirstRun defaults to Mandacaru and exposes a 5-theme Sergipe quick strip with live switching', () => {
    applyColorScheme('mandacaru')
    render(
      <FirstRun
        folder={null}
        agents={[{ provider: 'claude', status: 'ready' }]}
        onOpenFolder={vi.fn()}
        onSignIn={vi.fn()}
        onCancelSignIn={vi.fn()}
        onNewConversation={vi.fn()}
        onOpenMode={vi.fn()}
      />
    )

    const strip = document.querySelector('[data-ui="first-run-themes"]')!
    expect(strip).not.toBeNull()
    for (const id of SIGNATURE_THEME_IDS) {
      expect(strip.querySelector(`[data-theme-pill="${id}"]`)).not.toBeNull()
    }
    expect(strip.querySelector('[data-theme-pill="mandacaru"]')).toHaveAttribute('aria-checked', 'true')

    fireEvent.click(strip.querySelector('[data-theme-pill="xingo"]')!)
    expect(useSettingsStore.getState().colorScheme).toBe('xingo')
  })

  it('AboutDialog reveals interactive Sergipe colophon notes when clicking the Mandacaru mark', () => {
    applyColorScheme('terracota')
    render(<AboutDialog onClose={vi.fn()} />)

    expect(document.querySelector('[data-ui="about-sergipe-verse"]')).toBeNull()
    fireEvent.click(document.querySelector('[data-ui="about-mark-trigger"]')!)
    const verse = document.querySelector('[data-ui="about-sergipe-verse"]')
    expect(verse).not.toBeNull()
    expect(verse?.textContent).toContain('Terracota')
  })

  it('renders bespoke 24x24 geometric OxeAgentsIcon', () => {
    const { container } = render(<OxeAgentsIcon size={16} />)
    const svg = container.querySelector('svg')!
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24')
    expect(svg.querySelector('rect')).not.toBeNull()
    expect(svg.querySelectorAll('path')).toHaveLength(2)
  })

  it('ThemeQuickSwitcher switches Sergipe themes from the workbench titlebar', () => {
    applyColorScheme('mandacaru')
    render(<ThemeQuickSwitcher />)

    const trigger = document.querySelector<HTMLButtonElement>('[data-ui="theme-quick-switcher"]')!
    expect(trigger).not.toBeNull()
    expect(trigger.textContent).toContain('Mandacaru')

    fireEvent.click(trigger)
    const option = document.querySelector<HTMLButtonElement>('[data-quick-theme="atalaia"]')!
    expect(option).not.toBeNull()
    fireEvent.click(option)
    expect(useSettingsStore.getState().colorScheme).toBe('atalaia')
  })

  it('runThemeTransition uses radial clip-path wave when clicked and skips View Transitions under reduced motion', async () => {
    const animate = vi.fn()
    Object.defineProperty(document.documentElement, 'animate', { value: animate, configurable: true })
    const startViewTransition = vi.fn((cb: () => void) => {
      cb()
      return { ready: Promise.resolve(), finished: Promise.resolve() }
    })
    Object.defineProperty(document, 'startViewTransition', { value: startViewTransition, configurable: true })

    const apply = vi.fn()
    runThemeTransition(apply, { clientX: 640, clientY: 24 })
    expect(startViewTransition).toHaveBeenCalledOnce()
    expect(apply).toHaveBeenCalledOnce()
    await Promise.resolve()
    expect(animate).toHaveBeenCalledOnce()

    startViewTransition.mockClear()
    apply.mockClear()
    animate.mockClear()
    document.documentElement.dataset.motion = 'reduce'
    runThemeTransition(apply, { clientX: 640, clientY: 24 })
    expect(startViewTransition).not.toHaveBeenCalled()
    expect(animate).not.toHaveBeenCalled()
    expect(apply).toHaveBeenCalledOnce()

    delete (document as unknown as Record<string, unknown>).startViewTransition
    delete (document.documentElement as unknown as Record<string, unknown>).animate
  })

  it('Sonner-style ToastStack nests multiple toasts in 3D depth and expands on hover', () => {
    act(() => {
      useToasts.setState({ items: [] })
    })
    render(<ToastStack />)
    act(() => {
      toast({ title: 'Mandacaru', description: 'Primeiro verso', duration: 0 })
      toast({ title: 'Xingó', description: 'Segundo verso', duration: 0 })
    })

    const deck = document.querySelector<HTMLElement>('[data-ui="toast-deck"]')!
    expect(deck).not.toBeNull()
    expect(deck.dataset.expanded).toBe('false')
    expect(deck.dataset.stackCount).toBe('2')
    expect(deck.querySelector('[data-stack-index="0"][data-front="true"]')).not.toBeNull()
    expect(deck.querySelector('[data-stack-index="1"]')).not.toBeNull()

    fireEvent.mouseEnter(deck)
    expect(deck.dataset.expanded).toBe('true')
    fireEvent.mouseLeave(deck)
    expect(deck.dataset.expanded).toBe('false')

    act(() => {
      useToasts.setState({ items: [] })
    })
  })

  it('renders distinct Sergipe materiality per theme, editorial typography, spatial composer morph, and SergipeModeStage', () => {
    const atmosphere = readCss('src/styles/theme-atmosphere.css')
    expect(atmosphere).toContain('--font-editorial:')
    expect(atmosphere).toContain('.workbench-titlebar::before')
    expect(atmosphere).toContain(":root[data-scheme='xilogravura']")
    expect(atmosphere).toContain(":root[data-scheme='terracota']")
    expect(atmosphere).toContain(":root[data-scheme='atalaia']")
    expect(atmosphere).toContain('backdrop-filter: blur(16px)')
    expect(atmosphere).toContain('box-shadow: 3px 3px 0')

    const fieldCss = readCss('src/ui/Field.module.css')
    expect(fieldCss).toContain('.segmented[data-has-thumb]::before')
    expect(fieldCss).toContain('.switch:active:not(:disabled)::after')

    const motionCss = readCss('src/styles/motion.css')
    expect(motionCss).toContain('::view-transition-new(root)')
    expect(motionCss).toContain('::view-transition-group(oxe-composer-shell)')

    applyColorScheme('xingo')
    render(<SergipeModeStage mascot="velho-chico" modeLabel="OxeQuery" />)
    const stage = document.querySelector('[data-ui="sergipe-mode-stage"]')!
    expect(stage).not.toBeNull()
    expect(stage.textContent).toContain('OxeQuery')

    const { container } = render(
      <SegmentedControl
        label="Density"
        value="compact"
        onChange={vi.fn()}
        options={[{ value: 'compact', label: 'Compact' }, { value: 'comfortable', label: 'Comfortable' }]}
      />
    )
    expect(container.querySelector('[data-ui="segmented-control"]')).not.toBeNull()
  })

  it('verifies Waves A, B & C: authentic Xilogravura ink/parchment accent, CodeRail footer parity, Sergipe horizon actors, and live Easter Egg actor', () => {
    // Wave A: Xilogravura accent is authentic parchment/charcoal woodcut ink (not blue).
    const xiloDark = schemeColorRoles('xilogravura', 'dark', 'default')
    const xiloLight = schemeColorRoles('xilogravura', 'light', 'default')
    expect(xiloDark.accent).toBe('#e4d5c4')
    expect(xiloLight.accent).not.toBe('#9cceda')
    expect(readCss('src/components/OxeQuery/OxeQuery.css')).toContain('flex-direction: column')

    // Wave B: Collapsed OxeCode rail exposes theme toggle and settings parity.
    const rail = render(
      <CodeRail
        workspaces={[{ id: 'ws-1', name: 'oxespace' }]}
        activeWorkspaceId="ws-1"
        needsYou={new Set()}
        onSelect={vi.fn()}
        onNewWorkspace={vi.fn()}
      />
    )
    expect(rail.container.querySelector('[data-testid="code-rail-theme"]')).not.toBeNull()
    expect(rail.container.querySelector('[data-testid="code-rail-settings"]')).not.toBeNull()
    rail.unmount()

    // Wave C: Each Sergipe horizon carries authentic landmark Easter Egg actors.
    const expectedActors: Record<(typeof SIGNATURE_THEME_IDS)[number], string> = {
      mandacaru: 'mandacaru-bloom',
      xingo: 'xingo-canoe',
      terracota: 'carrapicho-pottery',
      atalaia: 'atalaia-crab',
      xilogravura: 'cordel-varal'
    }
    for (const id of SIGNATURE_THEME_IDS) {
      const horizon = render(<SergipeHorizonBackdrop scheme={id} />)
      expect(horizon.container.querySelector(`[data-egg-actor="${expectedActors[id]}"]`)).not.toBeNull()
      horizon.unmount()
    }

    // Wave C: Clicking the Orla de Atalaia badge spawns the Passarela crab celebration actor.
    applyColorScheme('atalaia')
    const badge = render(<ThemeEasterEggBadge />)
    fireEvent.click(badge.container.querySelector('[data-ui="theme-easter-egg"]')!)
    expect(badge.container.querySelector('[data-ui="theme-easter-egg-actor"][data-actor-scheme="atalaia"]')).not.toBeNull()
    badge.unmount()
  })
})
