import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FloatingHoverCard } from '../../src/components/Media/FloatingHoverCard'

afterEach(cleanup)

it('dismisses the attachment preview immediately on activation', async () => {
  const activate = vi.fn()
  render(<FloatingHoverCard openDelay={0} content="Preview">
    <button onClick={activate}>Image</button>
  </FloatingHoverCard>)
  const image = screen.getByRole('button')
  fireEvent.focus(image)
  await screen.findByText('Preview')
  fireEvent.click(image)
  expect(activate).toHaveBeenCalledOnce()
  expect(screen.queryByText('Preview')).toBeNull()
})

it('leaves Escape with the modal above the hint, but still dismisses a hint in the current layer', async () => {
  const dismiss = vi.fn()
  render(<>
    <FloatingHoverCard openDelay={0} content="Preview"><button>Image</button></FloatingHoverCard>
    <div role="dialog" aria-label="Viewer" onKeyDown={dismiss}><button>Close</button></div>
  </>)
  const image = screen.getByRole('button', { name: 'Image' })
  fireEvent.focus(image)
  await screen.findByText('Preview')
  fireEvent.keyDown(screen.getByRole('button', { name: 'Close' }), { key: 'Escape' })
  expect(dismiss).toHaveBeenCalledOnce()
  expect(screen.queryByText('Preview')).toBeNull()
  fireEvent.focus(image)
  await screen.findByText('Preview')
  expect(fireEvent.keyDown(image, { key: 'Escape' })).toBe(false)
  expect(screen.queryByText('Preview')).toBeNull()
})
