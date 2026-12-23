import { describe, expect, it, vi } from 'vitest'
import { ClaudeConversationAdapter, planModesFor } from '../../electron/main/services/conversation/claude-conversation'
import type { ThreadEvent } from '../../shared/types/thread'

/**
 * OXE-530 · the ways an approved plan runs map onto Claude Code's permission modes (code.claude.com/docs/en/permission-modes):
 * "approve each edit" is the CLI's default, "accept edits" is acceptEdits (only with workspace access), full access goes
 * back to bypass. A mode the conversation cannot run is never listed, and is refused rather than faked.
 */
function fixture() {
  const turns: { writes: Array<Record<string, unknown>>; data: (chunk: Uint8Array) => void }[] = []
  const adapter = new ClaudeConversationAdapter(() => {
    const turn = { writes: [] as Array<Record<string, unknown>>, data: (_chunk: Uint8Array) => {}, close: () => {} }
    turns.push(turn)
    return { write: (text: string) => { const message = JSON.parse(text); turn.writes.push(message); if (message.type === 'control_request' && message.request_id === 'initialize') turn.data(Buffer.from(JSON.stringify({ type: 'control_response', response: { request_id: 'initialize', subtype: 'success', response: {} } }) + '\n')) },
      endInput: () => {}, onData: (callback: (chunk: Uint8Array) => void) => { turn.data = callback }, onClose: (callback: () => void) => { turn.close = callback }, close: vi.fn(async () => turn.close()) }
  })
  const events: ThreadEvent[] = []
  const emit = (event: unknown) => turns[0].data(Buffer.from(JSON.stringify(event) + '\n'))
  return { adapter, turns, events, emit }
}

async function planRequest(access: 'read-only' | 'workspace-write' | 'full-access') {
  const f = fixture()
  await f.adapter.start({ rootPath: '/project', nativeSessionId: null, access, mode: 'plan' }, event => f.events.push(event))
  await f.adapter.send('Plan, then implement')
  f.emit({ type: 'control_request', request_id: 'plan', request: { subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: '# Plan\n\n1. Edit a.ts' } } })
  const request = f.events.find((event): event is Extract<ThreadEvent, { type: 'request' }> => event.type === 'request')!.request
  return { ...f, request }
}

const lastAnswer = (f: { turns: { writes: Array<Record<string, unknown>> }[] }) => (f.turns[0].writes.at(-1) as { response: { response: Record<string, unknown> } }).response.response

describe('OXE-530 · plan modes for Claude', () => {
  it('lists the modes the conversation can run the plan in', async () => {
    expect(planModesFor('workspace-write')).toEqual(['default', 'acceptEdits'])
    expect(planModesFor('full-access')).toEqual(['bypassPermissions'])
    expect(planModesFor('read-only')).toEqual([])
    expect(planModesFor(undefined)).toEqual([])
    const f = await planRequest('workspace-write')
    expect(f.request.planModes).toEqual(['default', 'acceptEdits'])
    await f.adapter.dispose()
  })

  it('implement and accept edits answers allow with the CLI\'s acceptEdits mode and leaves Plan for it', async () => {
    const f = await planRequest('workspace-write')
    await f.adapter.respondRequest!('plan', { decision: 'accept', planMode: 'acceptEdits' })
    expect(lastAnswer(f)).toMatchObject({ behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] })
    expect(f.events).toContainEqual({ type: 'configuration', mode: 'acceptEdits', confirmed: true })
    await f.adapter.dispose()
  })

  it('implement approving each edit leaves Plan for the CLI default, which asks', async () => {
    const f = await planRequest('workspace-write')
    await f.adapter.respondRequest!('plan', { decision: 'accept', planMode: 'default' })
    expect(lastAnswer(f)).toMatchObject({ behavior: 'allow' })
    expect(lastAnswer(f).updatedPermissions).toBeUndefined()
    expect(f.events).toContainEqual({ type: 'configuration', mode: 'default', confirmed: true })
    await f.adapter.dispose()
  })

  it('refuses accept edits without workspace access, answering nothing', async () => {
    for (const access of ['read-only', 'full-access'] as const) {
      const f = await planRequest(access)
      const writes = f.turns[0].writes.length
      await expect(f.adapter.respondRequest!('plan', { decision: 'accept', planMode: 'acceptEdits' })).rejects.toThrow(/workspace access/)
      expect(f.turns[0].writes.length, access).toBe(writes)
      await f.adapter.dispose()
    }
  })

  it('keep planning denies with the comments and stays in Plan; comments on implement reach the CLI as the approved plan', async () => {
    const keep = await planRequest('workspace-write')
    const before = keep.events.length
    await keep.adapter.respondRequest!('plan', { decision: 'decline', reason: 'Plan review feedback:\n1. Split the PR' })
    expect(lastAnswer(keep)).toMatchObject({ behavior: 'deny', message: 'Plan review feedback:\n1. Split the PR' })
    expect(keep.events.slice(before).some(event => event.type === 'configuration' && event.mode !== undefined)).toBe(false)
    await keep.adapter.dispose()

    const go = await planRequest('workspace-write')
    await go.adapter.respondRequest!('plan', { decision: 'accept', planMode: 'default', updatedInput: { plan: '# Plan\n\n1. Edit a.ts\n\nPlan review feedback:\n1. Keep it small' } })
    expect(lastAnswer(go)).toMatchObject({ behavior: 'allow', updatedInput: { plan: expect.stringContaining('Keep it small') } })
    await go.adapter.dispose()
  })
})
