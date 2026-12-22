import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { NODE_EXECUTABLE } from '../helpers/node-child'
import { observeQuitPipes } from '../../e2e/helpers/quit-pipes'

// The grandchild only inherits the selected writer. It also has its own deadline
// if a test worker crashes before creating the release file.
const holder = `
  const fs = require('node:fs')
  const limit = Date.now() + 10000
  const timer = setInterval(() => {
    if (fs.existsSync(process.argv[1])) {
      fs.writeSync(Number(process.argv[2]), 'after parent exit')
      clearInterval(timer)
    } else if (Date.now() >= limit) clearInterval(timer)
  }, 20)
`
const launcher = `
  const nodeExecutable = ${JSON.stringify(NODE_EXECUTABLE)}
  const fd = Number(process.argv[1])
  if (fd) {
    const child = require('node:child_process').spawn(nodeExecutable, ['-e', process.argv[2], process.argv[3], String(fd)], {
      detached: process.platform === 'win32',
      stdio: ['ignore', fd === 1 ? 1 : 'ignore', fd === 2 ? 2 : 'ignore'], windowsHide: true
    })
    child.unref()
  }
  process.stdout.write('last result')
  process.stderr.write('x'.repeat(256 * 1024) + 'last diagnostic')
`

it.each([0, 1, 2])('distinguishes exit and EOF with inherited writer %i', async fd => {
  const dir = mkdtempSync(join(tmpdir(), 'oxe-quit-pipes-'))
  const release = join(dir, 'release')
  const child = spawn(NODE_EXECUTABLE, ['-e', launcher, String(fd), holder, release], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  })
  const probe = observeQuitPipes(child)
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  const closed = once(child, 'close')
  try {
    expect(await once(child, 'exit')).toEqual([0, null])
    await expect.poll(() => probe.snapshot().filter(p => p.eofMs === null).map(p => p.fd))
      .toEqual(fd ? [fd] : [])
    if (fd) expect(probe.snapshot().find(p => p.fd === fd)?.closedMs).toBeNull()
    writeFileSync(release, '')
    await closed
    expect(probe.snapshot().map(p => [p.fd, p.eofMs, p.closedMs])).toEqual([
      [1, expect.any(Number), expect.any(Number)], [2, expect.any(Number), expect.any(Number)]
    ])
    expect(stdout).toBe('last result' + (fd === 1 ? 'after parent exit' : ''))
    expect(stderr).toBe('x'.repeat(256 * 1024) + 'last diagnostic' + (fd === 2 ? 'after parent exit' : ''))
  } finally {
    if (!existsSync(release)) writeFileSync(release, '')
    probe.dispose()
    await closed
    rmSync(dir, { recursive: true, force: true })
  }
}, 20_000)
