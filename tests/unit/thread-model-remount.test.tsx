import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ThreadConfigurationBar } from '../../src/components/Threads/ThreadConfigurationBar'
import type { ConversationThread } from '../../shared/types/thread'
import { TooltipProvider } from '../../src/ui'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('reuses the model label only for the current thread, account and revision, and rechecks on open', async () => {
  const models = vi.fn(async () => ({ models: [{ id: 'native', label: 'Native', efforts: ['low'] }] }))
  vi.stubGlobal('oxe', { thread: { models } })
  const show = (accountId: string, configurationRevision: number, picker = false) => {
    const thread = { id: 'model-cache-test', provider: 'claude', accountId, configurationRevision, model: 'native',
      access: 'read-only', rootPath: '/test' } as ConversationThread
    return render(<TooltipProvider><ThreadConfigurationBar thread={thread} openControl={picker ? 'model' : null}
      onControlClosed={vi.fn()} onConfigured={vi.fn()} onError={vi.fn()} /></TooltipProvider>)
  }
  const first = show('a', 1)
  await waitFor(() => expect(first.container.textContent).toContain('Native'))
  first.unmount()
  const next = show('a', 1)
  expect(next.container.textContent).toContain('Native')
  expect(models).toHaveBeenCalledTimes(1)
  next.unmount()
  const changed = show('b', 1)
  await waitFor(() => expect(changed.container.textContent).toContain('Native'))
  expect(models).toHaveBeenCalledTimes(2)
  changed.unmount()
  const updated = show('b', 2)
  await waitFor(() => expect(updated.container.textContent).toContain('Native'))
  expect(models).toHaveBeenCalledTimes(3)
  updated.unmount()
  show('b', 2, true)
  await waitFor(() => expect(models).toHaveBeenCalledTimes(4))
})

it('distinguishes an empty model search and restores the provider list without configuring a model', async () => {
  const models = Array.from({ length: 6 }, (_, i) => ({ id: 'model-' + i, label: 'Model ' + i, efforts: ['low'] }))
  const configure = vi.fn()
  vi.stubGlobal('oxe', { thread: { models: vi.fn(async () => ({ models })), configure } })
  const thread = { id: 'model-search-test', provider: 'claude', model: 'model-0',
    access: 'read-only', rootPath: '/test' } as ConversationThread
  render(<TooltipProvider><ThreadConfigurationBar thread={thread} openControl="model"
    onControlClosed={vi.fn()} onConfigured={vi.fn()} onError={vi.fn()} /></TooltipProvider>)
  const search = await screen.findByRole('searchbox')
  fireEvent.change(search, { target: { value: 'absent' } })
  expect(await screen.findByText(/No matching models|Nenhum modelo encontrado/)).toBeVisible()
  fireEvent.change(search, { target: { value: '  MODEL-5 ' } })
  expect(screen.getByText('Model 5')).toBeVisible()
  expect(screen.queryByText('Model 4')).toBeNull()
  fireEvent.change(search, { target: { value: '' } })
  expect(screen.getByText('Model 4')).toBeVisible()
  expect(configure).not.toHaveBeenCalled()
})
