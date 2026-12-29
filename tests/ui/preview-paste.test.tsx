// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, renderHook } from '@testing-library/react'
import { usePreviewPaste } from '../../src/components/WebPreview/usePreviewPaste'
import { pasteIntoAgentTerminal } from '../../src/lib/sendToAgent'

vi.mock('../../src/lib/sendToAgent', () => ({ pasteIntoAgentTerminal: vi.fn() }))

afterEach(() => { cleanup(); vi.resetAllMocks() })

const initial = { workspace: 'one', tab: 'a', url: 'https://example.invalid', selection: [{ id: 1 }] }
const useDelivery = (source: typeof initial) => usePreviewPaste(source.workspace, source.tab, source.url, source.selection)

test.each([false, true])('clears browser evidence only on a successful paste (%s)', async ok => {
  vi.mocked(pasteIntoAgentTerminal).mockResolvedValue({ ok, message: 'result' })
  const notify = vi.fn(), clear = vi.fn()
  const hook = renderHook(useDelivery, { initialProps: initial })
  await hook.result.current('prompt', notify, clear)
  expect(notify).toHaveBeenCalledWith('result')
  expect(clear).toHaveBeenCalledTimes(ok ? 1 : 0)
})

test.each([{ workspace: 'two' }, { tab: 'b' }, { url: 'https://other.invalid' }, { selection: [{ id: 2 }] }, null])(
  'changing the page or selection invalidates the picker and retains later edits (%j)', async change => {
    const notify = vi.fn(), clear = vi.fn()
    const hook = renderHook(useDelivery, { initialProps: initial })
    let finish!: () => void
    vi.mocked(pasteIntoAgentTerminal).mockImplementation((_id, _text, current) => new Promise(resolve => {
      expect(current?.()).toBe(true)
      finish = () => {
        expect(current?.()).toBe(false)
        resolve({ ok: true, message: 'late completion' })
      }
    }))
    const pending = hook.result.current('prompt', notify, clear)
    if (change) hook.rerender({ ...initial, ...change })
    else hook.unmount()
    finish()
    await pending
    expect(clear).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
  })
