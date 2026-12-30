// @vitest-environment node
import { channel } from 'node:diagnostics_channel'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db'
import { ThreadHistory } from '../../electron/main/services/conversation/thread-history'
import { resolveRustDaemonExecutable, setActivePtyDaemonClient } from '../../electron/main/services/terminal/daemon-pty'
import { daemonStarter } from '../helpers/rust-daemon-fixture'
import { removeTempDir } from '../helpers/removeTempDir'

/** Measure the inspector read, including SQLite, serialization, IPC and local
 * refinement. A fallback is correct in production but invalidates a benchmark. */
it.skipIf(process.env.OXE_BENCH_CHAT !== '1')('compares complete inspector pages against the native prefilter', async () => {
  const binary = resolveRustDaemonExecutable()
  if (!binary) throw Error('Build the Rust daemon before measuring history')
  const db = openInMemoryDatabase()
  const cleanup: Array<() => Promise<void> | void> = []
  const metrics = channel('oxespace.chat.native')
  let returned = 0
  const observe = (message: unknown) => {
    const mark = message as { operation: string; result: string }
    if (mark.operation === 'history' && mark.result === 'returned') returned++
  }
  const dir = mkdtempSync(join(tmpdir(), 'oxe-prefilter-'))
  try {
    const { client } = await daemonStarter(binary, cleanup)(dir, 'history')
    setActivePtyDaemonClient(client)
    metrics.subscribe(observe)
    db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES ('ws', 'Bench', '/repo', '1x1', 'builtin-codex')").run()
    db.prepare("INSERT INTO thread_projects (id, identity, root_path, display_name, created_at, updated_at) VALUES ('project', '/repo', '/repo', 'Bench', 1, 1)").run()
    const history = new ThreadHistory(db)
    const thread = {
      id: 'bench', workspaceId: 'ws', projectId: 'project', rootPath: '/repo', provider: 'codex', nativeSessionId: null,
      title: 'Bench', pinned: false, status: 'idle', createdAt: 1, updatedAt: 1, generation: 1
    } as const
    db.prepare('INSERT INTO conversation_threads (id, workspace_id, thread_project_id, data_json, events_json) VALUES (?, ?, ?, ?, ?)').run(thread.id, 'ws', 'project', JSON.stringify(thread), '[]')
    history.write({ thread, events: Array.from({ length: 5000 }, (_, i) => ({
      type: 'message', id: 'm' + i, role: i % 2 ? 'assistant' : 'user',
      text: i % 500 === 0 ? 'a\u00e7\u00e3o \ud83d\ude80' : 'routine ' + i
    })) })
    for (const [filter, matched] of [['missing', 0], ['a\u00e7\u00e3o', 10], ['routine', 4990]] as const) {
      const expected = history.debugEvents(thread.id, { filter })
      expect(expected.matched).toBe(matched)
      const samples = { local: [] as number[], rpc: [] as number[] }
      for (let i = -2; i < 20; i++) {
        for (const native of [i % 2 === 0, i % 2 !== 0]) {
          vi.stubEnv('OXE_RUST_CHAT', native ? 'history' : '')
          const before = returned
          const start = performance.now()
          const page = await history.searchDebugEvents(thread.id, { filter })
          const ms = performance.now() - start
          expect(returned - before).toBe(native ? 1 : 0)
          expect(page).toEqual(expected)
          if (i >= 0) (native ? samples.rpc : samples.local).push(ms)
        }
      }
      console.log('[inspector-search]', JSON.stringify({ matched, samples }))
    }
    await client.shutdown()
  } finally {
    metrics.unsubscribe(observe)
    vi.unstubAllEnvs()
    setActivePtyDaemonClient(null)
    db.close()
    for (const dispose of cleanup.reverse()) await dispose()
    removeTempDir(dir)
  }
}, 120_000)
