import { expect, it, vi } from 'vitest'
import { suspendCollapsedRows } from '../../src/components/Terminal/webglContextGuard'

function fixture() {
  const draw = vi.fn()
  const dom = { _widthCache: {}, renderRows: draw }
  const service = { _renderer: { value: dom }, _needsFullRefresh: false }
  return { draw, dom, service, terminal: { _core: { _renderService: service } } }
}

it('defers a late DOM redraw and requests a full repaint on resume', () => {
  const { draw, dom, service, terminal } = fixture()
  const restore = suspendCollapsedRows(terminal)
  dom.renderRows(0, 20)
  expect(draw).not.toHaveBeenCalled()
  expect(service._needsFullRefresh).toBe(true)
  restore?.()
  dom.renderRows(0, 20)
  expect(draw).toHaveBeenCalledWith(0, 20)
})

it('leaves unsupported, read-only and replaced renderers alone', () => {
  expect(suspendCollapsedRows({})).toBeUndefined()
  const { dom, terminal } = fixture()
  const restore = suspendCollapsedRows(terminal)
  const replacement = vi.fn()
  dom.renderRows = replacement
  restore?.()
  expect(dom.renderRows).toBe(replacement)
  Object.freeze(dom)
  expect(suspendCollapsedRows(terminal)).toBeUndefined()
})
