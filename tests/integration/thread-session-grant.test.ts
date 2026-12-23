import { existsSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
import { ThreadManager } from '../../electron/main/services/conversation/thread-manager'
import { ThreadPermissionStore } from '../../electron/main/services/conversation/thread-permissions'
import { ThreadPolicy } from '../../electron/main/services/conversation/thread-policy'
import { sessionGrantKey } from '../../electron/main/services/conversation/thread-session-grants'
import type { AgentConversationAdapter, ThreadEvent, ThreadRequest } from '../../shared/types/thread'
import { removeTempDir } from '../helpers/removeTempDir'

/**
 * OXE-531 · "Allow in this session": a grant of one conversation, in memory, under the same rule text as "Always allow",
 * never for what "Always allow" refuses, and gone when the conversation's session ends or the app quits.
 */
const dirs: string[] = []
const dbs: AppDatabase[] = []
afterEach(() => { for (const db of dbs.splice(0)) db.close(); for (const dir of dirs.splice(0)) removeTempDir(dir) })

const command = (line: string, id = 'r1', extra: Partial<ThreadRequest> = {}): ThreadRequest => ({
  id, nativeId: id, nativeMethod: 'can_use_tool:Bash', kind: 'approval', title: 'Bash', detail: line, generation: 1, createdAt: 0, state: 'pending', toolName: 'Bash', command: line,
  availableDecisions: ['accept', 'acceptForSession', 'decline'], ...extra
})

function policySetup() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-session-grant-'))); dirs.push(root)
  const db = openInMemoryDatabase(); dbs.push(db)
  const store = new ThreadPermissionStore(db)
  const policy = new ThreadPolicy(store, () => root, async () => undefined, () => 'allow')
  /** As the conversation sees a request: impact, offer and policy attached in main. */
  const arrive = (request: ThreadRequest, threadId?: string) => { const verdict = policy.evaluate(root, request, 'workspace-write', threadId); return { ...request, ...(verdict ? { policy: verdict } : {}) } }
  return { root, db, store, policy, arrive }
}

describe('allow in this session (main)', () => {
  it('answers later identical requests of the same conversation only, without writing a project rule', () => {
    const { root, store, policy, arrive } = policySetup()
    const first = arrive(command('npm run typecheck'), 'conv-1')
    expect(first.policy?.decision).not.toBe('allow')
    policy.sessionGrant('conv-1', first, { decision: 'accept', scope: 'session' })()
    expect(policy.sessionRules('conv-1')).toEqual(['Bash(npm run typecheck:*)'])
    // The same command again, in the same conversation: answered.
    expect(arrive(command('npm run typecheck', 'r2'), 'conv-1').policy).toMatchObject({ decision: 'allow' })
    expect(arrive(command('npm run typecheck -- --pretty', 'r3'), 'conv-1').policy).toMatchObject({ decision: 'allow' })
    // Another conversation, another script, or no conversation at all: still asked.
    expect(arrive(command('npm run typecheck', 'r4'), 'conv-2').policy?.decision).not.toBe('allow')
    expect(arrive(command('npm run lint', 'r5'), 'conv-1').policy?.decision).not.toBe('allow')
    expect(arrive(command('npm run typecheck', 'r6')).policy?.decision).not.toBe('allow')
    // The same command when the provider now says not to remember it (a safety check): still asked.
    expect(arrive(command('npm run typecheck', 'r7', { availableDecisions: ['accept', 'decline'] }), 'conv-1').policy?.decision).not.toBe('allow')
    // Nothing saved: no permission rule and no Claude settings file in the project.
    expect(store.rules(root)).toEqual([])
    expect(existsSync(join(root, '.claude', 'settings.local.json'))).toBe(false)
  })

  it('is never given to destructive, network, push, compound, redirecting, agent-steering or edited commands, recording nothing', () => {
    const { policy, arrive } = policySetup()
    for (const line of ['rm -rf ./build', 'git push origin main', 'curl https://example.com', 'npm test && rm -rf dist', 'echo x > notes.txt', 'git clean -fdx', 'sudo npm run build']) {
      const request = arrive(command(line), 'conv-1')
      expect(() => policy.sessionGrant('conv-1', request, { decision: 'accept', scope: 'session' }), line).toThrow()
      expect('refusal' in sessionGrantKey(request), line).toBe(true)
    }
    const guarded = arrive(command('git config core.fsmonitor x'), 'conv-1')
    expect(guarded.policy?.guarded).toBe(true)
    expect(() => policy.sessionGrant('conv-1', guarded, { decision: 'accept', scope: 'session' })).toThrow(/approved once/)
    // A request the provider offers no session answer for (Claude's safety check, a suppressed rule) is not granted either.
    const once = arrive(command('npm run typecheck', 'r9', { availableDecisions: ['accept', 'decline'] }), 'conv-1')
    expect(() => policy.sessionGrant('conv-1', once, { decision: 'accept', scope: 'session' })).toThrow()
    const plain = arrive(command('npm run typecheck'), 'conv-1')
    expect(() => policy.sessionGrant('conv-1', plain, { decision: 'accept', scope: 'session', updatedInput: { command: 'npm run typecheck' } })).toThrow(/edited/)
    expect(() => policy.sessionGrant('conv-1', plain, { decision: 'decline', scope: 'session' })).toThrow()
    expect(policy.sessionRules('conv-1')).toEqual([])
  })

  it('ends with the conversation session and never survives the app: a new process starts with none', () => {
    const { policy, arrive, store, root } = policySetup()
    policy.sessionGrant('conv-1', arrive(command('npm run typecheck'), 'conv-1'), { decision: 'accept', scope: 'session' })()
    expect(arrive(command('npm run typecheck', 'r2'), 'conv-1').policy).toMatchObject({ decision: 'allow' })
    policy.endSession('conv-1')
    expect(arrive(command('npm run typecheck', 'r3'), 'conv-1').policy?.decision).not.toBe('allow')
    policy.sessionGrant('conv-1', arrive(command('npm run typecheck'), 'conv-1'), { decision: 'accept', scope: 'session' })()
    const restarted = new ThreadPolicy(store, () => root, async () => undefined, () => 'allow')
    expect(restarted.evaluate(root, command('npm run typecheck', 'r4'), 'workspace-write', 'conv-1')?.decision).not.toBe('allow')
  })

  it('loses to a deny rule the person saved and to the organization of host checks', () => {
    const { store, root, policy, arrive } = policySetup()
    policy.sessionGrant('conv-1', arrive(command('npm run typecheck'), 'conv-1'), { decision: 'accept', scope: 'session' })()
    store.add({ projectRoot: root, kind: 'command', pattern: 'npm', decision: 'deny' })
    expect(arrive(command('npm run typecheck', 'r2'), 'conv-1').policy).toMatchObject({ decision: 'deny' })
  })
})

