import { appendFileSync, mkdtempSync } from 'node:fs'
import { freemem, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db'
import { AgentProcessTransport } from '../../electron/main/services/conversation/process-transport'
import { ThreadManager } from '../../electron/main/services/conversation/thread-manager'
import { managedAgentProcessRegistry as registry } from '../../electron/main/services/diagnostics/agent-process-registry'
import type { AgentConversationAdapter, ConversationThread } from '../../shared/types/thread'
import { isPidAlive } from '../helpers/rust-daemon-fixture'
import { NODE_EXECUTABLE } from '../helpers/node-child'

const mode = process.env.OXE_PROCESS_CYCLES
const minute = 60_000
const long = mode === '8h'

// A process boundary with no network, real account or tools. One ack per complete input line.
// An abandoned fixture exits on EOF or after the idle window even if its parent disappears.
const agent = `
  setTimeout(() => process.exit(1), 25 * 60000).unref()
  require('node:readline').createInterface({ input: process.stdin }).on('line', () => console.log('ack'))
`

it.skipIf(!mode)('releases owned processes and resumes distinct sessions over idle cycles', {
  timeout: long ? 490 * minute : 90_000, retry: 0
}, async () => {
  if (!long && mode !== 'smoke') throw Error('Choose smoke or 8h')
  const root = mkdtempSync(join(tmpdir(), 'oxe-process-cycles-'))
  const report = join(root, 'cycles.jsonl')
  console.log('Process cycle checkpoints', report)
  const started = performance.now()
  const db = openInMemoryDatabase()
  const starts = new Map<string, (string | null)[]>()
  let sends = 0, acknowledgments = 0, disposals = 0
  const factory = async (thread: ConversationThread): Promise<AgentConversationAdapter> => {
    let transport: AgentProcessTransport | undefined
    return {
      evidence: { transport: 'cycle-test', verified: 'fixture' },
      capabilities: { resume: true, approvals: false, attachments: false, modelSelection: false },
      async start(context, emit) {
        const previous = starts.get(thread.id) ?? []
        previous.push(context.nativeSessionId)
        starts.set(thread.id, previous)
        if (!context.nativeSessionId) emit({ type: 'session', nativeSessionId: 'session-' + thread.id })
        transport = new AgentProcessTransport(NODE_EXECUTABLE, ['-e', agent], root, {}, { thread: thread.id }, undefined, 'thread')
        let buffer = ''
        transport.onData(chunk => {
          buffer += Buffer.from(chunk).toString()
          while (buffer.includes('\n')) {
            const end = buffer.indexOf('\n')
            if (buffer.slice(0, end).trim() === 'ack') {
              acknowledgments++
              emit({ type: 'completed', status: 'completed' })
            }
            buffer = buffer.slice(end + 1)
          }
        })
      },
      async send() {
        if (!transport) throw Error('Missing child')
        sends++
        transport.write('ping\n')
      },
      async dispose() { disposals++; await transport?.close() },
      async approve() {}, async interrupt() {}
    }
  }
  const manager = new ThreadManager(db, factory, () => {})
  const pids = new Set<number>()
  const cpu = process.cpuUsage()
  const checkpoint = (cycle: number, phase: string) => {
    const usage = process.cpuUsage(cpu)
    const { rss, heapUsed } = process.memoryUsage()
    const available = freemem()
    const live = [...pids].filter(isPidAlive).length
    appendFileSync(report, JSON.stringify({ mode, cycle, phase, elapsedMs: Math.round(performance.now() - started),
      rss, heapUsed, available, cpuUs: usage.user + usage.system, live, sends, acknowledgments, disposals }) + '\n')
    if (available < 3 * 1024 ** 3) throw Error('Low memory during process cycles')
    return live
  }
  try {
    db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES ('A', 'A', ?, '1x1', 'builtin-claude')").run(root)
    vi.spyOn((manager as unknown as { turns: { workingState: () => Promise<undefined> } }).turns, 'workingState').mockResolvedValue(undefined)
    const ids = (['claude', 'codex'] as const).map(provider => manager.create({
      workspaceId: 'A', projectId: 'project-A', rootPath: root, provider
    }).thread.id)
    const ttl = manager.idleSuspendMinutes()
    expect(ttl).toBe(15)
    const count = long ? 28 : 3
    for (let cycle = 1; cycle <= count; cycle++) {
      if (freemem() < 4 * 1024 ** 3) throw Error('Insufficient memory before dispatch')
      const turns = ids.length * cycle
      await Promise.all(ids.map(id => manager.send(id, 'ping')))
      await vi.waitFor(() => {
        expect(acknowledgments).toBe(turns)
        for (const id of ids) expect(manager.read(id).thread.status).toBe('idle')
        // The persisted status can be idle before asynchronous turn finalization releases its hold.
        expect(manager.idleDiagnostics(Date.now() + (ttl + 1) * minute).map(row => row.reason))
          .toEqual(ids.map(() => 'eligible'))
      }, { timeout: 15_000 })
      for (const id of ids) {
        const entries = registry.findByContext('thread:' + id)
        expect(entries).toHaveLength(1)
        expect(entries[0].idleOwner).toBe('thread')
        pids.add(entries[0].rootPid)
        expect(starts.get(id)).toEqual([null, ...Array(cycle - 1).fill('session-' + id)])
        expect(manager.read(id).thread.connection?.suspendedAt).toBeUndefined()
      }
      expect(checkpoint(cycle, 'running')).toBe(ids.length)
      expect(await manager.suspendIdle()).toEqual([])
      const idleStart = performance.now()
      // 27 windows of 17 minutes and a final window extending past the eight-hour mark.
      const deadline = cycle === count ? Math.max(started + 480 * minute, idleStart + 17 * minute) : idleStart + 17 * minute
      const suspended: string[] = []
      if (long) {
        while (performance.now() < deadline) {
          const before = performance.now()
          await delay(Math.min(minute, deadline - before))
          if (performance.now() - before > 1.5 * minute) throw Error('Sampling interrupted')
          // The manager already runs its own sweep. Observe persisted state
          // instead of racing it with a second close or missing its result.
          await vi.waitFor(() => {
            for (const id of ids) {
              if (!suspended.includes(id) && manager.read(id).thread.connection?.suspendedAt !== undefined) suspended.push(id)
            }
            expect([...pids].filter(isPidAlive)).toHaveLength(ids.length - suspended.length)
          }, { timeout: 5000 })
          expect(checkpoint(cycle, 'sample')).toBe(ids.length - suspended.length)
        }
      } else {
        suspended.push(...await manager.suspendIdle(Date.now() + (ttl + 1) * minute))
      }
      expect(suspended.sort()).toEqual([...ids].sort())
      for (const id of ids) {
        expect(registry.findByContext('thread:' + id)).toEqual([])
        const snapshot = manager.read(id)
        expect(snapshot.thread.connection?.suspendedAt).toBeTypeOf('number')
        expect(snapshot.events.filter(event => event.type === 'completed')).toHaveLength(cycle)
      }
      await vi.waitFor(() => expect([...pids].some(isPidAlive)).toBe(false), { timeout: 5000 })
      expect([sends, acknowledgments, disposals]).toEqual([turns, turns, turns])
      expect(checkpoint(cycle, 'suspended')).toBe(0)
      pids.clear()
    }
  } finally {
    try { await manager.stop() } finally { db.close() }
  }
})
