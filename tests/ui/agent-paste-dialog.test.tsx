// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentPasteDialog } from '../../src/components/Review/AgentPasteDialog'
import { changeLanguage } from '../../src/i18n'

afterEach(async () => { cleanup(); await changeLanguage('en') })

function setup() {
  const props = {
    targets: [{ paneId: 'p1', label: 'Shell' }, { paneId: 'p2', label: 'Shell' }],
    prompt: '<b>literal</b>\n' + 'a'.repeat(3000) + 'end',
    onChoose: vi.fn(), onCancel: vi.fn()
  }
  const user = userEvent.setup()
  const view = render(<AgentPasteDialog {...props} />)
  return { user, props, ...view }
}

it('requires an explicit destination, distinguishes identical names and confirms only once', async () => {
  const { user, props } = setup()
  const select = screen.getByRole('combobox', { name: 'Destination terminal' })
  const paste = screen.getByRole('button', { name: 'Paste' })
  expect(select).toHaveValue('')
  expect(paste).toBeDisabled()
  expect(screen.getByRole('option', { name: /1 · Shell/ })).toHaveValue('p1')
  expect(screen.getByRole('option', { name: /2 · Shell/ })).toHaveValue('p2')
  await user.selectOptions(select, 'p2')
  expect(screen.getByText('p2')).toBeVisible()
  expect(props.onChoose).not.toHaveBeenCalled()
  await user.dblClick(paste)
  expect(props.onChoose).toHaveBeenCalledTimes(1)
  expect(props.onChoose).toHaveBeenCalledWith('p2')
  expect(props.onCancel).not.toHaveBeenCalled()
})

it('shows a bounded plain text preview and cancels with Escape', async () => {
  const { user, props, rerender } = setup()
  rerender(<AgentPasteDialog {...props} targets={[props.targets[0]]} />)
  expect(screen.getByRole('combobox')).toHaveValue('')
  const preview = screen.getByRole('button', { name: 'Show preview' })
  expect(preview).toHaveAttribute('aria-expanded', 'false')
  await user.click(preview)
  const pre = document.querySelector('pre')!
  expect(pre.textContent).toEqual(props.prompt.slice(0, 2000))
  expect(pre.querySelector('b')).toBeNull()
  expect(screen.getByText(/Preview shortened/)).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Hide preview' }))
  expect(document.querySelector('pre')).toBeNull()
  await user.keyboard('{Escape}')
  expect(props.onCancel).toHaveBeenCalledTimes(1)
  expect(props.onChoose).not.toHaveBeenCalled()
})

it('invalidates a renamed or removed target, and cancels without pasting in Portuguese', async () => {
  await changeLanguage('pt-BR')
  const { user, props, rerender } = setup()
  const select = screen.getByRole('combobox', { name: 'Terminal de destino' })
  await user.selectOptions(select, 'p1')
  rerender(<AgentPasteDialog {...props} targets={[{ paneId: 'p1', label: 'Outro' }]} />)
  expect(screen.getByText(/Destino indisponível ou alterado/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Colar' })).toBeDisabled()
  rerender(<AgentPasteDialog {...props} targets={[]} />)
  expect(select).toBeDisabled()
  await user.click(screen.getByRole('button', { name: 'Cancelar' }))
  expect(props.onCancel).toHaveBeenCalledTimes(1)
  expect(props.onChoose).not.toHaveBeenCalled()
})

it('shows a single destination path once and invalidates the choice on checkout change', async () => {
  const { user, props, rerender } = setup()
  const view = (path: string) => <AgentPasteDialog {...props} source="querySource"
    targets={[{ paneId: 'long-panel-id', label: 'Project · QA', path }]} />
  rerender(view('/demo/project'))
  await user.selectOptions(screen.getByRole('combobox'), 'long-panel-id')
  expect(screen.getByRole('status')).toHaveTextContent('/demo/project')
  expect(screen.getByRole('status')).not.toHaveTextContent('long-panel-id')
  expect(screen.getAllByText('Project · QA')).toHaveLength(1)
  rerender(view('/demo/other'))
  expect(screen.getByRole('button', { name: 'Paste' })).toBeDisabled()
  expect(props.onChoose).not.toHaveBeenCalled()
})

it('abbreviates distinct pane IDs only when the prefix is unique', async () => {
  const { user, props, rerender } = setup()
  const targets = ['12345678-a', '12345678-b', '87654321-c'].map(paneId => ({ paneId, path: '/project', label: 'QA' }))
  rerender(<AgentPasteDialog {...props} targets={targets} />)
  const options = screen.getAllByRole('option').slice(1)
  expect(options.map(option => option.textContent)).toEqual(['1 · QA · 12345678-a', '2 · QA · 12345678-b', '3 · QA · 87654321'])
  await user.selectOptions(screen.getByRole('combobox'), '87654321-c')
  expect(screen.getByRole('status')).toHaveAttribute('title', '87654321-c')
  await user.click(screen.getByRole('button', { name: 'Paste' }))
  expect(props.onChoose).toHaveBeenCalledWith('87654321-c')
})