describe('allow in this session (conversation)', () => {
  it('answers the agent "accept", records the grant for this conversation and answers its next identical request', async () => {
    const db = openInMemoryDatabase(); dbs.push(db)
    db.prepare("INSERT OR IGNORE INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES ('A', 'A', '/project-A', '1x1', 'builtin-claude')").run()
    const emits: ((event: ThreadEvent) => void)[] = []
    const answers: Array<{ id: string; response: unknown }> = []
    const factory = vi.fn(async () => ({
      capabilities: { resume: true, approvals: true, attachments: false, modelSelection: false },
      start: vi.fn(async (_context: unknown, emit: (event: ThreadEvent) => void) => { emits.push(emit); emit({ type: 'session', nativeSessionId: `native-${emits.length}` }) }),
      send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), approve: vi.fn(async () => {}), dispose: vi.fn(async () => {}),
      respondRequest: vi.fn(async (id: string, response: unknown) => { answers.push({ id, response }) })
    }) as unknown as AgentConversationAdapter)
    const manager = new ThreadManager(db, factory, vi.fn())
    vi.spyOn((manager as unknown as { turns: { workingState: () => Promise<undefined> } }).turns, 'workingState').mockResolvedValue(undefined)
    const create = () => manager.create({ workspaceId: 'A', projectId: 'project-A', rootPath: '/project-A', provider: 'claude' }).thread.id
    const one = create(), two = create()
    for (const id of [one, two]) await manager.send(id, 'Check the types')
    const [emitOne, emitTwo] = emits
    emitOne({ type: 'request', id: 'q1', request: command('npm run typecheck', 'q1') })
    await vi.waitFor(() => expect(manager.read(one).events.some(event => event.type === 'request' && event.id === 'q1')).toBe(true))
    await manager.respond(one, 'q1', { decision: 'accept', scope: 'session' })
    expect(answers).toEqual([{ id: 'q1', response: { decision: 'accept' } }])
    // The next identical request of the same conversation is answered without the person.
    emitOne({ type: 'request', id: 'q2', request: command('npm run typecheck', 'q2') })
    await vi.waitFor(() => expect(answers.map(answer => answer.id)).toContain('q2'))
    expect(answers.find(answer => answer.id === 'q2')?.response).toEqual({ decision: 'accept' })
    // Another conversation still asks.
    emitTwo({ type: 'request', id: 'q3', request: command('npm run typecheck', 'q3') })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(answers.map(answer => answer.id)).not.toContain('q3')
    // A destructive command is refused for the session and stays pending for the person.
    emitOne({ type: 'request', id: 'q4', request: command('rm -rf ./build', 'q4') })
    await vi.waitFor(() => expect(manager.read(one).events.some(event => event.type === 'request' && event.id === 'q4')).toBe(true))
    await expect(manager.respond(one, 'q4', { decision: 'accept', scope: 'session' })).rejects.toThrow()
    expect(answers.map(answer => answer.id)).not.toContain('q4')
    await manager.stop()
  })
})
