import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const crate = join(root, 'native', 'oxe-chat-node')
const target = join(crate, 'target')
const name = process.platform === 'win32' ? 'oxe_chat_node.dll'
  : process.platform === 'darwin' ? 'liboxe_chat_node.dylib' : 'liboxe_chat_node.so'
const out = join(root, 'out', 'native')
execFileSync('cargo', ['build', '--release', '--locked', '--manifest-path', join(crate, 'Cargo.toml'), '--target-dir', target],
  { cwd: root, stdio: 'inherit' })
mkdirSync(out, { recursive: true })
copyFileSync(join(target, 'release', name), join(out, 'oxe-chat.node'))

// Exercise the distributed artifact without the application's TypeScript fallback.
const addon = createRequire(import.meta.url)(join(out, 'oxe-chat.node'))
assert.deepEqual(await addon.checkpointCounts([
  { before: 'ação\n🚀', after: 'ação\nA\nB' },
  { before: '', after: '' }
]), [{ additions: 2, deletions: 1 }, { additions: 0, deletions: 0 }])
assert.deepEqual(await addon.checkpointCounts([]), [])
assert.deepEqual(await addon.checkpointCounts([
  { before: 'abc\r\n', after: 'abc\n' },
  { before: 'x\n'.repeat(2001), after: '' }
]), [{ additions: 1, deletions: 1 }, { additions: 0, deletions: 2001 }])
assert.throws(() => addon.checkpointCounts(Array(65).fill({ before: '', after: '' })))
assert.throws(() => addon.checkpointCounts([{ before: '🚀'.repeat(524289), after: '' }]))
await assert.rejects(addon.checkpointCounts([{ before: '\n'.repeat(131072), after: '' }]))
