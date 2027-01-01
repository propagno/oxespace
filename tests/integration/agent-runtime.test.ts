import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { ChannelService } from '../../electron/main/services/channels/channel-application.service'
import { ChannelLanes } from '../../electron/main/services/channels/channel-lane'
import { ChannelRepository } from '../../electron/main/services/channels/channel-repository'
import { resolveChannelAgentRuntimeTarget, setChannelService } from '../../electron/main/services/channels/channel-runtime'
import { openDatabase } from '../../electron/main/db'
import { OxeAgentsService } from '../../electron/main/services/conversation/oxe-agents.service'
import { ThreadTurnTracker } from '../../electron/main/services/conversation/thread-turns'
import * as briefing from '../../electron/main/services/conversation/project-brief'
import { ThreadManager } from '../../electron/main/services/conversation/thread-manager'
import type { AgentConversationAdapter, ThreadEvent, ThreadProvider } from '../../shared/types/thread'
import { parseChoice, runtimeTarget } from '../../electron/main/ipc/agent-runtime.ipc'

vi.stubEnv('GIT_CEILING_DIRECTORIES', realpathSync.native(tmpdir()))
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { vi.restoreAllMocks(); for (const close of cleanup.splice(0)) await close() })

function fixture() {
  // The runtime tests use a real on-disk journal, no Git project or CLI.
  vi.spyOn(ThreadTurnTracker.prototype, 'begin').mockResolvedValue(undefined)
  vi.spyOn(briefing, 'projectBrief').mockResolvedValue('')
  const root = mkdtempSync(join(tmpdir(), 'oxe-runtime-'))
  const persona = new OxeAgentsService({ rootDir: join(root, 'agents') }).create({ name: 'Test Agent', instructions: 'Synthetic persona.' })
  vi.spyOn(OxeAgentsService.prototype, 'getBySlug').mockImplementation(slug => slug === persona.slug ? persona : null)
  const path = join(root, 'test.db')
  let db = openDatabase(path)
  const workspaceId = 'oxeagent:test-agent'
  db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES (?, 'Test', ?, '1x1', 'builtin-claude')").run(workspaceId, root)
  const sends: {provider: ThreadProvider; text: string}[] = []
  const callbacks: ((event: ThreadEvent) => void)[] = []
  const enqueue = vi.fn(async () => 'native-queued')
  let reject = false
  const manager = () => new ThreadManager(db, async thread => {
    const adapter: AgentConversationAdapter = {
      evidence: { transport: 'fixture', verified: 'fixture' },
      capabilities: { resume: true, approvals: true, attachments: false, modelSelection: true },
      async start(_, emit) { callbacks.push(emit); emit({ type: 'session', nativeSessionId: 'native-' + callbacks.length }) },
      async send(text) {
        if (reject) throw Error('transport disconnected')
        sends.push({ provider: thread.provider, text })
      },
      enqueue, respondRequest: async id => callbacks.at(-1)!({ type: 'request-resolved', id, state: 'resolved', resolvedAt: Date.now() }), interrupt: vi.fn(async () => {}), approve: vi.fn(async () => {}), dispose: vi.fn(async () => {})
    }
    return adapter
  }, vi.fn())
  let m = manager()
  cleanup.push(async () => { await m.stop(); db.close(); rmSync(root, { recursive: true, force: true, maxRetries: 4 }) })
  const create = (projectId = workspaceId) => m.create({ workspaceId, projectId, provider: 'codex', rootPath: root }).thread.id
  const id = create()
  const target = { kind: 'direct' as const, conversationId: id }
  const request = async (provider: ThreadProvider) => {
    const choice = { provider, accountRef: null }
    const preview = await m.previewAgentSwitch(target, choice)
    return { choice, target, consent: true, previewId: preview.previewId, expectedRevision: preview.revision, operationId: randomUUID() }
  }
  const complete = async (text: string) => {
    callbacks.at(-1)!({ type: 'message', id: randomUUID(), role: 'assistant', text })
    callbacks.at(-1)!({ type: 'completed', status: 'completed' })
    await new Promise<void>(resolve => setImmediate(resolve))
  }
  return { db, id, create, target, request, callbacks, sends, enqueue, complete, get manager() { return m },
    send: (text: string) => m.send(id, text), snapshot: () => m.read(id),
    reject: (value: boolean) => { reject = value },
    async restart() { await m.stop(); db.close(); db = openDatabase(path); m = manager() } }
}

