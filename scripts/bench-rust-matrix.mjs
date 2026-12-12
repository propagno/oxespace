// Windows, no Electron. node scripts/bench-rust-matrix.mjs previous.exe candidate.exe [90] [500,5000,50000] [0,1,40,301,1001]
// One JSON object per line. Cold means the first request to a new daemon, not a purged OS page cache.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { cpus, freemem, release, tmpdir, totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

const [old, next, runs = '90', counts = '500,5000,50000', edits = '0,1,40,301,1001'] = process.argv.slice(2)
assert(process.platform === 'win32' && old && next, 'Expected previous.exe candidate.exe on Windows')
const warm = Number(runs)
assert(Number.isInteger(warm) && warm > 0 && warm <= 900)
function selection(csv, allowed) {
  const list = [...new Set(csv.split(',').map(Number))].sort((a, b) => a - b)
  assert(list.every(n => allowed.includes(n)), 'Invalid matrix selection')
  return list
}
const sizes = selection(counts, [500, 5000, 50000])
const changes = selection(edits, [0, 1, 40, 301, 1001])
const bins = [resolve(old), resolve(next)]
const log = value => console.log(JSON.stringify(value))
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GIT_|OXESPACE_)/i.test(key)))
Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL', GIT_TERMINAL_PROMPT: '0' })
function git(cwd, ...args) {
  return execFileSync('git', ['--no-optional-locks', ...args], { cwd, windowsHide: true, env, encoding: 'utf8', maxBuffer: 16 << 20 })
}
log({ kind: 'environment', sha: git(process.cwd(), 'rev-parse', 'HEAD').trim(), git: git(process.cwd(), '--version').trim(),
  os: release(), cpu: cpus()[0].model, totalmem: totalmem(), binarySha256: bins.map(p => createHash('sha256').update(readFileSync(p)).digest('hex')),
  warm, sizes, changes, deadlineMs: 10000 })

// bench-rust-git.mjs is a standalone fixed-size benchmark. Use its authenticated pipe protocol
// with separate endpoints and a fresh daemon for every lane of every matrix cell.
async function launch(bin, label, cleanup) {
  const endpoint = '\\\\.\\pipe\\oxe-matrix-' + randomUUID(), token = randomUUID()
  const child = spawn(bin, [], { windowsHide: true, stdio: 'ignore', env: { ...env,
    OXESPACE_PTY_DAEMON_ENDPOINT: endpoint, OXESPACE_PTY_DAEMON_TOKEN: token, OXESPACE_PTY_DAEMON_IDLE_MS: '180000' } })
  await once(child, 'spawn')
  cleanup.push(() => { if (child.exitCode === null) child.kill() })
  let socket
  for (let i = 0; i < 100; i++) {
    socket = connect(endpoint)
    try { await once(socket, 'connect'); break } catch (err) {
      socket.destroy()
      if (i === 99 || child.exitCode !== null) throw err
      await delay(50)
    }
  }
  cleanup.push(() => socket.destroy())
  const pending = new Map()
  let serial = 0
  const fail = () => { for (const done of [...pending.values()]) done({ error: 'pipe closed' }) }
  socket.on('error', fail).on('close', fail)
  const lines = createInterface({ input: socket })
  lines.on('error', fail)
  lines.on('line', line => {
    try {
      const response = JSON.parse(line)
      pending.get(response.id)?.(response)
    } catch { fail() }
  })
  function rpc(type, args) {
    return new Promise((accept, reject) => {
      if (socket.destroyed) return reject(Error('pipe closed'))
      const id = ++serial
      const timeout = setTimeout(() => { pending.delete(id); reject(Error(type + ' timed out')) }, 10000)
      pending.set(id, msg => {
        clearTimeout(timeout)
        pending.delete(id)
        if (msg.ok) accept(msg.result)
        else reject(Error(String(msg.error)))
      })
      socket.write(JSON.stringify({ id, type, ...args }) + '\n')
    })
  }
  const hello = await rpc('hello', { protocolVersion: 1, token })
  if (label === 'candidate') assert.equal(hello.checkedWorktreeDiff, true, 'Candidate lacks checkedWorktreeDiff')
  return { label, rpc }
}

