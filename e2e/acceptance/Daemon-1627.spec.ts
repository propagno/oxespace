import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { freemem } from 'node:os'

test('Release native PTY shutdown with twenty sets of sixteen shells', () => {
  test.setTimeout(240_000)
  expect(freemem()/2**20).toBeGreaterThan(4300)
  execFileSync(process.execPath, ['scripts/test-electron.mjs', '--maxWorkers=1', '--reporter=verbose', 'tests/bench/daemon-quit-cycles.test.ts'], {
    timeout: 225_000,
    windowsHide: true,
    stdio: 'inherit',
    env: {
      ...process.env, OXE_DAEMON_QUIT_CYCLES: '1', OXESPACE_REQUIRE_RUST_DAEMON: '1',
      OXESPACE_RUST_PTY_DAEMON: resolve('out/native', process.platform === 'win32' ? 'oxe-pty-daemon.exe' : 'oxe-pty-daemon')
    }
  })
})