describe('Agent runtime and durable thread journal', () => {
  it('keeps one transcript, receipts and provider attribution across A/B/restart/A', async () => {
    const f = fixture()
    await f.send('Maximum 35 seconds. Begin with a question.')
    await f.complete('I will start with a question.')
    const input = await f.request('claude')
    const result = await f.manager.requestAgentSwitch(input)
    expect(result.phase).toBe('ready')
    expect(f.sends).toHaveLength(1)
    expect(await f.manager.requestAgentSwitch(input)).toEqual(result)
    await f.send('Suggest two openings')
    expect(f.sends[1].text).toContain('35 seconds')
    expect(f.sends[1].text.split('Suggest two openings')).toHaveLength(2)
    await f.complete('B: What happens in five seconds?')
    await f.restart()
    expect(await f.manager.requestAgentSwitch(input)).toEqual(result)
    await f.manager.requestAgentSwitch(await f.request('codex'))
    await f.send('Use B')
    expect(f.sends[2].text).toContain('What happens in five seconds?')
    expect(f.sends[2].text).toContain('35 seconds')
    await f.complete('ready')
    expect(f.snapshot().turns?.map(t => t.runtimeChoice?.provider)).toEqual(['codex','claude','codex'])
    expect(f.snapshot().events.filter(e => e.type === 'message' && e.role === 'user')).toHaveLength(3)
    expect(JSON.stringify(f.snapshot())).not.toContain('[OXESpace Agent history')
    expect(f.snapshot().thread.nativeSessionId).toBe('native-3')
  })
  it('bounds long imported transcripts while retaining early decisions and a recent reply', async () => {
    const f = fixture()
    const insert = f.db.prepare('INSERT INTO conversation_native_history(thread_id,seq,event_id,data_json) VALUES(?,?,?,?)')
    f.db.transaction(() => {
      for (let i = 0; i < 5000; i++) {
        const text = i === 0 ? 'Decision: maximum 35 seconds' : i === 4999 ? 'Latest approved reply' : 'Earlier'
        insert.run(f.id, i - 5000, 'msg' + i, JSON.stringify({ type: 'message', id: 'msg' + i, role: 'user', text }))
      }
    })()
    const state = await f.manager.requestAgentSwitch(await f.request('claude'))
    expect(state.context?.truncated).toBe(true)
    await f.send('Continue')
    expect(f.sends[0].text).toContain('maximum 35 seconds')
    expect(f.sends[0].text).toContain('Latest approved reply')
    expect(f.db.prepare('SELECT COUNT(*) AS records FROM conversation_native_history WHERE thread_id=?').get(f.id)).toEqual({ records: 5000 })
  })

  it('keeps a queued input local, applies after the response and fences old callbacks', async () => {
    const f = fixture()
    await f.manager.requestAgentSwitch(await f.request('claude'))
    await f.send('active')
    await f.send('queued-once')
    expect(f.enqueue).not.toHaveBeenCalled()
    const state = await f.manager.requestAgentSwitch(await f.request('codex'))
    expect(state.phase).toBe('afterTurn')
    expect(state.active.provider).toBe('claude')
    await f.complete('must reach codex')
    await vi.waitFor(() => expect(f.sends).toHaveLength(2))
    expect(f.sends[1]).toMatchObject({ provider: 'codex', text: expect.stringContaining('must reach codex') })
    f.callbacks[0]({ type: 'message', role: 'assistant', id: 'late', text: 'LATE' })
    expect(JSON.stringify(f.snapshot())).not.toContain('LATE')
    await f.complete('ok')
    expect(f.snapshot().thread.queue).toEqual([])
  })
  it('rejects unrelated projects, IPC injections, missing consent and crossed window previews', async () => {
    const f = fixture()
    expect(() => runtimeTarget({ ...f.target, channelId: 1 })).toThrow()
    expect(() => parseChoice({ provider: 'codex', accountRef: null, rootPath: 'other' })).toThrow()
    await expect(f.manager.agentRuntime.get({ ...f.target, conversationId: f.create('project') })).rejects.toThrow('agent.notDirect')
    const input = await f.request('claude')
    await expect(f.manager.requestAgentSwitch(input, 12)).rejects.toThrow('agent.previewExpired')
    await expect(f.manager.requestAgentSwitch({ ...input, consent: false })).rejects.toThrow('agent.consentRequired')
    expect(f.sends).toHaveLength(0)
  })
  it('serializes conflicting choices and cancels only the intended operation', async () => {
    const f = fixture()
    await f.send('running')
    const a = await f.request('claude'), b = await f.request('antigravity')
    const outcomes = await Promise.allSettled([a,b].map(input => f.manager.requestAgentSwitch(input)))
    expect(outcomes.map(o => o.status)).toEqual(['fulfilled','rejected'])
    await expect(f.manager.requestAgentSwitch({ ...b, operationId: a.operationId })).rejects.toThrow('agent.operationMismatch')
    const cancel = { target: f.target, expectedRevision: 1, pendingOperationId: a.operationId, operationId: randomUUID() }
    await expect(f.manager.cancelAgentSwitch({ ...cancel, pendingOperationId: b.operationId })).rejects.toThrow('agent.noPendingSwitch')
    expect((await f.manager.cancelAgentSwitch(cancel)).phase).toBe('ready')
    await f.complete('done')
    expect(f.snapshot().thread.provider).toBe('codex')
  })
  it('never grants an open approval to the new provider', async () => {
    const f = fixture()
    await f.send('wait for approval')
    f.callbacks[0]({ type: 'request', id: 'req', request: { id: 'req', nativeId: 'r', nativeMethod: 'request',
      title: 'approval', generation: 1, createdAt: Date.now(), state: 'pending', kind: 'approval' } })
    const pending = await f.manager.requestAgentSwitch(await f.request('claude'))
    expect(pending.phase).toBe('afterTurn')
    expect(f.snapshot().thread.provider).toBe('codex')
    await f.manager.respond(f.id, 'req', { decision: 'decline' }, 1)
    await f.complete('declined')
    await vi.waitFor(() => expect(f.snapshot().thread.provider).toBe('claude'))
    await expect(f.manager.respond(f.id, 'req', { decision: 'accept' }, 1)).rejects.toThrow()
    expect(f.sends).toHaveLength(1)
  })
  it('does not repeat a dispatch whose acknowledgement was lost on restart', async () => {
    const f = fixture()
    await f.send('context')
    await f.complete('confirmed')
    await f.manager.requestAgentSwitch(await f.request('claude'))
    f.reject(true)
    await expect(f.send('unconfirmed')).rejects.toThrow()
    await f.restart()
    expect(f.snapshot().thread.agentRuntime?.phase).toBe('outcomeUnknown')
    await expect(f.send('retry')).rejects.toThrow('agent.switchPending')
    expect(f.sends).toHaveLength(1)
  })
  it('preserves account and model choices per turn with a controlled third adapter', async () => {
    const f = fixture()
    const target = f.target
    const first = { provider: 'antigravity' as const, accountRef: 'project-a', model: 'model-a' }
    for (const choice of [first, { ...first, model: 'model-b' }, { ...first, accountRef: 'project-b' }]) {
      const preview = await f.manager.previewAgentSwitch(target, choice)
      expect(preview.requiresConsent).toBe(choice.model !== 'model-b')
      await f.manager.requestAgentSwitch({ target, choice, consent: preview.requiresConsent,
        expectedRevision: preview.revision, operationId: randomUUID(), previewId: preview.previewId })
      await f.send('Continue ' + choice.model)
      await f.complete('Acknowledged')
      expect(f.snapshot().turns?.at(-1)?.runtimeChoice).toMatchObject(choice)
    }
    expect(f.sends.map(item => item.provider)).toEqual(['antigravity', 'antigravity', 'antigravity'])
    expect(f.snapshot().turns?.[0].runtimeChoice).toMatchObject(first)
  })

  it('lets the user recover from a removed source account with explicit consent', async () => {
    const f = fixture()
    f.manager.agentRuntime.policy = {
      options: () => [], validate: async () => {},
      identity: (_, choice) => {
        if (choice.provider === 'codex') throw Error('agent.invalidAccount')
        return 'alternate'
      }
    }
    const request = await f.request('claude')
    await expect(f.manager.requestAgentSwitch({ ...request, consent: false })).rejects.toThrow('agent.consentRequired')
    await expect(f.manager.requestAgentSwitch(request)).resolves.toMatchObject({ phase: 'ready', active: { provider: 'claude' } })
    expect(f.sends).toHaveLength(0)
  })

  it('switches a channel member through the same on-disk manager while retaining direct isolation', async () => {
    const f = fixture()
    const root = f.snapshot().thread.rootPath
    f.db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES ('editorial', 'Editorial', ?, '1x1', 'builtin-claude')").run(root)
    const agent = { id: 'stable-id', name: 'Caju', slug: 'caju', provider: 'codex' as const }
    const channels = new ChannelService(new ChannelRepository(f.db), new ChannelLanes(Promise.resolve(f.manager)), {
      changed: vi.fn(), resolveAgent: () => agent
    })
    setChannelService(channels)
    try {
      f.manager.agentRuntime.policy = {
        options: () => [], identity: () => 'channel-account', validate: async () => {}, resolveMember: resolveChannelAgentRuntimeTarget
      }
      const target = { kind: 'channelMember' as const, agentId: agent.id,
        channelId: channels.create({ name: 'studio', workspaceId: 'editorial', rootPath: root }).id }
      channels.addMember(target.channelId, { agentId: agent.id })
      const choice = { provider: 'claude' as const, accountRef: null }
      const preview = await f.manager.previewAgentSwitch(target, choice)
      expect(preview.disclosure).toEqual(['channel', 'sharedProfile'])
      const result = await f.manager.requestAgentSwitch({ target, choice, consent: true, expectedRevision: preview.revision,
        operationId: randomUUID(), previewId: preview.previewId })
      expect(result).toMatchObject({ phase: 'ready', active: choice })
      const lane = await resolveChannelAgentRuntimeTarget(target)
      expect(lane.provider).toBe('claude')
      expect(f.manager.read(lane.threadId).thread).toMatchObject({ customAgentId: 'channel:caju', provider: 'claude' })
      expect(f.snapshot().thread.provider).toBe('codex')
    } finally { setChannelService(null) }
  })

  it('blocks a revoked account without changing provider or resending', async () => {
    const f = fixture()
    let valid = true
    f.manager.agentRuntime.policy = { options: () => [], identity: () => 'account', validate: async () => { if (!valid) throw Error('THREAD_AUTH_REQUIRED') } }
    const request = await f.request('claude')
    valid = false
    const result = await f.manager.requestAgentSwitch(request)
    expect(result).toMatchObject({ phase: 'blocked', reason: 'agent.authentication', active: { provider: 'codex' } })
    await expect(f.send('held')).rejects.toThrow('agent.switchPending')
    expect(f.sends).toHaveLength(0)
  })
})
