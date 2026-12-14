import { useState } from 'react'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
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
