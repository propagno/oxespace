// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ResourceSnapshot } from '../../shared/types/resources'
import { useComposerLayout } from '../../src/components/Threads/useComposerLayout'
import { ResourcePanel } from '../../src/components/Background/ResourcePanel'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../src/store/thread.store', () => ({ useThreadStore: () => [{ id: 'thread', title: 'Review', workspaceId: 'ws' }] }))
vi.mock('../../src/store/workspace.store', () => ({ useWorkspaceStore: () => [{ id: 'ws', name: 'Workspace' }] }))
vi.mock('../../src/store/background.store', () => ({ useBackgroundStore: () => ({}) }))
vi.mock('../../src/ui', () => ({ Button: () => null, ConfirmDialog: () => null }))

function Composer() {
  const ref = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState('')
  const expanded = useComposerLayout(ref, text)
  return <div className={expanded ? 'is-multiline' : ''}>
    <textarea style={{ lineHeight: '20px', padding: 0, minHeight: '32px' }} ref={ref} value={text} onChange={e => setText(e.target.value)} />
  </div>
}

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('uses compact width for soft wraps and stays expanded until the draft fits again', () => {
  render(<Composer />)
  const el = screen.getByRole('textbox') as HTMLTextAreaElement
  const row = el.parentElement!
  Object.defineProperty(row, 'clientWidth', { value: 400 })
  Object.defineProperty(el, 'scrollHeight', {
    get: () => !row.className && el.value.includes('wide') ? 40 : 32
  })
  const change = (value: string) => fireEvent.change(el, { target: { value } })
  change('i'.repeat(100))
  expect(row.className).toBe('')
  for (const text of ['wide', 'wide1', 'wide12', 'wide123', 'wide12', 'wide']) {
    change(text)
    expect(row.className).toBe('is-multiline')
  }
  change('small')
  expect(row.className).toBe('')
  change('a\nb')
  expect(row.className).toBe('is-multiline')
  change('')
  expect(row.className).toBe('')
})

it('renders scoped resources with the project, conversation and partial warning', async () => {
  const totals = { processes: 2, memoryBytes: 2048, cpuPercent: 12.5, readBps: 0, writeBps: 0 }
  const resourceUsage = vi.fn(async (): Promise<ResourceSnapshot> => ({
    at: Date.now(), partial: true, warming: false, ioAvailable: false, systemMemory: 10000, availableMemory: 1000,
    ...totals,
    groups: [{ kind: 'agent', provider: 'Codex', threadId: 'thread', rootPid: 12, pids: [12, 13], ...totals }]
  }))
  vi.stubGlobal('oxe', { diagnostics: { resourceUsage } })
  render(<ResourcePanel />)
  await waitFor(() => expect(screen.getByText('Codex · Workspace · Review')).toBeTruthy())
  expect(screen.getByText('resources.partial')).toBeTruthy()
  expect(screen.getByText('12.5%')).toBeTruthy()
  expect(screen.queryByText('resources.privateRam')).toBeNull()
  expect(resourceUsage).toHaveBeenCalledTimes(1)
})

it('shows private resident and committed memory independently of the resident sum', async () => {
  const totals = {
    processes: 1, memoryBytes: 4 * 2 ** 20, cpuPercent: 1, readBps: 0, writeBps: 0,
    privateResidentBytes: 2 ** 20, privateCommitBytes: 6 * 2 ** 20
  }
  const resourceUsage = vi.fn(async (): Promise<ResourceSnapshot> => ({
    at: Date.now(), partial: false, warming: false, ioAvailable: false, systemMemory: 10000, availableMemory: 1000,
    ...totals, groups: [{ kind: 'agent', rootPid: 1, pids: [2], ...totals }]
  }))
  vi.stubGlobal('oxe', { diagnostics: { resourceUsage } })
  render(<ResourcePanel />)
  await waitFor(() => expect(screen.getByText('1 MiB')).toBeTruthy())
  expect(screen.getByText('resources.missingRoot')).toBeTruthy()
  expect(screen.getByText('6 MiB')).toBeTruthy()
  expect(screen.getByText('4 MiB')).toBeTruthy()
  expect(screen.getByText('resources.privateRam · 1 MiB')).toBeTruthy()
})
