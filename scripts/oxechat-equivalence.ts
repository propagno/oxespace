/** CLI for rust-anything app record/replay. Bundle with esbuild in a scratch directory. */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ThreadDeltaStream } from '../electron/main/services/conversation/thread-delta-stream'
import { DaemonPtyClient } from '../electron/main/services/terminal/daemon-pty'
import { generateDaemonToken } from '../electron/main/services/terminal/pty-daemon-protocol'
import { countLineChanges, splitLines } from '../shared/lineDiff'
import type { ThreadStreamChunk } from '../shared/types/thread'

async function run() {
  delete process.env.OXE_RUST_CHAT
  const chunks: ThreadStreamChunk[] = []
  const reads: ThreadStreamChunk[] = []
  const deltas = new ThreadDeltaStream(() => {}, () => 0)
  deltas.setLive((_id, data) => reads.push(...data))
  const offsets = new Map<string, number>()
  const mode = process.argv[3]
  const count = mode === 'empty' ? 0 : mode === 'burst' ? 2048 : 96
  for (let i = 0; i < count; i++) {
    const id = mode === 'burst' || i % 11 !== 0 ? 'first' : 'second'
    const text = ['👩‍💻', 'olá', '\n', '文'][i % 4]
    const at = offsets.get(id) ?? 0
    chunks.push({ id, text, at })
    offsets.set(id, at + text.length)
    deltas.push('chat', { type: 'delta', id, text })
  }
  deltas.flushAll()
  const files = mode === 'empty' ? [] : mode === 'burst'
    ? [{ before: 'a\n'.repeat(200) + 'b\n'.repeat(200), after: 'b\n'.repeat(200) + 'a\n'.repeat(200) }]
    : [{ before: 'a\nb', after: 'a\nx\ny' }, { before: 'ação\r\n', after: '🚀' }]
  if (process.argv[2] === 'original') {
    console.log(JSON.stringify([reads, files.map(f => countLineChanges(splitLines(f.before), splitLines(f.after)))]))
    return
  }
  if (process.argv[2] === 'addon') {
    const load = createRequire(join(process.cwd(), 'check.cjs'))
    const addon = load(process.env.OXE_TEST_CHAT_NODE ?? '../../out/native/oxe-chat.node')
    console.log(JSON.stringify([reads, await addon.checkpointCounts(files)]))
    return
  }
  const binary = process.env.OXESPACE_RUST_PTY_DAEMON
  if (!binary) throw Error('Missing test daemon')
  const endpoint = process.platform === 'win32' ? '\\\\.\\pipe\\oxespace-' + randomUUID() : join(tmpdir(), randomUUID() + '.sock')
  const token = generateDaemonToken()
  const child = spawn(binary, [], { windowsHide: true, stdio: 'ignore', env: {
    ...process.env, OXESPACE_PTY_DAEMON_ENDPOINT: endpoint, OXESPACE_PTY_DAEMON_TOKEN: token
  } })
  try {
    for (let attempt = 0; attempt < 60; attempt++) {
      const client = new DaemonPtyClient({ endpoint, token, connectTimeoutMs: 500 })
      try { await client.connect() } catch { await delay(80); continue }
      const events = await client.requestRpc({ type: 'chatBatch', operation: 'events', input: chunks }, 3000)
      const counts = await client.requestRpc({ type: 'chatBatch', operation: 'git', input: { files } }, 3000)
      console.log(JSON.stringify([events, counts]))
      await client.shutdown()
      return
    }
    throw Error('Test daemon unavailable')
  } finally { child.kill() }
}

void run().catch(error => { console.error(error); process.exitCode = 1 })
