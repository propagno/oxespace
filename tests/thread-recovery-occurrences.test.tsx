import { recoveryReference } from '../shared/threadRecoveryIdentity'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { pendingInterruptedTools, runCrashRecoveryCommand, type ToolEvent } from '../electron/main/services/conversation/thread-crash-recovery'
import type { ThreadSnapshot } from '../shared/types/thread'
import { ThreadActivityGroup } from '../src/components/Threads/ThreadActivityGroup'
import { useThreadStore } from '../src/store/thread.store'

afterEach(cleanup)

function interrupted(extra: Partial<ToolEvent> = {}): ToolEvent {
  return { type: 'tool', id: 'x', name: 'Bash', state: 'unknown', interrupted: true,
    detail: 'inspect target', turnId: 'turn one', agentId: 'agent b', attempt: 2, ...extra }
}

function setup(...events: ToolEvent[]) {
  const snapshot: ThreadSnapshot = { thread: { id: 't', generation: 7 } as ThreadSnapshot['thread'], events }
  const host = { read: () => snapshot, save: vi.fn(), send: vi.fn(async (_id: string, _text: string): Promise<void> => undefined) }
  return { snapshot, host, run: (command: string) => runCrashRecoveryCommand(host, 't', command) }
}

it('resolves only the selected occurrence across agents, turns, retries and generations', async () => {
  const target = interrupted()
  const others = [interrupted({ agentId: 'agent a' }), interrupted({ turnId: 'other' }), interrupted({ attempt: 1 })]
  const { snapshot, host, run } = setup(...others, target)
  const previous = useThreadStore.getState()
  const commands: string[] = []
  try {
    useThreadStore.setState({ selectedId: 't', snapshot })
    render(<ThreadActivityGroup threadId="t" events={[target]} onResolveInterrupted={command => commands.push(command)} />)
    fireEvent.click(screen.getByText('Ran command'))
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
  } finally {
    cleanup()
    useThreadStore.setState(previous)
  }
  await run('/dismiss-interrupted x')
  await run('/continue-interrupted x')
  expect(host.save).not.toHaveBeenCalled()
  expect(host.send).not.toHaveBeenCalled()
  await run(commands[0])
  expect(target.interruptedHandled).toBe('dismissed')
  expect(host.save).toHaveBeenCalledWith(snapshot, { eventsFrom: 3 })
  expect(pendingInterruptedTools(snapshot)).toEqual(others)
  const replacement = interrupted()
  snapshot.events = [...others, replacement]
  snapshot.thread.generation = 8
  await run(commands[0])
  await run(commands[1])
  expect(host.send).not.toHaveBeenCalled()
  expect(replacement.interruptedHandled).toBeUndefined()
  snapshot.thread.generation = 7
  await run(commands[1])
  expect(host.send).toHaveBeenCalledTimes(1)
  expect(replacement.interruptedHandled).toBe('continued')
  expect(pendingInterruptedTools(snapshot)).toEqual(others)
})

it('accounts for exactly the ten prompted calls and leaves the eleventh for a second batch', async () => {
  const tools = Array.from({ length: 11 }, (_, i) => interrupted({ id: String(i), detail: `call[${i}]` }))
  const { snapshot, host, run } = setup(...tools)
  await run('/continue-interrupted')
  expect(host.send.mock.calls[0][1].match(/call\[\d+\]/g)).toEqual(tools.slice(0, 10).map(tool => tool.detail))
  expect(pendingInterruptedTools(snapshot)).toEqual([tools[10]])
  await run('/continue-interrupted')
  expect(host.send.mock.calls[1][1].match(/call\[\d+\]/g)).toEqual(['call[10]'])
  expect(tools.every(tool => tool.interruptedHandled === 'continued')).toBe(true)
})

it('rechecks the accepted batch against a fresh snapshot without claiming a concurrent retry', async () => {
  const { snapshot, host, run } = setup(interrupted())
  host.send.mockImplementationOnce(async () => {
    snapshot.events = [interrupted({ attempt: 3 }), interrupted()]
  })
  await run('/continue-interrupted x')
  expect(pendingInterruptedTools(snapshot)).toEqual([interrupted({ attempt: 3 })])
  expect(host.save).toHaveBeenCalledWith(snapshot, { eventsFrom: 1 })
  await run('/dismiss-interrupted x')
  expect(host.save).toHaveBeenCalledTimes(1)
})

it('keeps failed sends pending and never transfers acceptance to a new generation', async () => {
  const { snapshot, host, run } = setup(interrupted())
  host.send.mockRejectedValueOnce(new Error('offline'))
  await expect(run('/continue-interrupted x')).rejects.toThrow('offline')
  host.send.mockImplementationOnce(async () => {
    snapshot.thread.generation = 8
    snapshot.events = [interrupted()]
  })
  await run('/continue-interrupted x')
  expect(host.send).toHaveBeenCalledTimes(2)
  expect(host.save).not.toHaveBeenCalled()
  expect(pendingInterruptedTools(snapshot)).toHaveLength(1)
})

it('checks a specific occurrence without submitting a continuation or hiding its controls', async () => {
  const target = interrupted()
  const { snapshot } = setup(target)
  const previous = useThreadStore.getState()
  const observe = vi.fn().mockResolvedValue({ state: 'completed' })
  const resolve = vi.fn()
  vi.stubGlobal('oxe', { thread: { observe } })
  try {
    useThreadStore.setState({ selectedId: 't', snapshot })
    render(<ThreadActivityGroup threadId="t" events={[target]} onResolveInterrupted={resolve} />)
    fireEvent.click(screen.getByRole('button', { name: 'Check turn' }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Turn completed'))
    expect(observe).toHaveBeenCalledWith('t', recoveryReference(target, 7))
    expect(resolve).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy()
    expect(target.interruptedHandled).toBeUndefined()
  } finally {
    cleanup()
    vi.unstubAllGlobals()
    useThreadStore.setState(previous)
  }
})
