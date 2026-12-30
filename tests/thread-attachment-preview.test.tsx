// @vitest-environment jsdom
import { changeLanguage } from '../src/i18n'
import { afterEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AttachmentPreview, attachmentMediaUrl } from '../src/components/Threads/AttachmentPreview'

afterEach(cleanup)

it('tries the original once and isolates preview failures between attachments', () => {
  const tile = (id: string) => <AttachmentPreview src={attachmentMediaUrl('t', id, 160)}
    original={attachmentMediaUrl('t', id)} name="photo.png" />
  const view = render(tile('first'))
  const image = () => screen.getByRole('img', { name: 'photo.png' })
  expect(image().getAttribute('src')).toBe('oxe-media://attachment/?threadId=t&id=first&w=160')
  fireEvent.error(image())
  expect(image().getAttribute('src')).toBe('oxe-media://attachment/?threadId=t&id=first')
  fireEvent.error(image())
  expect(image().tagName.toLowerCase()).toBe('svg')
  view.rerender(tile('next'))
  expect(image().getAttribute('src')).toBe('oxe-media://attachment/?threadId=t&id=next&w=160')
})

it('does not retry the same in-memory image', async () => {
  await changeLanguage('en')
  render(<AttachmentPreview src="blob:test" original="blob:test" name="photo.png" hover />)
  fireEvent.error(screen.getByRole('img'))
  expect(document.querySelector('img')).toBeNull()
  expect(screen.getByRole('status').textContent).toContain('Preview unavailable for photo.png.')
})
