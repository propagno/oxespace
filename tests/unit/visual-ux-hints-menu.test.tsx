import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { changeLanguage } from '../../src/i18n'
import { HunkOpenMenu } from '../../src/components/Changes/HunkOpenMenu'
import { Dialog } from '../../src/ui/Overlay'
import { SettingRow, SettingsSection } from '../../src/ui/Settings'
import { TitleTooltips } from '../../src/ui/TitleTooltips'

afterEach(async () => {
  cleanup()
  vi.useRealTimers()
  await changeLanguage('en')
})

describe('visual UX • help, titles and menus', () => {
  it('names localized hints, keeps context on Escape and toggles by explicit activation', async () => {
    await changeLanguage('pt-BR')
    const close = vi.fn()
    render(<Dialog title="Configurações" size="md" onClose={close}>
      <SettingsSection title="Dados" description="Grupo">
        <SettingRow label="Idioma" description="Idioma do aplicativo" />
        <SettingRow label={<strong>Escala</strong>} description="Tamanho do texto" />
      </SettingsSection>
    </Dialog>)
    expect(screen.getByRole('button', { name: 'Detalhes de Dados' })).toHaveAccessibleDescription('Grupo')
    expect(screen.getByRole('button', { name: 'Detalhes Escala' })).toHaveAccessibleDescription('Tamanho do texto')
    const hint = screen.getByRole('button', { name: 'Detalhes de Idioma' })
    act(() => hint.focus())
    await screen.findByTestId('info-hint-card')
    expect(hint).toHaveAccessibleDescription('Idioma do aplicativo')
    fireEvent.keyDown(hint, { key: 'Escape' })
    expect(screen.queryByTestId('info-hint-card')).toBeNull()
    expect(close).not.toHaveBeenCalled()
    expect(hint).toHaveFocus()
    fireEvent.click(hint)
    expect(hint).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(hint)
    expect(hint).toHaveAttribute('aria-expanded', 'false')
    fireEvent.keyDown(hint, { key: 'Escape' })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('preserves prior descriptions and bridges the pointer gap to the tooltip', () => {
    vi.useFakeTimers()
    render(<><TitleTooltips /><span id="old">Old</span><button aria-describedby="old" title="Open settings">Gear</button></>)
    const trigger = screen.getByRole('button')
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 100, 80, 30))
    fireEvent.pointerOver(trigger)
    act(() => { vi.advanceTimersByTime(410) })
    const tip = screen.getByRole('tooltip')
    expect(trigger).toHaveAccessibleName('Gear')
    expect(trigger).toHaveAccessibleDescription('Old Open settings')
    fireEvent.pointerOut(trigger, { relatedTarget: document.body })
    act(() => { vi.advanceTimersByTime(80) })
    fireEvent.pointerOver(tip)
    act(() => { vi.advanceTimersByTime(300) })
    expect(tip).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(trigger).toHaveAttribute('aria-describedby', 'old')
    expect(trigger).toHaveAttribute('title', 'Open settings')
  })

  it('keeps a title-only button named during delay, display and dismissal', () => {
    vi.useFakeTimers()
    render(<><TitleTooltips /><button title="Zoom"><svg aria-hidden="true" /></button></>)
    const trigger = screen.getByRole('button', { name: 'Zoom' })
    fireEvent.pointerOver(trigger)
    expect(trigger).toHaveAccessibleName('Zoom')
    act(() => { vi.advanceTimersByTime(410) })
    expect(trigger).toHaveAccessibleName('Zoom')
    expect(trigger).not.toHaveAttribute('aria-describedby')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(trigger).toHaveAccessibleName('Zoom')
    expect(trigger).not.toHaveAttribute('aria-label')
  })

  it('navigates 50 localized hunk targets, restores focus and chooses the current line', async () => {
    await changeLanguage('pt-BR')
    const user = userEvent.setup()
    const onOpen = vi.fn()
    render(<HunkOpenMenu targets={Array.from({ length: 50 }, (_, i) => ({ line: i + 1 }))} onOpen={onOpen} />)
    const trigger = screen.getByRole('button', { name: 'Abrir na IDE' })
    trigger.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.getByText('Linha 1')).toHaveFocus())
    await user.keyboard('{End}')
    await waitFor(() => expect(screen.getByText('Linha 50')).toHaveFocus())
    await user.keyboard('{Escape}')
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(onOpen).not.toHaveBeenCalled()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.getByText('Linha 1')).toHaveFocus())
    await user.keyboard('{ArrowDown}')
    await waitFor(() => expect(screen.getByText('Linha 2')).toHaveFocus())
    await user.keyboard('{Enter}')
    expect(onOpen).toHaveBeenCalledWith(2)
  })
})
