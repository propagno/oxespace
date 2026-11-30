import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Lane Q (PO 29/11, "o input de chat está muito quadrado"): the composer is a rounded, softly lifted shell like Claude,
// ChatGPT/Codex and VS Code chat: --radius-xl, a hairline at rest with --elevation-2, a focus ring from the accent, a
// comfortable message box that grows, and round Send and Stop at the end of a lighter toolbar. jsdom has no cascade,
// so these cases read the stylesheets and the brand targets (rigor: source assertion, as the F5 "[css]" cases do).

const read = (path: string): string => readFileSync(join(process.cwd(), path), 'utf8')
const rule = (css: string, selector: string): string => {
  const at = css.indexOf(`${selector} {`)
  return at < 0 ? '' : css.slice(at, css.indexOf('}', at))
}
const chrome = read('src/components/Threads/ThreadComposerChrome.css')
const opening = read('src/components/Threads/NewConversationScreen.module.css')
const tokens = read('src/styles/tokens.generated.css')

describe('Lane Q · the composer shell', () => {
  it('[css] the composer is a rounded soft shell with a focus ring, in the conversation and on the opening screen', () => {
    for (const shell of [rule(chrome, ".thread-composer[data-ui='composer']"), rule(opening, '.composer')]) {
      expect(shell).toMatch(/border-radius:\s*var\(--radius-xl\)/)
      expect(shell).toMatch(/border:\s*1px solid var\(--bd-subtle\)/)
      expect(shell).toMatch(/box-shadow:\s*var\(--elevation-2\)/)
    }
    for (const focus of [rule(chrome, ".thread-composer[data-ui='composer']:focus-within"), rule(opening, '.composer:focus-within')]) {
      expect(focus).toMatch(/border-color:\s*var\(--accent-border\)/)
      expect(focus).toMatch(/box-shadow:\s*var\(--elevation-2\),\s*0 0 0 3px color-mix\(in srgb, var\(--accent\)/)
    }
    // The radius is an existing token (12 px), not a new one.
    expect(tokens).toMatch(/--radius-xl:\s*12px/)
  })

  it('[css] the message box is comfortable and grows; Send and Stop are the same circle', () => {
    const box = rule(chrome, ".thread-composer[data-ui='composer'] textarea")
    expect(box).toMatch(/min-height:\s*calc\(var\(--control-lg\) \+ var\(--space-4\)\)/)
    expect(box).toMatch(/max-height:\s*min\(40vh/)
    const send = rule(chrome, '.thread-composer footer .thread-send')
    const stop = rule(chrome, '.thread-composer footer .thread-stop')
    for (const circle of [send, stop]) {
      expect(circle).toMatch(/width:\s*var\(--control-md\)/)
      expect(circle).toMatch(/height:\s*var\(--control-md\)/)
      expect(circle).toMatch(/border-radius:\s*50%/)
    }
    expect(stop).toMatch(/background:\s*var\(--intent-danger-bg\)/)
  })

  it('Stop is an icon button named by its word, and the brand targets measure the new radius', () => {
    const form = read('src/components/Threads/ThreadComposerForm.tsx')
    expect(form).toMatch(/<IconButton size="sm" variant="danger" className="thread-stop oxe-press" label=\{t\('composer\.stop'\)\}/)
    for (const [file, id] of [['src/design/targets/brd-04.json', 'BRD-04.composer.radius'], ['src/design/targets/brd-05.json', 'BRD-05.new-composer.radius']] as const) {
      const measure = (JSON.parse(read(file)) as { measures: Array<{ id: string; state: string; expect: { token?: string } }> }).measures.find(item => item.id === id)!
      expect(measure).toMatchObject({ state: 'enforced', expect: { token: '--radius-xl' } })
    }
  })
})
