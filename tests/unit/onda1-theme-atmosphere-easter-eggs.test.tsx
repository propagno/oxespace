import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConversationThread } from '../../shared/types/thread'
import { ThemeEasterEggBadge } from '../../src/components/Branding/ThemeEasterEggBadge'
import { ThemeSignatureGlyph } from '../../src/components/Branding/ThemeSignatureGlyph'
import { AppearanceSettings } from '../../src/components/Settings/AppearanceSettings'
import { ThreadEmptyState } from '../../src/components/Threads/ThreadEmptyState'
import { MARK_PATH } from '../../src/design/brand'
import { applyColorScheme } from '../../src/design/mode'
import {
  formatThemeEasterEgg,
  getThemeIdentity,
  isSignatureTheme,
  SIGNATURE_THEME_IDENTITIES,
  SIGNATURE_THEME_IDS
} from '../../src/design/themeIdentity'
import { changeLanguage } from '../../src/i18n'
import { useSettingsStore } from '../../src/store/settings.store'
import { useToasts } from '../../src/ui/Toast'

const SAMPLE_THREAD: ConversationThread = {
  id: 'thread-theme-test',
  workspaceId: 'ws-1',
  projectId: 'proj-1',
  rootPath: '/repos/oxespace',
  provider: 'claude',
  nativeSessionId: null,
  title: 'Theme test',
  pinned: false,
  status: 'idle',
  createdAt: 1,
  updatedAt: 1
}

beforeEach(() => {
  useToasts.setState({ items: [] })
  act(() => {
    useSettingsStore.getState().setColorScheme('default')
  })
  delete document.documentElement.dataset.scheme
  delete document.documentElement.dataset.themeEasterEgg
})

afterEach(async () => {
  cleanup()
  vi.useRealTimers()
  useToasts.setState({ items: [] })
  act(() => {
    useSettingsStore.getState().setColorScheme('default')
  })
  delete document.documentElement.dataset.scheme
  delete document.documentElement.dataset.themeEasterEgg
  await changeLanguage('en')
})

