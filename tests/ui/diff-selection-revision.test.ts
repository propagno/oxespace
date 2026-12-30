// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { fireEvent, screen } from '@testing-library/dom'
import { changeLanguage } from '../../src/i18n'
import { attachLineComments } from '../../src/components/Changes/diffLineComments'

afterEach(() => { document.body.replaceChildren() })

function review() {
  const add = vi.fn()
  const changed = new Map<string, () => void>()
  const actions = new Map<string, () => void>()
  const disposable = { dispose: vi.fn() }
  const side = (name: string) => ({
    getSelection: () => ({ startLineNumber: 1, endLineNumber: 3, endColumn: 1 }),
    getModel: () => ({ getLineContent: (n: number) => name + n }),
    addAction: ({ run }: { run: () => void }) => { actions.set(name, run); return disposable },
    onDidChangeModelContent: (fn: () => void) => { changed.set(name, fn); return disposable },
    changeViewZones: (fn: (zones: unknown) => void) => fn({ addZone: () => name, removeZone: vi.fn() }),
    addOverlayWidget: (widget: { getDomNode(): HTMLElement }) => document.body.append(widget.getDomNode()),
    removeOverlayWidget: (widget: { getDomNode(): HTMLElement }) => widget.getDomNode().remove(),
    updateOptions: vi.fn(),
    createDecorationsCollection: () => ({ set: vi.fn() }),
    onMouseMove: () => disposable, onMouseLeave: () => disposable, onMouseDown: () => disposable
  })
  const diff = { getOriginalEditor: () => side('old'), getModifiedEditor: () => side('new') }
  const view = attachLineComments(diff as never, {} as never, { comments: () => [], add, remove: vi.fn() })
  actions.get('new')!()
  const input = screen.getByRole('textbox')
  fireEvent.input(input, { target: { value: 'Check both lines' } })
  return { add, view, input, changed }
}

it.each(['old', 'new'])('invalidates a multiline selection if the %s model changes elsewhere', async side => {
  await changeLanguage('pt-BR')
  const { input, view, changed, add } = review()
  input.focus()
  changed.get(side)!()
  expect(screen.getByRole('alert').textContent).toContain('O diff mudou')
  const current = screen.getByRole('textbox') as HTMLTextAreaElement
  expect(current.value).toBe('Check both lines')
  expect(document.activeElement).toBe(current)
  for (const box of [input, current]) fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true })
  expect(add).not.toHaveBeenCalled()
  view.dispose()
})

it('saves an unchanged range once, excluding the last line when it starts at column one', () => {
  const { add, input, view } = review()
  fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true })
  expect(add).toHaveBeenCalledExactlyOnceWith('new', 1, 'new1\nnew2', 'Check both lines', 2)
  view.dispose()
})
