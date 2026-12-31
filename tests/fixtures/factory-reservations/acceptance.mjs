import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const app = dirname(fileURLToPath(import.meta.url))
const data = await mkdtemp(join(tmpdir(), 'reserva-local-'))
const args = [
  '--permission', '--allow-fs-read=' + app, '--allow-fs-read=' + data, '--allow-fs-write=' + data,
  '--experimental-strip-types', join(app, 'cli.mjs')
]
async function command(input, file = 'stock.db') {
  const { stdout } = await run(process.execPath, [...args, join(data, file), JSON.stringify(input)], {
    cwd: data, timeout: 15000, maxBuffer: 8192, windowsHide: true, env: { SystemRoot: process.env.SystemRoot }
  })
  return JSON.parse(stdout)
}
const reserve = (key, id, qty) => ({ op: 'reserve', key, id, qty })
const cancel = (key, id) => ({ op: 'cancel', key, id })
const confirm = (key, id) => ({ op: 'confirm', key, id })
const status = { op: 'status' }
const same = assert.deepEqual
try {
  same(await command(status), { available: 3 })
  for (const bad of [null, [], {}, { ...status, qty: 1 }, reserve('a', 'b', 0), reserve('a', 'b', 1.5),
    reserve('a', 'b', '2'), reserve('a', 'b', -2), reserve('a', 'b', 2 ** 54), reserve('a', ' ', 1),
    reserve('k'.repeat(65), 'b', 1), { ...confirm('a', 'b'), qty: 1 }])
    same(await command(bad), { error: 'INVALID' })
  console.log('PASS validation and initial stock')
  const first = reserve('a', 'b', 2)
  same(await command(first), { state: 'reserved', available: 1 })
  same(await command(reserve('a', 'other', 2)), { error: 'CONFLICT' })
  same(await command(reserve('a', 'b', 3)), { error: 'CONFLICT' })
  same(await command(confirm('a', 'b')), { error: 'CONFLICT' })
  same(await command(confirm('q', 'unknown')), { error: 'UNKNOWN' })
  same(await command(reserve('s', 'tooMany', 2)), { error: 'SHORTAGE' })
  same(await command(cancel('z', 'b')), { state: 'cancelled', available: 3 })
  same(await command(reserve('s', 'tooMany', 2)), { error: 'SHORTAGE' })
  same(await command({ qty: 2, key: 'a', id: 'b', op: 'reserve' }), { state: 'reserved', available: 1 })
  same(await command(cancel('z2', 'b')), { error: 'CLOSED' })
  same(await command(reserve('copy', 'b', 1)), { error: 'EXISTS' })
  same(await command(status), { available: 3 })
  console.log('PASS cancellation, replay of success and failure after restart, conflict')
  const parallel = Array.from({ length: 4 }, () => command(reserve('same', 'shared', 2)))
  for (const result of await Promise.all(parallel)) same(result, { state: 'reserved', available: 1 })
  same(await command(confirm('final', 'shared')), { state: 'confirmed', available: 1 })
  same(await command(cancel('late', 'shared')), { error: 'CLOSED' })
  const race = await Promise.all(Array.from({ length: 6 }, (_, i) => command(reserve('k' + i, 'id' + i, 1))))
  same(race.filter(r => r.state), [{ state: 'reserved', available: 0 }])
  same(race.filter(r => r.error), Array(5).fill({ error: 'SHORTAGE' }))
  same(await command(status), { available: 0 })
  console.log('PASS confirmation, simultaneous duplicates, six buyers for one unit')
} finally {
  await rm(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
}
