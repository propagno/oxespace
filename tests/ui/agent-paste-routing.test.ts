// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { pasteIntoAgentTerminal } from '../../src/lib/sendToAgent'
import { useAgentPastePicker } from '../../src/lib/agentPastePicker'

const fixture = vi.hoisted(() => ({ panes: ['a', 'b'] }))
vi.mock('../../src/store/workspace.store', () => ({
  useWorkspaceStore: { getState: () => ({ workspaces: [{ id: 'w', panes: fixture.panes.map(id => ({
    type: 'terminal', id, workspaceId: 'w', displayName: 'QA'
  })) }] }) }
}))
vi.mock('../../src/i18n', () => ({ i18n: { t: (key: string) => key } }))

afterEach(() => {
  useAgentPastePicker.getState().picker?.choose()
  fixture.panes = ['a', 'b']
  vi.unstubAllGlobals()
})
function setup() {
  const terminal = { write: vi.fn(), start: vi.fn(), status: vi.fn(async (id: string) => ({ running: true, sessionId: 'pty-' + id })) }
  vi.stubGlobal('oxe', { terminal })
  return terminal
}

test('multiple panes require an explicit choice and preserve the exact PTY identity', async () => {
  const terminal = setup()
  const result = pasteIntoAgentTerminal('w', 'review\r\nchanges')
  await vi.waitFor(() => expect(useAgentPastePicker.getState().picker?.targets).toHaveLength(2))
  expect(terminal.write).not.toHaveBeenCalled()
  const choose = useAgentPastePicker.getState().picker!.choose
  choose('b')
  choose('a')
  expect((await result).ok).toBe(true)
  expect(terminal.write).toHaveBeenCalledExactlyOnceWith({
    paneId: 'b', pasteTarget: { workspaceId: 'w', sessionId: 'pty-b' }, data: '\x1b[200~review\nchanges\x1b[201~'
  })
})

test('cancel, removed pane, control codes and stale targets do not choose an alternative shell', async () => {
  const terminal = setup()
  for (const id of [undefined, 'a']) {
    const result = pasteIntoAgentTerminal('w', 'review')
    await vi.waitFor(() => expect(useAgentPastePicker.getState().picker).toBeTruthy())
    if (id) fixture.panes = ['b']
    useAgentPastePicker.getState().picker!.choose(id)
    expect((await result).ok).toBe(false)
  }
  expect((await pasteIntoAgentTerminal('w', 'text\x1b[201~')).ok).toBe(false)
  expect(terminal.write).not.toHaveBeenCalled()
  terminal.write.mockRejectedValueOnce(new Error('gone'))
  const rejected = pasteIntoAgentTerminal('w', 'review')
  await vi.waitFor(() => expect(useAgentPastePicker.getState().picker).toBeTruthy())
  useAgentPastePicker.getState().picker!.choose('b')
  expect((await rejected).ok).toBe(false)
  expect(terminal.write).toHaveBeenCalledOnce()
  expect(terminal.start).not.toHaveBeenCalled()
})

test('a review edited while the chooser is open cannot paste a stale revision', async () => {
  const terminal = setup()
  let current = true
  const sending = pasteIntoAgentTerminal('w', 'draft', () => current)
  await vi.waitFor(() => expect(useAgentPastePicker.getState().picker?.targets).toHaveLength(2))
  current = false
  useAgentPastePicker.getState().picker!.choose('b')
  expect(await sending).toMatchObject({ ok: false })
  expect(terminal.write).not.toHaveBeenCalled()
})

test('even one pane requires confirmation and a replacement PTY cannot inherit the choice', async () => {
  fixture.panes = ['a']
  const terminal = setup()
  const result = pasteIntoAgentTerminal('w', 'notes')
  await vi.waitFor(() => expect(useAgentPastePicker.getState().picker?.targets).toHaveLength(1))
  expect(terminal.write).not.toHaveBeenCalled()
  terminal.status.mockResolvedValueOnce({ running: true, sessionId: 'replacement' })
  useAgentPastePicker.getState().picker!.choose('a')
  expect((await result).ok).toBe(false)
  expect(terminal.write).not.toHaveBeenCalled()
})

test('a lost receipt never starts a second write and duplicate pane IDs are not selectable', async () => {
  const terminal = setup()
  const task = pasteIntoAgentTerminal('w', 'draft', undefined, 'querySource')
  await vi.waitFor(() => expect(useAgentPastePicker.getState().picker?.source).toBe('querySource'))
  terminal.write.mockRejectedValueOnce(new Error('receipt lost'))
  const choose = useAgentPastePicker.getState().picker!.choose
  choose('a')
  choose('b')
  expect(await task).toMatchObject({ ok: false, outcome: 'uncertain' })
  fixture.panes = ['a', 'a']
  expect(await pasteIntoAgentTerminal('w', 'review')).toMatchObject({ ok: false, outcome: 'unavailable' })
  expect(terminal.write).toHaveBeenCalledTimes(1)
})
