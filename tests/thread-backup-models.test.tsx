// B1–B3 · the backup models editor in the model popover and the chip while a conversation runs on a backup.
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BackupModelsEditor, FailoverChip } from '../src/components/Threads/BackupModels'
import type { ConversationThread } from '../shared/types/thread'

const thread = (extra: Partial<ConversationThread> = {}) => ({ id: 't1', workspaceId: 'w', projectId: 'p', rootPath: '/p', provider: 'claude', nativeSessionId: null, title: 'T', pinned: false, status: 'idle', createdAt: 1, updatedAt: 1, model: 'opus', ...extra }) as ConversationThread
const stub = (api: object) => { Object.defineProperty(window, 'oxe', { value: { thread: api }, configurable: true, writable: true }) }
afterEach(() => { cleanup() })

describe('backup models editor', () => {
  it('adds a backup from another provider and saves the ordered list', async () => {
    const setBackupModels = vi.fn().mockResolvedValue({ thread: thread() })
    stub({ setBackupModels, providerModels: vi.fn(async (provider: string) => ({ models: provider === 'codex' ? [{ id: 'gpt-5', label: 'GPT-5', efforts: [] }] : [{ id: 'opus', label: 'Opus', efforts: [] }] })) })
    const onConfigured = vi.fn()
    render(<BackupModelsEditor thread={thread()} onConfigured={onConfigured} onError={vi.fn()} />)
    await userEvent.selectOptions(screen.getByLabelText('Backup provider'), 'codex')
    await waitFor(() => expect(screen.getByLabelText('Backup model')).toHaveValue('gpt-5'))
    await userEvent.click(screen.getByRole('button', { name: 'Add backup' }))
    expect(setBackupModels).toHaveBeenCalledWith('t1', [{ provider: 'codex', model: 'gpt-5' }])
    await waitFor(() => expect(onConfigured).toHaveBeenCalled())
  })

  it('cannot add the conversation own model, and removes and reorders backups', async () => {
    const setBackupModels = vi.fn().mockResolvedValue({ thread: thread() })
    stub({ setBackupModels, providerModels: vi.fn(async () => ({ models: [{ id: 'opus', label: 'Opus', efforts: [] }] })) })
    const backups = [{ provider: 'codex' as const, model: 'gpt-5' }, { provider: 'claude' as const, model: 'sonnet' }]
    render(<BackupModelsEditor thread={thread({ backupModels: backups })} onConfigured={vi.fn()} onError={vi.fn()} />)
    await waitFor(() => expect(screen.getByLabelText('Backup model')).toHaveValue('opus'))
    expect(screen.getByRole('button', { name: 'Add backup' })).toBeDisabled()
    await userEvent.click(screen.getAllByRole('button', { name: 'Move up' })[1])
    expect(setBackupModels).toHaveBeenLastCalledWith('t1', [backups[1], backups[0]])
    await userEvent.click(screen.getByRole('button', { name: 'Remove Codex · gpt-5' }))
    expect(setBackupModels).toHaveBeenLastCalledWith('t1', [backups[1]])
  })

  it('hides itself in an app without the channel', () => {
    stub({})
    const { container } = render(<BackupModelsEditor thread={thread()} onConfigured={vi.fn()} onError={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('failover chip', () => {
  it('names the backup and when the conversation goes back', () => {
    render(<FailoverChip thread={thread({ failover: { active: { provider: 'codex', model: 'gpt-5' }, original: { provider: 'claude', model: 'opus' }, reason: 'usage', returnAt: new Date(2030, 0, 1, 15, 30).getTime() } })} />)
    expect(screen.getByTestId('thread-failover-chip')).toHaveTextContent(/On backup Codex · gpt-5 · back at (15:30|0?3:30\s*PM)/i)
  })

  it('shows nothing on the original model', () => {
    const { container } = render(<FailoverChip thread={thread()} />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('failure card', () => {
  it('suggests backups after a limit only for a conversation without any', async () => {
    const { ThreadFailureCard } = await import('../src/components/Threads/ThreadFailureCard')
    const event = { type: 'completed' as const, status: 'failed' as const, failure: { id: 'f', occurredAt: 1, code: 'rate-limit' as const, message: 'Slow down' } }
    const { rerender } = render(<ThreadFailureCard event={event} latest current backupCount={0} />)
    expect(screen.getByText(/Add backup models in the model menu/)).toBeInTheDocument()
    rerender(<ThreadFailureCard event={event} latest current backupCount={2} />)
    expect(screen.queryByText(/Add backup models/)).toBeNull()
    rerender(<ThreadFailureCard event={{ ...event, failure: { ...event.failure, code: 'context' as const } }} latest current backupCount={0} />)
    expect(screen.queryByText(/Add backup models/)).toBeNull()
  })
})
