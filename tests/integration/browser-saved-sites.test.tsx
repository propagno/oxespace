import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { changeLanguage, currentLanguage } from '../../src/i18n'
import { SavedSites } from '../../src/components/WebPreview/SavedSites'

const language = currentLanguage()
const origin = 'https://example.test'
afterEach(async () => {
  cleanup()
  await changeLanguage(language)
})

test.each([
  ['en', 'Save', 'Reopen', 'Remove'],
  ['pt-BR', 'Salvar', 'Reabrir', 'Remover']
])('saves, reopens and removes by keyboard in %s without revealing a private path', async (locale,save,reopen,remove) => {
  await changeLanguage(locale === 'pt-BR' ? 'pt-BR' : 'en')
  const user = userEvent.setup()
  const change = vi.fn(async () => {})
  const props = {change, url:origin+'/auth?secret=fake', canOpen:()=>true}
  const view = render(<SavedSites {...props} origins={[]} />)
  expect(view.container.innerHTML).not.toContain('secret')
  await user.tab()
  expect(document.activeElement).toBe(screen.getByRole('button',{name:new RegExp('^'+save)}))
  await user.keyboard('{Enter}')
  expect(change).toHaveBeenCalledWith('save',origin)
  view.rerender(<SavedSites {...props} origins={[origin]} />)
  screen.getByRole('button',{name:reopen+' '+origin}).focus()
  await user.keyboard(' ')
  expect(change).toHaveBeenCalledWith('reopen',origin)
  await user.tab()
  expect(document.activeElement).toBe(screen.getByRole('button',{name:new RegExp('^'+remove)}))
  await user.keyboard('{Enter}')
  expect(change).toHaveBeenCalledWith('forget',origin)
})

test('keeps removal available when External is off and reports a failed operation', async () => {
  await changeLanguage('en')
  const user = userEvent.setup()
  const change = vi.fn().mockRejectedValue(new Error('private'))
  render(<SavedSites origins={[origin]} url={null} canOpen={()=>false} change={change} />)
  await user.click(screen.getByRole('button',{name:'Reopen '+origin}))
  expect(change).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button',{name:/^Remove/}))
  expect((await screen.findByRole('alert')).textContent).not.toContain('private')
})
