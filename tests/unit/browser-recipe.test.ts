import { expect, it } from 'vitest'
import { browserRecipe, type RecordedAction } from '../../src/components/WebPreview/browserRecipe'

const click: RecordedAction = { id: 'one', kind: 'click', label: 'Detalhes', at: 0, succeeded: true }

it('omits denied, failed, unrecognized and sensitive steps', () => {
  expect(browserRecipe([
    { ...click, succeeded: false },
    { ...click, label: 'Details\\nconsole.log(1)' },
    { ...click, kind: 'uploadFile', value: 'secret' },
    { ...click, kind: 'fill', value: 'secret' },
    { ...click, kind: 'navigate', label: 'https://private.invalid/' }
  ])).toBeNull()
})

it('exports only fixed actions in order with an empty browser state', () => {
  const script = browserRecipe([
    { ...click, value: 'secret', id: 'private-id' },
    { ...click, kind: 'hover', label: 'Help' }
  ])!
  expect(script).toContain('cookies: [], origins: []')
  expect(script).toContain('name: "Detalhes", exact: true }).click()')
  expect(script).toContain('name: "Help", exact: true }).hover()')
  expect(script.indexOf('Detalhes')).toBeLessThan(script.indexOf('Help'))
  expect(script).not.toMatch(/secret|private-id/)
})

it('caps output at the last twenty actions', () => {
  expect(browserRecipe(Array(50).fill(click))?.match(/getByRole/g)).toHaveLength(20)
})
