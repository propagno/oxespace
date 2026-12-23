// Windows only. Supply two executable paths, a worktree with 40 edits, and a clean worktree.
import { spawn, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { connect } from 'node:net'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

assert.equal(process.platform, 'win32')
assert.equal(process.argv.length, 6, 'expected previous.exe candidate.exe dirtyRoot cleanRoot')
const [previous, candidate, root, clean] = process.argv.slice(2).map(path => resolve(path))
const results = new Map()
const cleanup = []
async function launch(bin, label) {
  const endpoint = '\\\\.\\pipe\\oxe-bench-' + randomUUID()
  const token = randomUUID()
  const child = spawn(bin, [], { windowsHide: true, stdio: 'ignore', env: {
    ...process.env, OXESPACE_PTY_DAEMON_ENDPOINT: endpoint,
    OXESPACE_PTY_DAEMON_TOKEN: token, OXESPACE_PTY_DAEMON_IDLE_MS: '60000'
  } })
  cleanup.push(() => child.kill())
  await once(child, 'spawn')
  await delay(750)
  const socket = connect(endpoint)
  cleanup.push(() => socket.destroy())
  await once(socket, 'connect')
  const pending = new Map()
  let id = 0
  createInterface({ input: socket }).on('line', line => {
    const response = JSON.parse(line)
    pending.get(response.id)?.(response)
    pending.delete(response.id)
  })
  function rpc(type, fields) {
    return new Promise((accept, reject) => {
      const key = ++id
      const timer = setTimeout(() => reject(Error(type + ' timed out')), 15000)
      pending.set(key, response => {
        clearTimeout(timer)
        if (response.ok) accept(response.result)
        else reject(Error(response.error))
      })
      socket.write(JSON.stringify({ id: key, type, ...fields }) + '\n')
    })
  }
  const hello = await rpc('hello', { protocolVersion: 1, token })
  console.log(label, 'checked', !!hello.checkedWorktreeDiff)
  return { rpc, label }
}
function record(key, start, i) {
  const duration = performance.now() - start
  if (i < 0) return
  if (!results.has(key)) results.set(key, [])
  results.get(key).push(duration)
}
try {
  const lanes = [await launch(previous, 'installed'), await launch(candidate, 'candidate')]
  for (let i = -2; i < 90; i++) {
    for (const { rpc, label } of lanes.reverse()) {
      const start = performance.now()
      const diff = rpc('worktreeDiffSummary', { root }).then(result => {
        record(label + '.diff', start, i)
        return result
      })
      const branch = rpc('gitBranch', { cwd: root }).then(() => record(label + '.branch', start, i))
      const [summary] = await Promise.all([diff, branch])
      assert.equal(summary.files.length, 40)
      if (label === 'candidate') assert.deepEqual([summary.additions, summary.deletions], [40, 0])
    }
    for (const [name, cwd] of [['dirty', root], ['clean', clean]]) {
      const pair = ['git', 'candidate']
      if (i % 2) pair.reverse()
      for (const label of pair) {
        const start = performance.now()
        if (label === 'git') execFileSync('git', ['--no-optional-locks', '-c', 'core.quotePath=false',
          'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=normal'], { cwd, windowsHide: true })
        else await lanes.find(lane => lane.label === label).rpc('gitStatus', { root: cwd })
        record(label + '.' + name, start, i)
      }
    }
  }
  for (const [key, values] of results) {
    const stats = sample => {
      sample.sort((a, b) => a - b)
      return [0.5, 0.95, 1].map(p => +sample[Math.ceil(p * sample.length) - 1].toFixed(2))
    }
    console.log(key, stats([...values]), [0, 30, 60].map(n => stats(values.slice(n, n + 30))))
  }
} finally {
  for (const stop of cleanup.reverse()) stop()
}