describe('Onda 1 · Signature theme identity, glyphs, atmosphere & Sergipe/Nordeste Easter Eggs', () => {
  it('defines complete metadata, >= 4 Easter Eggs per signature theme, and 6-line Cordel sextilhas for Xilogravura', () => {
    expect(SIGNATURE_THEME_IDS).toEqual(['mandacaru', 'xingo', 'terracota', 'atalaia', 'xilogravura'])

    for (const id of SIGNATURE_THEME_IDS) {
      expect(isSignatureTheme(id)).toBe(true)
      const identity = getThemeIdentity(id)
      expect(identity).not.toBeNull()
      expect(identity!.id).toBe(id)
      expect(identity!.symbolId).toBe(id)
      expect(identity!.title.trim().length).toBeGreaterThan(0)
      expect(identity!.subtitle.trim().length).toBeGreaterThan(0)
      expect(identity!.badgeLabel.trim().length).toBeGreaterThan(0)
      expect(identity!.easterEggs.length).toBeGreaterThanOrEqual(4)
      for (const egg of identity!.easterEggs) {
        expect(egg.pt.trim().length).toBeGreaterThan(10)
        expect(egg.en.trim().length).toBeGreaterThan(10)
      }
    }

    // Xilogravura carries authentic 6-line Brazilian cordel sextilhas.
    for (const egg of SIGNATURE_THEME_IDENTITIES.xilogravura.easterEggs) {
      expect(egg.pt.split('\n')).toHaveLength(6)
      expect(egg.en.split('\n')).toHaveLength(6)
    }

    // Classic themes are never treated as signature themes.
    for (const classic of ['default', 'minimal', 'obsidian', 'flexoki', 'nord', 'catppuccin', 'dracula', 'gruvbox', 'solarized']) {
      expect(isSignatureTheme(classic)).toBe(false)
      expect(getThemeIdentity(classic)).toBeNull()
    }
  })

  it('renders distinct geometric inline SVG glyphs for all 5 signature themes and a bloom state on Mandacaru', () => {
    const serialized = new Set<string>()
    for (const id of SIGNATURE_THEME_IDS) {
      const { container, unmount } = render(<ThemeSignatureGlyph scheme={id} size={20} />)
      const svg = container.querySelector(`svg[data-theme-glyph="${id}"]`)
      expect(svg).not.toBeNull()
      expect(svg).toHaveAttribute('aria-hidden', 'true')
      serialized.add(svg!.innerHTML)
      unmount()
    }
    expect(serialized.size).toBe(SIGNATURE_THEME_IDS.length)

    const { container } = render(<ThemeSignatureGlyph scheme="mandacaru" size={20} blooming />)
    expect(container.querySelector('[data-glyph-bloom="true"]')).not.toBeNull()
  })

  it('renders ThemeEasterEggBadge only for signature themes, cycles Easter Egg toasts, and toggles data-theme-easter-egg', async () => {
    await changeLanguage('pt-BR')
    vi.useFakeTimers()

    // Classic schemes render nothing.
    applyColorScheme('default')
    const classicView = render(<ThemeEasterEggBadge />)
    expect(classicView.container.firstChild).toBeNull()
    classicView.unmount()

    applyColorScheme('nord')
    const nordView = render(<ThemeEasterEggBadge />)
    expect(nordView.container.firstChild).toBeNull()
    nordView.unmount()

    // Signature theme renders pill, cycles toasts, and toggles celebrating + dataset hook.
    applyColorScheme('mandacaru')
    render(<ThemeEasterEggBadge />)
    const button = screen.getByRole('button', { name: /Mandacaru/i })
    expect(button).toHaveAttribute('data-ui', 'theme-easter-egg')
    expect(button).toHaveTextContent('Sertão')
    expect(button.querySelector('svg[data-theme-glyph="mandacaru"]')).not.toBeNull()

    const expectedFirst = formatThemeEasterEgg(SIGNATURE_THEME_IDENTITIES.mandacaru.easterEggs[0], 'pt-BR')
    const expectedSecond = formatThemeEasterEgg(SIGNATURE_THEME_IDENTITIES.mandacaru.easterEggs[1], 'pt-BR')

    fireEvent.click(button)
    expect(document.documentElement.dataset.themeEasterEgg).toBe('active')
    expect(button).toHaveAttribute('data-celebrating', 'true')
    expect(useToasts.getState().items).toHaveLength(1)
    expect(useToasts.getState().items[0].title).toBe('Mandacaru')
    expect(useToasts.getState().items[0].description).toBe(expectedFirst)

    // Second click cycles to the next Easter Egg and replaces the active toast without stacking.
    fireEvent.click(button)
    expect(useToasts.getState().items).toHaveLength(1)
    expect(useToasts.getState().items[0].description).toBe(expectedSecond)

    // After 1800ms celebration window clears cleanly.
    act(() => {
      vi.advanceTimersByTime(1_850)
    })
    expect(document.documentElement.dataset.themeEasterEgg).toBeUndefined()
    expect(button).not.toHaveAttribute('data-celebrating', 'true')
  })

  it('renders a whisper-quiet decorative watermark in ThreadEmptyState for signature themes without breaking MARK_PATH or the 4 starter buttons', () => {
    // Classic theme: no watermark.
    applyColorScheme('default')
    const classic = render(<ThreadEmptyState thread={SAMPLE_THREAD} onStarter={() => {}} />)
    expect(classic.container.querySelector('.thread-theme-watermark')).toBeNull()
    classic.unmount()

    // Signature theme: watermark present, MARK_PATH intact, exact 4 starter buttons intact.
    applyColorScheme('atalaia')
    render(<ThreadEmptyState thread={SAMPLE_THREAD} onStarter={() => {}} />)
    const empty = screen.getByTestId('thread-empty')
    const watermark = empty.querySelector('svg.thread-theme-watermark[data-theme-glyph="atalaia"]')
    expect(watermark).not.toBeNull()
    expect(watermark).toHaveAttribute('aria-hidden', 'true')
    const paths = [...empty.querySelectorAll('svg path')].map(path => path.getAttribute('d'))
    expect(paths).toContain(MARK_PATH)
    expect(within(empty).getAllByRole('button')).toHaveLength(4)
  })

  it('shows each signature theme glyph and localized poetic subtitle on its AppearanceSettings card', async () => {
    await changeLanguage('en')
    const { unmount } = render(<AppearanceSettings global />)
    const enGroup = screen.getByRole('radiogroup', { name: 'Color scheme' })

    for (const id of SIGNATURE_THEME_IDS) {
      const identity = SIGNATURE_THEME_IDENTITIES[id]
      const radio = within(enGroup).getByRole('radio', { name: identity.title })
      expect(radio.querySelector(`svg[data-theme-glyph="${id}"]`)).not.toBeNull()
      expect(radio).toHaveTextContent(identity.subtitleEn)
    }

    // Classic card has no signature glyph.
    const minimalRadio = within(enGroup).getByRole('radio', { name: 'Minimal' })
    expect(minimalRadio.querySelector('svg[data-theme-glyph]')).toBeNull()
    unmount()

    await changeLanguage('pt-BR')
    render(<AppearanceSettings global />)
    const ptGroup = screen.getByRole('radiogroup', { name: /Esquema de cores/i })
    for (const id of SIGNATURE_THEME_IDS) {
      const identity = SIGNATURE_THEME_IDENTITIES[id]
      const radio = within(ptGroup).getByRole('radio', { name: identity.title })
      expect(radio).toHaveTextContent(identity.subtitle)
    }
  })

  it('declares token-only atmosphere rules for all 5 signature themes and reduced motion in theme-atmosphere.css', () => {
    const css = readFileSync(join(process.cwd(), 'src/styles/theme-atmosphere.css'), 'utf8')
    for (const id of SIGNATURE_THEME_IDS) {
      expect(css).toContain(`:root[data-scheme='${id}']`)
    }
    expect(css).toContain(`:root[data-theme-easter-egg='active']`)
    expect(css).toContain(`:root[data-motion='reduce']`)
  })
})
