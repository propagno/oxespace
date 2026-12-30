import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ThreadPromptNavigator } from '../../src/components/Threads/ThreadPromptNavigator'
import type { ThreadTimelineItem } from '../../src/components/Threads/threadTimelineModel'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('keeps the original prompt while pressed through virtualization and releases on cancel', async () => {
  if (!globalThis.CSS?.escape) vi.stubGlobal('CSS', { escape: (id: string) => id })
  const scroller = document.createElement('div')
  const row = document.createElement('div')
  row.dataset.turnId = 'first'
  row.getBoundingClientRect = () => new DOMRect(0, 0, 200, 300)
  scroller.append(row)
  const scrollRef = { current: scroller }
  const rows = ['first', 'second'].map(turnId => ({
    turnId, event: { type: 'message', role: 'user', text: turnId }
  })) as ThreadTimelineItem[]
  const active = vi.fn()
  const jump = vi.fn()
  render(<ThreadPromptNavigator rows={rows} scrollRef={scrollRef} scrollTo={jump} onActiveTurnChange={active} />)
  const button = await screen.findByTestId('thread-sticky-prompt')
  fireEvent(button, new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
  row.dataset.turnId = 'second'
  fireEvent.scroll(scroller)
  await waitFor(() => expect(active).toHaveBeenLastCalledWith('second'))
  expect(button.textContent).toContain('first')
  fireEvent.pointerUp(button)
  fireEvent.click(button)
  expect(jump).toHaveBeenCalledWith(0)
  expect(button.textContent).toContain('second')
  fireEvent(button, new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
  row.dataset.turnId = 'first'
  fireEvent.scroll(scroller)
  await waitFor(() => expect(active).toHaveBeenLastCalledWith('first'))
  fireEvent.pointerCancel(button)
  expect(button.textContent).toContain('first')
  expect(jump).toHaveBeenCalledTimes(1)
})
