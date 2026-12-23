import { mkdirSync, statfsSync, writeFileSync } from 'node:fs'
import { freemem } from 'node:os'
import { join } from 'node:path'

const timestamp = '2026-10-02T10:01:00Z'

/** Everything here is generated. One marker lies beyond a 600 KiB JSONL record, the
 * other follows several blocks. The optional 500-file sustained run writes ~2.7 GiB. */
export function seedSearchHistory(root: string, files: 0 | 50 | 500, sustained = false, oversized = false): number {
  if (sustained && files !== 500) throw Error('Unexpected sustained fixture size')
  const claude = join(root, 'claude-config', 'projects', 'synthetic')
  const codex = join(root, 'codex-home', 'sessions', '2026', '10', '02')
  const cwd = join(root, 'project')
  mkdirSync(cwd)
  mkdirSync(claude, { recursive: true })
  mkdirSync(codex, { recursive: true })
  let bytes = 0
  const filler = 'synthetic text '.repeat(680)
  for (let i = 0; i < files; i++) {
    if (sustained && i % 25 === 0) {
      const { bavail, bsize } = statfsSync(root)
      if (freemem() < 2 * 2 ** 30 || bavail * bsize < 12 * 2 ** 30) throw Error('Insufficient headroom for sustained search test')
    }
    const id = '10000000-0000-4000-8000-' + String(i).padStart(12, '0')
    const line = (text: string): string => JSON.stringify(i % 2
      ? { type: 'response_item', timestamp, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }
      : { type: 'user', sessionId: id, cwd, timestamp, message: { role: 'user', content: [{ type: 'text', text }] } }) + '\n'
    const meta = i % 2 ? JSON.stringify({ type: 'session_meta', payload: { id, cwd, timestamp } }) + '\n' : ''
    const projection = oversized && i < 2 ? line('largemarker ' + 'x'.repeat(9 * 1024 * 1024)) : ''
    const body = meta + projection + (i === 0 ? line('x'.repeat(600 * 1024)) : '')
      + line(filler).repeat(sustained ? 559 : i === 1 ? 106 : 1)
      + line(i < 2 ? 'aftermarker' : 'fixture')
    writeFileSync(join(i % 2 ? codex : claude, id + '.jsonl'), body, { flag: 'wx' })
    bytes += Buffer.byteLength(body)
  }
  return bytes
}