function name(i) { return 'f' + String(i).padStart(5, '0') + '.txt' }
function fixture(root, size) {
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'config', 'core.autocrlf', 'false')
  git(root, 'config', 'core.hooksPath', '.disabled-hooks')
  // One blob repeated across the tree; checkout uses native Git instead of 50k JS writes.
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: root, env, windowsHide: true, input: 'base\n', encoding: 'utf8' }).trim()
  const index = Array.from({ length: size }, (_, i) => '100644 ' + blob + '\t' + name(i) + '\n').join('')
  execFileSync('git', ['update-index', '--index-info'], { cwd: root, env, windowsHide: true, input: index })
  git(root, '-c', 'user.name=Matrix', '-c', 'user.email=matrix@example.invalid', 'commit', '-qm', 'fixture')
  git(root, 'checkout-index', '--all')
  git(root, 'update-index', '--refresh')
}
function reference(root, n) {
  const paths = git(root, 'diff', 'HEAD', '--numstat', '-z', '-M', '--').split('\0').filter(Boolean).map(line => {
    const [plus, minus, path] = line.split('\t')
    assert.equal(plus, '1'); assert.equal(minus, '0')
    return path
  })
  const added = git(root, 'ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean)
  assert.equal(paths.length + added.length, n)
  return [...paths, ...added].map((path, i) => ({ path, status: i < paths.length ? 'M' : 'A', additions: 1, deletions: 0, binary: false }))
}
function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  const [p50, p95, max] = [0.5, 0.95, 1].map(p => +sorted[Math.ceil(p * sorted.length) - 1].toFixed(3))
  return { p50, p95, max }
}
function summarize(values) {
  const blocks = []
  for (let i = 1; i < values.length; i += 30) blocks.push(stats(values.slice(i, i + 30)))
  return { cold: +values[0].toFixed(3), warm: stats(values.slice(1)), blocks }
}

async function measure(root, size, count) {
  const expected = reference(root, count)
  const cleanup = [], data = {}, mismatches = { installed: 0, candidate: 0, status: 0 }
  let unsupported = 0
  function record(key, start) { (data[key] ??= []).push(performance.now() - start) }
  try {
    const lanes = [await launch(bins[0], 'installed', cleanup), await launch(bins[1], 'candidate', cleanup)]
    const candidate = lanes[1]
    for (let i = 0; i <= warm; i++) {
      for (const { label, rpc } of lanes.reverse()) {
        const start = performance.now()
        const diff = rpc('worktreeDiffSummary', { root }).catch(error => {
          if (label !== 'candidate' || count <= 300 || !error.message.includes('diff file limit exceeded')) throw error
          unsupported++
          return null
        }).then(result => { record(label + '.diff', start); return result })
        const branch = rpc('gitBranch', { cwd: root }).then(result => { record(label + '.branch', start); return result })
        const [summary, info] = await Promise.all([diff, branch])
        assert.equal(info.branch, 'main')
        if (summary === null) continue
        if (summary.additions !== count || summary.deletions !== 0 || summary.files.length !== count ||
          summary.files.some((file, j) => Object.keys(expected[j]).some(key => file[key] !== expected[j][key]))) mismatches[label]++
      }
      let paths, status
      for (const lane of i % 2 ? ['native', 'git'] : ['git', 'native']) {
        const start = performance.now()
        if (lane === 'native') {
          status = await candidate.rpc('gitStatus', { root })
          record('candidate.status', start)
        } else {
          const result = git(root, 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=normal')
          record('git.status', start)
          paths = result.split('\0').filter(line => line && !line.startsWith('#')).map(line => line.split(' ').at(-1)).sort()
          assert.equal(paths.length, count)
        }
      }
      const reported = status.files.map(file => file.path).sort()
      if (reported.length !== paths.length || reported.some((path, j) => path !== paths[j])) mismatches.status++
    }
    const pass = mismatches.candidate === 0 && unsupported === (count > 300 ? warm + 1 : 0)
    log({ kind: 'cell', size, count, untracked: Math.max(0, count - size), warm, pass, unsupported, mismatches,
      freeBytes: freemem(), ms: Object.fromEntries(Object.entries(data).map(([key, values]) => [key, summarize(values)])) })
    if (!pass) process.exitCode = 1
  } finally {
    for (const stop of cleanup.reverse()) stop()
  }
}

for (const size of sizes) {
  const root = mkdtempSync(join(tmpdir(), 'oxe-git-matrix-'))
  try {
    fixture(root, size)
    let modified = 0
    for (const count of changes) {
      while (modified < count) {
        writeFileSync(join(root, name(modified)), modified < size ? 'base\nextra\n' : 'extra\n')
        modified++
      }
      try { await measure(root, size, count) } catch (err) {
        const message = String(err.message)
        const reason = message.includes('timed out') ? 'deadline' : message.includes('pipe closed') ? 'disconnect'
          : message.includes('checkedWorktreeDiff') ? 'capability' : err.code ?? 'rpc'
        log({ kind: 'error', size, count, reason })
        process.exitCode = 1
      }
    }
  } finally {
    if (existsSync(root)) rmSync(root, { recursive: true, maxRetries: 5, retryDelay: 200 })
  }
}
