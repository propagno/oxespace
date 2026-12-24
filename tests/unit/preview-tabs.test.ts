import { expect, it } from 'vitest'
import { NO_TAB, reconcileTabs, updatePreviewTab } from '../../src/components/WebPreview/previewTabs'

const first = { ...NO_TAB, id: 'one' }
const second = { ...NO_TAB, id: 'two' }
const tabs = [first, second]

it('ignores duplicate and late browser events and preserves other tab identities', () => {
  expect(updatePreviewTab(tabs, 'one', tab => ({ ...tab, loading: false }))).toBe(tabs)
  expect(updatePreviewTab(tabs, 'closed', () => { throw Error('closed tab') })).toBe(tabs)
  const edited = updatePreviewTab(tabs, 'one', tab => ({ ...tab, draftUrl: 'example' }))
  expect(edited[0].draftUrl).toBe('example')
  expect(edited[1]).toBe(second)
  expect(tabs[0]).toBe(first)
})

it('reuses unchanged snapshots and keeps drafts across navigation until a renderer crash', () => {
  const current = [{ ...first, draftUrl: 'editing' }, second]
  const incoming = tabs.map(tab => ({ ...tab, title: 'page' }))
  expect(reconcileTabs(current, incoming)).toBe(current)
  const page = { ...incoming[0], url: 'https://example.test/', canGoBack: true }
  const moved = reconcileTabs(current, [incoming[1], page])
  expect(moved[0]).toBe(second)
  expect(moved[1]).toMatchObject({ draftUrl: 'editing', canGoBack: true })
  expect(reconcileTabs(moved, [{ ...page, error: 'renderer_gone' }])).toEqual([
    { ...first, url: page.url, draftUrl: page.url, canGoBack: true, error: 'renderer_gone' }
  ])
})
