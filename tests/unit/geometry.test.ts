import { describe, expect, it } from 'vitest'
import { DESKTOP_RADII, MOBILE_RADII, CONTROL } from '../../src/design/tokens/scales'
import { tokensCss } from '../../src/design/tokens/css'

describe('Geometry by role', () => {
  it('keeps field corners within the smallest control in every density', () => {
    for (const theme of Object.values(DESKTOP_RADII)) {
      for (const density of ['compact', 'comfortable'] as const) {
        const shape = theme[density]
        expect(shape.control * 2).toBeLessThanOrEqual(CONTROL[density].sm)
        expect(shape.sm).toBeLessThanOrEqual(shape.md)
        expect(shape.md).toBeLessThanOrEqual(shape.control)
        expect(shape.control).toBeLessThanOrEqual(shape.menu)
        expect(shape.panel).toBeLessThanOrEqual(shape.dialog)
        expect(shape.xl).toBeLessThanOrEqual(shape.dialog)
      }
    }
  })

  it('keeps the Mandacaru writing surface distinct from the sheet and phone', () => {
    expect(DESKTOP_RADII.mandacaru.compact).toMatchObject({ lg: 12, xl: 16, panel: 12, dialog: 18 })
    expect(DESKTOP_RADII.mandacaru.comfortable).toMatchObject({ lg: 14, xl: 20, panel: 16, dialog: 22 })
    expect(MOBILE_RADII).toMatchObject({ control: 12, group: 16, composer: 20, sheet: 24 })
  })

  it('emits the scoped regional shapes for the catalog and application', () => {
    const css = tokensCss()
    for (const [name, shapes] of Object.entries(DESKTOP_RADII)) {
      const selector = name === 'default' ? '[data-scheme]' : `[data-scheme='${name}']`
      for (const density of ['compact', 'comfortable'] as const) {
        const target = density === 'compact' ? selector : `:root[data-density='comfortable']${selector}, :root[data-density='comfortable'] ${selector}`
        const rules = css.split(target + ' {')[1].split('}')[0]
        for (const [key, value] of Object.entries(shapes[density])) {
          expect(rules).toContain(`--radius-${key}: ${value}px;`)
        }
      }
    }
  })
})
