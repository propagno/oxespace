import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it } from 'vitest'
import { MediaLightbox } from '../../src/components/Media/MediaLightbox'
import { TooltipProvider } from '../../src/ui'

afterEach(cleanup)

function Fixture() {
  const [open, setOpen] = useState(false)
  return <TooltipProvider>
    <button onClick={() => setOpen(true)}>Open media</button>
    {open && <MediaLightbox kind="image" name="sample.png" mediaUrl="/sample.png" onClose={() => setOpen(false)} />}
  </TooltipProvider>
}

it('keeps focus inside the gallery, respects app shortcuts and returns to the opener', async () => {
  const user = userEvent.setup()
  render(<Fixture />)
  const opener = screen.getByRole('button', { name: 'Open media' })
  await user.click(opener)
  const dialog = await screen.findByRole('dialog', { name: 'sample.png' })
  const controls = within(dialog).getAllByRole('button')
  await waitFor(() => expect(controls[0]).toHaveFocus())
  await user.tab({ shift: true })
  expect(controls.at(-1)).toHaveFocus()
  await user.tab()
  expect(controls[0]).toHaveFocus()
  await user.keyboard('{Control>}={/Control}')
  expect(dialog).toHaveTextContent('100%')
  await user.keyboard('=')
  expect(dialog).toHaveTextContent('125%')
  await user.keyboard('{Escape}')
  await waitFor(() => expect(opener).toHaveFocus())
  expect(screen.queryByRole('dialog')).toBeNull()
})

it.each(['image', 'video', 'audio'] as const)('recovers an unavailable %s without losing the opener', async kind => {
  const user = userEvent.setup()
  function Gallery() {
    const [open, setOpen] = useState(false)
    return <TooltipProvider>
      <button onClick={() => setOpen(true)}>Report</button>
      {open && <MediaLightbox kind={kind} name="Evidence" mediaUrl="/unavailable" onClose={() => setOpen(false)} />}
    </TooltipProvider>
  }
  render(<Gallery />)
  const opener = screen.getByRole('button', { name: 'Report' })
  await user.click(opener)
  const dialog = await screen.findByRole('dialog', { name: 'Evidence' })
  const selector = kind === 'image' ? 'img' : kind
  const media = dialog.querySelector(selector)!
  fireEvent.error(media)
  expect(within(dialog).getByRole('status')).toHaveTextContent(/preview unavailable/i)
  expect(dialog.querySelector(selector)).toBeNull()
  expect(dialog).not.toHaveTextContent('100%')
  expect(dialog).not.toHaveTextContent('+1 frame')
  await user.click(within(dialog).getByRole('button', { name: 'Try again' }))
  expect(dialog.querySelector(selector)).toHaveAttribute('src', '/unavailable')
  expect(dialog).toContainElement(document.activeElement as HTMLElement)
  await user.keyboard('{Escape}')
  await waitFor(() => expect(opener).toHaveFocus())
})

it('opens a long path using the keyboard and keeps it separate from dimensions', async () => {
  const user = userEvent.setup()
  const path = '/demo/evidence/screenshots/desktop/settings/palette.png'
  render(<TooltipProvider>
    <MediaLightbox kind="image" name="palette.png" mediaUrl="/palette.png" fullPath={path} width={820} height={640} onClose={() => {}} />
  </TooltipProvider>)
  const summary = screen.getByText(path).closest('summary')!
  expect(screen.getByText('820×640')).toBeVisible()
  summary.focus()
  expect(summary).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(summary.closest('details')).toHaveAttribute('open')
  expect(summary).toHaveFocus()
  await user.click(summary)
  expect(summary.closest('details')).not.toHaveAttribute('open')
})
