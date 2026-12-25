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
  const section = screen.getByText('resources.providers').closest('details')!
  expect(section.open).toBe(false)
  fireEvent.click(section.querySelector('summary')!)
  expect(section.open).toBe(true)
  expect(section.textContent).toContain('2 PID · 12.5%')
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

it('shows PSS coverage and retention reason without inventing a partial total', async () => {
  const totals = { processes: 2, memoryBytes: 3 * 2 ** 20, cpuPercent: 0, readBps: 0, writeBps: 0, pssProcesses: 1, pssSampledAt: 5000 }
  const resourceUsage = vi.fn(async (): Promise<ResourceSnapshot> => ({
    at: 10000, partial: false, warming: false, ioAvailable: true, systemMemory: 10000, availableMemory: 4000,
    ...totals, groups: [{ ...totals, kind: 'agent', threadId: 'thread', idleReason: 'grant', rootPid: 1, pids: [1, 2] }]
  }))
  vi.stubGlobal('oxe', { diagnostics: { resourceUsage } })
  render(<ResourcePanel />)
  await waitFor(() => expect(screen.getByText('resources.idleSession · resources.idleReason.grant')).toBeTruthy())
  expect(screen.getByText('1/2 · 5 s')).toBeTruthy()
  expect(screen.getByText('resources.pss').querySelector('b')?.textContent).toBe('—')
  expect(screen.queryByText('resources.swapPss')).toBeNull()
})

it('separates daemon terminals without a tab and exposes their PID and start time read-only', async () => {
  const totals = { processes: 2, memoryBytes: 2 ** 20, cpuPercent: 1, readBps: 0, writeBps: 0 }
  const resourceUsage = vi.fn(async (): Promise<ResourceSnapshot> => ({
    at: Date.now(), partial: false, warming: false, ioAvailable: false, systemMemory: 10000, availableMemory: 5000,
    ...totals, processes: 4, memoryBytes: 2 ** 21,
    groups: [
      { kind: 'terminal', rootPid: 41, provider: 'claude', pids: [41, 42], detachedTerminal: { startedAt: 100000 }, ...totals },
      { kind: 'terminal', rootPid: 51, pids: [51, 52], ...totals }
    ]
  }))
  vi.stubGlobal('oxe', { diagnostics: { resourceUsage } })
  render(<ResourcePanel />)
  const list = await screen.findByTestId('detached-terminals')
  expect(list.querySelector('summary')?.textContent).toContain('resources.detachedTerminals (1)')
  fireEvent.click(list.querySelector('summary')!)
  fireEvent.click(screen.getByText('claude · PID 41'))
  expect(list.textContent).toContain('resources.terminalStart')
  expect(list.textContent).toContain('PID 41, 42')
  expect(list.textContent).not.toContain('PID 51')
  expect(list.querySelector('button')).toBeNull()
  expect(screen.getAllByText('PID 41, 42')).toHaveLength(1)
})

it('sorts live groups by private RAM, CPU and process count, filtering exact PIDs without polling again', async () => {
  const mib = 2 ** 20
  const counters = { readBps: 0, writeBps: 0, processes: 1, cpuPercent: 1 }
  const resourceUsage = vi.fn(async (): Promise<ResourceSnapshot> => ({
    ...counters, at: Date.now(), partial: false, warming: false, ioAvailable: false,
    systemMemory: 4096 * mib, availableMemory: 2048 * mib, memoryBytes: 60 * mib,
    privateResidentBytes: 20 * mib, processes: 4, cpuPercent: 11, groups: [
      { ...counters, kind: 'agent', provider: 'Codex', rootPid: 100, pids: [100], cpuPercent: 9,
        privateResidentBytes: 4 * mib, memoryBytes: 40 * mib },
      { ...counters, kind: 'agent', provider: 'Claude', rootPid: 23, pids: [23, 24], processes: 2,
        privateResidentBytes: 6 * mib, memoryBytes: 8 * mib },
      { ...counters, kind: 'app', rootPid: 101, pids: [101], privateResidentBytes: 10 * mib, memoryBytes: 12 * mib }
    ]
  }))
  vi.stubGlobal('oxe', { app: { platform: 'win32' }, diagnostics: { resourceUsage } })
  const view = render(<ResourcePanel />)
  const labels = () => [...view.container.querySelectorAll('summary')].filter(el => el.querySelector('svg'))
    .map(el => el.querySelector('strong')?.textContent)
  await waitFor(() => expect(labels()).toEqual(['resources.kinds.app', 'Claude', 'Codex']))
  const sort = screen.getByLabelText('resources.sort')
  fireEvent.change(sort, { target: { value: 'cpu' } })
  expect(labels()[0]).toBe('Codex')
  fireEvent.change(sort, { target: { value: 'processes' } })
  expect(labels()[0]).toBe('Claude')
  const input = screen.getByRole('searchbox')
  fireEvent.change(input, { target: { value: '24' } })
  expect(labels()).toEqual(['Claude'])
  fireEvent.change(input, { target: { value: '10' } })
  expect(screen.getByText('resources.noMatches')).toBeTruthy()
  fireEvent.change(input, { target: { value: 'coDEX' } })
  expect(labels()).toEqual(['Codex'])
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(labels()).toHaveLength(3)
  expect(resourceUsage).toHaveBeenCalledTimes(1)
  expect(screen.getByText('20 MiB')).toBeTruthy()
})
