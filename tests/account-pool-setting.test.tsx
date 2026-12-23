// B4 · the account pool strategy in Settings › Agent accounts.
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccountPoolSetting } from '../src/components/Threads/AccountPoolSetting'

const stub = (api: object) => { Object.defineProperty(window, 'oxe', { value: { thread: api }, configurable: true, writable: true }) }
afterEach(() => { cleanup() })

describe('account pool setting', () => {
  it('shows the stored strategy and saves a new one', async () => {
    const setAccountPool = vi.fn(async (value: string) => value)
    stub({ accountPool: vi.fn(async () => 'off'), setAccountPool })
    render(<AccountPoolSetting />)
    const select = await screen.findByLabelText('Several accounts of a provider')
    expect(select).toHaveValue('off')
    await userEvent.selectOptions(select, 'spread')
    expect(setAccountPool).toHaveBeenCalledWith('spread')
    await waitFor(() => expect(screen.getByText(/least used account/)).toBeInTheDocument())
  })

  it('goes back and says so when saving fails', async () => {
    stub({ accountPool: vi.fn(async () => 'fillFirst'), setAccountPool: vi.fn(async () => { throw new Error('nope') }) })
    render(<AccountPoolSetting />)
    const select = await screen.findByLabelText('Several accounts of a provider')
    await userEvent.selectOptions(select, 'off')
    await waitFor(() => expect(select).toHaveValue('fillFirst'))
    expect(screen.getByRole('alert')).toBeInTheDocument()
  })

  it('hides itself in an app without the setting', () => {
    stub({})
    const { container } = render(<AccountPoolSetting />)
    expect(container).toBeEmptyDOMElement()
  })
})
