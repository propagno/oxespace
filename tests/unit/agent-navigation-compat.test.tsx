import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'

const key = 'oxe.agent-mode'
const original = localStorage.getItem(key)

afterEach(() => {
  cleanup()
  if (original == null) localStorage.removeItem(key)
  else localStorage.setItem(key, original)
  vi.resetModules()
})

for (const enabled of [true, false]) {
  test('Agent navigation, shortcuts and restart with Agent ' + (enabled ? 'enabled by default' : 'disabled'), async () => {
    if (enabled) localStorage.removeItem(key)
    else localStorage.setItem(key, 'off')
    vi.resetModules()
    const { APP_VIEWS, KEYBINDINGS } = await import('../../src/keyboard/keybindings')
    const { initialAppView } = await import('../../src/app/startView')
    const { ModeSwitch } = await import('../../src/components/Navigation/ModeSwitch')
    const expected = enabled ? ['code', 'thread', 'data', 'agent'] : ['code', 'thread', 'data']
    expect(APP_VIEWS).toEqual(expected)
    expect(initialAppView(null)).toBe('thread')
    for (const mode of expected) expect(initialAppView(mode)).toBe(mode)
    expect(initialAppView('agent')).toBe(enabled ? 'agent' : 'thread')
    for (const previous of ['pods', 'agora', 'agents', 'post']) expect(initialAppView(previous)).toBe('thread')
    expect(KEYBINDINGS.find(binding => binding.id === 'view.agent')?.chords).toEqual(enabled ? ['Mod+4'] : [])
    expect(KEYBINDINGS.some(binding => /agora|oxepod|view\.pods/i.test(binding.id))).toBe(false)
    const { container } = render(<ModeSwitch mode="code" onSelect={() => undefined} />)
    expect(Array.from(container.querySelectorAll('[data-app-mode]'), el => el.getAttribute('data-app-mode'))).toEqual(expected)
  })
}
