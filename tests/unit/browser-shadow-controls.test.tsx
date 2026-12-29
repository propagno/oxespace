import { runInNewContext } from 'node:vm'
import { afterEach, expect, test, vi } from 'vitest'
import { operationScript } from '../../electron/main/services/browser-preview/preview-dom'

const originalHit = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
afterEach(() => {
  if (originalHit) Object.defineProperty(document, 'elementFromPoint', originalHit)
  else Reflect.deleteProperty(document, 'elementFromPoint')
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function shadowControl() {
  const host = document.createElement('section')
  const overlay = document.createElement('div')
  document.body.append(host, overlay)
  const root = host.attachShadow({ mode: 'open' })
  const control = document.createElement('button')
  control.setAttribute('aria-label', 'Buscar')
  root.append(control)
  const clicks = vi.fn()
  control.addEventListener('click', clicks)
  const outerHit = vi.fn<() => Element>(() => host)
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: outerHit })
  Object.defineProperty(root, 'elementFromPoint', { value: () => control })
  control.getBoundingClientRect = () => new DOMRect(10, 20, 40, 40)
  control.checkVisibility = () => true
  const context = { document, MouseEvent, __oxeBound: { nonce: 'current', items: [new WeakRef(control)] } }
  const act = (expected?: Record<string, unknown>) => runInNewContext(
    operationScript({ action: 'doubleClick', ref: 'e1' }, 'current', !expected, expected), context
  ) as Promise<Record<string, unknown>>
  return { host, overlay, control, outerHit, clicks, act }
}

test('double click works through an unobstructed open shadow root', async () => {
  const { act, clicks } = shadowControl()
  expect(await act(await act())).toMatchObject({ delivered: true })
  expect(clicks).toHaveBeenCalledTimes(2)
})

test.each(['inert', 'aria-disabled', 'overlay', 'replaced'])('no effects after the target becomes %s', async reason => {
  const { host, overlay, control, outerHit, clicks, act } = shadowControl()
  const expected = await act()
  if (reason === 'replaced') control.replaceWith(control.cloneNode())
  else if (reason === 'overlay') outerHit.mockReturnValue(overlay)
  else host.setAttribute(reason, 'true')
  expect(await act(expected)).toMatchObject({ reason: reason === 'replaced' ? 'stale_target' : 'not_actionable' })
  expect(clicks).not.toHaveBeenCalled()
})

test('an overlay raised by the first click prevents the second and leaves the outcome unconfirmed', async () => {
  const { overlay, outerHit, clicks, act } = shadowControl()
  clicks.mockImplementationOnce(() => outerHit.mockReturnValue(overlay))
  expect(await act(await act())).toMatchObject({ reason: 'unknown_outcome' })
  expect(clicks).toHaveBeenCalledOnce()
})

test.each(['aria-label', 'data-action'])('the first click changes %s on the same button', async attribute => {
  const { control, clicks, act } = shadowControl()
  clicks.mockImplementationOnce(() => control.setAttribute(attribute, 'Excluir'))
  expect(await act(await act())).toMatchObject({ reason: 'unknown_outcome' })
  expect(clicks).toHaveBeenCalledOnce()
})

test('the second click detaches the target before the dblclick event', async () => {
  const { control, clicks, act } = shadowControl()
  const doubleClick = vi.fn()
  control.addEventListener('dblclick', doubleClick)
  clicks.mockImplementationOnce(() => undefined).mockImplementationOnce(() => control.remove())
  expect(await act(await act())).toMatchObject({ reason: 'unknown_outcome' })
  expect(clicks).toHaveBeenCalledTimes(2)
  expect(doubleClick).not.toHaveBeenCalled()
})
