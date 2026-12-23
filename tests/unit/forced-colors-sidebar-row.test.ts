// OXE-586: in forced colors (Windows high contrast) an OxeCode sidebar row that was not selected lost its provider icon
// (the inline brand tile became Canvas, so the white mark sat on white) and showed a 2 x 12 px black bar: the unread
// dot is an empty inline span with no box, and the dot ring of src/styles/forced-colors.css outlined it anyway.
// The CSS is the product, so it is read as text here; the pixels are the forced-colors frame of
// e2e/visual/anchor-surfaces.spec.ts.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'

const source = readFileSync(join(process.cwd(), 'src/styles/forced-colors.css'), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')

/** The body of the file's `@media (forced-colors: active)` block, braces balanced. */
function forcedBlock(css: string): string {
  const open = /@media\s*\(forced-colors:\s*active\)\s*\{/.exec(css)
  if (!open) return ''
  let depth = 1
  let index = open.index + open[0].length
  const start = index
  while (depth > 0 && index < css.length) {
    if (css[index] === '{') depth++
    else if (css[index] === '}') depth--
    index++
  }
  return css.slice(start, index - 1)
}

const rules = [...forcedBlock(source).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim(), body }))
const naming = (className: string): typeof rules => rules.filter(rule => new RegExp(`\\.${className}(?![\\w-])`).test(rule.selector))

describe('OXE-586 · OxeCode sidebar rows in forced colors', () => {
  test('the provider icon keeps its brand tile in forced colors', () => {
    const icon = naming('agent-provider-icon')
    expect(icon.length).toBeGreaterThan(0)
    expect(icon.map(rule => rule.body).join(' ')).toMatch(/forced-color-adjust\s*:\s*none/)
    // Nothing repaints the tile or its mark with a system color: the brand colors are what keeps the contrast.
    for (const rule of icon) expect(rule.body, rule.selector).not.toMatch(/(?:^|[;\s])(?:background(?:-color)?|color|fill)\s*:/)
  })

  test('the zero-size unread dot gets no CanvasText outline', () => {
    for (const rule of naming('pane-unread-dot')) expect(rule.body, rule.selector).not.toMatch(/outline(?:-[a-z]+)?\s*:/)
  })

  test('the other status dots keep their ring', () => {
    const ring = rules.find(rule => rule.selector.includes('.statusbar-dot'))
    expect(ring?.body).toMatch(/outline\s*:\s*1px solid CanvasText/)
    expect(ring?.selector).toContain('.pane-status-dot')
  })
})
