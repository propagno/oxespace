import { afterEach, describe, expect, it, vi } from 'vitest'
import { openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
import { capabilities, findTool, type ToolContext } from '../../electron/main/mcp-internal/tool-registry'
import { projectResult } from '../../electron/main/mcp-internal/result-projection'
import { ExecutionRegistry } from '../../electron/main/services/execution-registry'
import { antigravityMcpServers, threadMcpArguments } from '../../electron/main/services/conversation/thread-mcp'
import { projectToolModes, sessionToolPlan } from '../../electron/main/services/conversation/tool-groups'
import type { ConversationThread, ThreadEvent } from '../../shared/types/thread'

const search = findTool('oxespace_history_search')!
const read = findTool('oxespace_history_read')!
const databases: AppDatabase[] = []
afterEach(() => { for (const db of databases.splice(0)) db.close() })

function fixture() {
  const db = openInMemoryDatabase()
  databases.push(db)
  const workspaceId = 'oxeagent:studio', rootPath = process.cwd()
  const thread: ConversationThread = {
    id: 'current', workspaceId, projectId: workspaceId, rootPath, provider: 'claude', nativeSessionId: null,
    title: 'Agent', pinned: false, status: 'running', createdAt: 0, updatedAt: 1,
    agentRuntime: { target: { kind: 'direct', conversationId: 'current' }, revision: 2, phase: 'ready', active: { provider: 'claude', accountRef: null } }
  }
  db.prepare("INSERT INTO workspaces (id,name,root_path,layout,default_shell_profile_id) VALUES (?, 'Test', ?, '1x1', 'builtin-claude')").run(workspaceId, rootPath)
  db.prepare('INSERT INTO thread_projects(id,identity,root_path,display_name,created_at,updated_at) VALUES (?,?,?,?,0,0)').run(workspaceId, workspaceId, rootPath, 'Test')
  db.prepare('INSERT INTO conversation_threads (id,workspace_id,thread_project_id,data_json,history_version) VALUES (?,?,?,?,1)')
    .run(thread.id, workspaceId, workspaceId, JSON.stringify(thread))
  const insert = db.prepare('INSERT INTO conversation_events (thread_id,seq,turn_id,data_json) VALUES (?,?,?,?)')
  const add = (seq: number, event: ThreadEvent, turn = 'old') => insert.run(thread.id, seq, turn, JSON.stringify(event))
  add(0, { type: 'message', id: 'old', role: 'user', text: 'Decision: café password=blocked' })
  add(1, { type: 'tool', id: 'tool', name: 'Bash', state: 'failed', detail: 'private', output: 'private' })
  add(2, { type: 'message', id: 'answer', role: 'assistant', text: 'Decision: ' + 'a'.repeat(2_000) + ' end' })
  add(3, { type: 'message', id: 'new', role: 'user', text: 'Decision: current prompt' }, 'new')
  add(4, { type: 'message', id: 'partial', role: 'assistant', text: 'Decision: partial' }, 'new')
  const executions = new ExecutionRegistry()
  const owner = { kind: 'thread' as const, id: thread.id }
  const env = executions.register({ owner, workspaceId, cwd: rootPath, access: 'read-only' })
  const readThread = vi.fn(() => thread)
  const ctx = { db, executions, workspaceId, threads: Promise.resolve({ readThread }),
    executionId: env.OXESPACE_EXECUTION_ID, executionToken: env.OXESPACE_EXECUTION_TOKEN } as unknown as ToolContext
  return { db, thread, ctx, executions, owner, readThread }
}

const call = async (tool: typeof search, ctx: ToolContext, args: unknown) => {
  const reply = await tool.handler(args, ctx)
  const block = reply.content[0]
  if (block.type !== 'text') throw Error('Expected text history')
  expect(block.text.length).toBeLessThanOrEqual(tool.outputLimit!)
  return JSON.parse(block.text)
}

describe('direct Agent history bridge', () => {
  it('searches redacted earlier messages only, pages, and binds reads to this message and conversation', async () => {
    const { ctx, db } = fixture()
    const first = await call(search, ctx, { query: 'decIsion', limit: 1 })
    expect(first.matches).toHaveLength(1)
    expect(first.matches[0].role).toBe('assistant')
    const { sourceId } = first.matches[0]
    const page = await call(read, ctx, { sourceId })
    expect(page.nextOffset).toBe(1800)
    const last = await call(read, ctx, { sourceId, offset: page.nextOffset })
    expect(last.text.endsWith(' end')).toBe(true)
    expect(last.nextOffset).toBeNull()
    const second = await call(search, ctx, { query: 'decision', before: first.nextBefore })
    expect(second.matches).toHaveLength(1)
    expect(second.matches[0].text).toContain('café')
    expect(JSON.stringify(second)).not.toContain('blocked')
    for (const query of ['private', 'current prompt', 'partial', 'blocked']) expect((await call(search, ctx, { query })).matches).toEqual([])
    const raw = await search.handler({ query: 'decision' }, ctx)
    const projected = await projectResult(search.descriptor.name, {}, raw, 'op', undefined, search.outputLimit)
    expect(projected.result.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('untrusted data') })
    db.prepare('UPDATE conversation_events SET data_json=? WHERE seq=2').run(JSON.stringify({ type: 'message', role: 'assistant', id: 'answer', text: 'replacement' }))
    expect(await call(read, ctx, { sourceId })).toEqual({ code: 'not-found' })
  })

  it('can continue past an empty bounded page into locally imported history', async () => {
    const { ctx, db } = fixture()
    db.prepare('INSERT INTO conversation_native_history(thread_id,seq,event_id,data_json) VALUES (?,?,?,?)')
      .run('current', -600, 'first', JSON.stringify({ type: 'message', id: 'first', role: 'user', text: 'antigo' }))
    const insert = db.prepare('INSERT INTO conversation_native_history(thread_id,seq,event_id,data_json) VALUES (?,?,?,?)')
    for (let i = 1; i <= 515; i++) insert.run('current', -i, String(i), JSON.stringify({ type: 'native-signal', at: i }))
    const page = await call(search, ctx, { query: 'antigo' })
    expect(page.matches).toEqual([])
    expect(page.nextBefore).toBeLessThan(0)
    const earlier = await call(search, ctx, { query: 'antigo', before: page.nextBefore })
    expect((await call(read, ctx, { sourceId: earlier.matches[0].sourceId })).text).toBe('antigo')
  })

  it('rejects arbitrary selectors, panes, cancelled calls and stale executions before reading history', async () => {
    const { ctx, owner, executions, readThread } = fixture()
    for (const args of [{ threadId: 'other', query: 'x' }, { query: '  ' }, { query: 'x', limit: 7 }, { query: 'x', before: 0.1 }]) {
      expect(await call(search, ctx, args)).toEqual({ code: 'invalid' })
    }
    expect(await call(read, ctx, { sourceId: 'a'.repeat(66), channelId: 'other' })).toEqual({ code: 'invalid' })
    const pane = executions.register({ paneId: 'p', workspaceId: ctx.workspaceId!, cwd: process.cwd() })
    for (const override of [{ executionToken: 'invalid' }, { workspaceId: 'wrong' }, { signal: AbortSignal.abort() },
      { executionId: pane.OXESPACE_EXECUTION_ID, executionToken: pane.OXESPACE_EXECUTION_TOKEN }]) {
      expect(await call(search, { ...ctx, ...override }, { query: 'decision' })).toMatchObject({ code: 'denied' })
    }
    executions.endOwner(owner)
    expect(await call(search, ctx, { query: 'decision' })).toMatchObject({ code: 'denied' })
    expect(readThread).not.toHaveBeenCalled()
  })

  it('denies non-Agent threads, mismatched targets, private lanes and helpers even in the same workspace', async () => {
    const { db, ctx, thread } = fixture()
    const deny = async () => expect(await call(search, ctx, { query: 'decision' })).toMatchObject({ code: 'denied' })
    thread.agentOwnerId = 'unavailable'
    await deny()
    delete thread.agentOwnerId
    thread.parentThreadId = 'parent'
    await deny()
    delete thread.parentThreadId
    thread.agentRuntime!.target = { kind: 'direct', conversationId: 'other' }
    await deny()
    thread.agentRuntime!.target = { kind: 'channelMember', channelId: 'channel', agentId: 'agent' }
    await deny()
    delete thread.agentRuntime
    db.prepare("INSERT INTO channels(id,workspace_id,root_path,name,created_at) VALUES ('channel',?,'root','c',0)").run(thread.workspaceId)
    db.prepare("INSERT INTO channel_members(id,channel_id,label,provider,thread_id,created_at) VALUES ('m','channel','m','claude','current',0)").run()
    await deny()
    db.prepare("DELETE FROM channel_members WHERE id='m'").run()
    db.prepare("INSERT INTO channel_helpers(channel_id,purpose,provider,model,thread_id) VALUES ('channel','router','claude','','current')").run()
    await deny()
  })

  it('offers read-only lookups after switching provider and respects an app group denial', () => {
    for (const tool of [search, read]) {
      const name = tool.descriptor.name
      expect(capabilities.routes.get(name)).toMatchObject({ level: 'read', policy: { external: false, retain: false, replay: false } })
      for (const enabled of [true, false]) {
        const modes = projectToolModes(undefined)
        if (!enabled) modes.app.mode = 'off'
        const plan = sessionToolPlan(false, {}, modes)
        const claude = threadMcpArguments('claude', ['--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'], 'bridge', undefined, [], plan.tools, [], plan.enableable)
        const deferred = sessionToolPlan(true, {}, modes)
        const codex = threadMcpArguments('codex', ['app-server'], 'bridge', undefined, [], deferred.tools)
        const agy = antigravityMcpServers('bridge', {}, 'read-only', undefined, [], deferred.tools)
        for (const args of [claude, codex, agy]) expect(JSON.stringify(args).includes(name)).toBe(enabled)
      }
    }
  })
})
