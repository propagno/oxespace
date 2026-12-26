import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { once } from 'node:events'
import { unlinkSync, writeFileSync } from 'node:fs'
import { freemem } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { createInterface } from 'node:readline'
import { expect } from '@playwright/test'
import { syntheticPerfEnv } from './perf-profile'
import { exitSpans, startQuitObserver } from './quit-exits'
import { daemonQuit, daemonTiming, quitLines, type DaemonQuit } from './quit-lines'
import { observeQuitPipes } from './quit-pipes'

interface Ready { shells: number[]; pid: number; roles: Array<{ type: string; pid: number }> }

export async function controlRestore(profile: string, inspected: boolean) {
  expect(freemem()).toBeGreaterThanOrEqual(4 * 2 ** 30)
  const env = syntheticPerfEnv({
    ...process.env, TZ: 'UTC', OXESPACE_DISABLE_AUTO_UPDATE: '1', OXESPACE_DISABLE_SINGLE_INSTANCE: '1',
    OXESPACE_DB_PATH: join(profile, 'oxespace.sqlite3'), GIT_CEILING_DIRECTORIES: profile,
    OXESPACE_QUIT_TRACE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_LOCALE: 'en-US'
  })
  delete env.NODE_OPTIONS
  delete env.ELECTRON_RUN_AS_NODE
  const file = join(profile, 'close-control')
  const observer = startQuitObserver()
  const args = [join(process.cwd(), 'e2e', 'helpers', 'quit-control.cjs')]
  if (inspected) args.unshift('--inspect=127.0.0.1:0')
  const child = spawn(createRequire(import.meta.url)('electron') as string, args, { env })
  const pipes = observeQuitPipes(child)
  const timer = AbortSignal.timeout(85_000)
  const exited = once(child, 'exit', { signal: timer }).then(() => Date.now(), () => 0)
  const closed = once(child, 'close', { signal: timer }).then(() => Date.now(), () => 0)
  const timing = daemonTiming()
  let quitRequested = 0, jsExitMs: number | null = null
  let maxTimerGapMs = 0
  let sampling: ReturnType<typeof setInterval> | undefined
  let daemon: DaemonQuit = 'unobserved'
  child.stdout.on('data', quitLines(line => {
    timing.observe(line)
    daemon = daemonQuit(daemon, line)
  }))
  let socket: WebSocket | undefined
  let attached = false, disconnectRequested = false
  const stderr = createInterface({ input: child.stderr })
  stderr.on('line', line => {
    if (/^\[control-failed\] [a-z]+$/.test(line)) console.warn(line)
    const url = /^Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[\da-f-]+)$/i.exec(line)?.[1]
    if (inspected && url && !socket) {
      socket = new WebSocket(url)
      socket.onopen = () => socket?.send(JSON.stringify({ id: 1, method: 'Runtime.enable' }))
      socket.onmessage = event => {
        if (attached || typeof event.data !== 'string') return
        const reply = JSON.parse(event.data)
        if (reply.id === 1 && reply.result) attached = true
      }
      socket.onerror = () => { attached = false }
    }
    if (line.includes('Waiting for the debugger to disconnect')) {
      disconnectRequested = true
      socket?.close()
    }
  })
  let signalled = false
  const requestClose = () => {
    writeFileSync(file, '', { flag: 'wx' })
    signalled = true
  }
  try {
    const stdout = createInterface({ input: child.stdout })
    const ready = await new Promise<Ready>((resolve, reject) => {
      stdout.on('line', line => {
        if (line === '[control-js-exit]' && quitRequested) jsExitMs = Date.now() - quitRequested
        if (!line.startsWith('[control-ready] ')) return
        try { resolve(JSON.parse(line.slice(16))) } catch { reject(Error('Invalid control handshake')) }
      })
      void exited.then(() => reject(Error('Control failed before restoring the two workspaces')))
    })
    expect(attached && socket?.readyState === WebSocket.OPEN).toBe(inspected)
    expect(ready.roles.find(r => r.type === 'Browser')?.pid).toBe(child.pid)
    expect(ready.shells).toHaveLength(16)
    expect(new Set([...ready.shells, ready.pid]).size).toBe(17)
    const read = await observer.arm([...ready.roles, { type: 'PTY owner', pid: ready.pid },
      ...ready.shells.map(pid => ({ type: 'shell', pid }))])
    const freeMiB = Math.round(freemem() / 2 ** 20)
    observer.begin()
    let previous = performance.now()
    const sampleGap = () => {
      const now = performance.now()
      maxTimerGapMs = Math.max(maxTimerGapMs, Math.round(now - previous))
      previous = now
    }
    sampling = setInterval(sampleGap, 25)
    const start = Date.now()
    quitRequested = start
    requestClose()
    const exit = await exited
    sampleGap()
    clearInterval(sampling)
    const times = await read(start)
    const close = await closed
    const exitMs = exit - start
    const pipesMs = close - exit
    const result = { inspected, attached, disconnectRequested, freeMiB, exitMs, pipesMs, ...exitSpans(times),
      daemon, ...timing.result(), ...timing.spans(), jsExitMs, maxTimerGapMs, times, code: child.exitCode }
    console.log('[quit-control]', JSON.stringify(result))
    // Close normally and record survivors even if memory dipped during restore.
    expect(freeMiB).toBeGreaterThanOrEqual(3072)
    expect(exitMs).toBeGreaterThan(0)
    expect(exitMs).toBeLessThanOrEqual(2000)
    expect(child.exitCode).toBe(0)
    expect(pipesMs).toBeGreaterThanOrEqual(0)
    expect(pipesMs).toBeLessThanOrEqual(1000)
    expect(pipes.snapshot().every(p => p.eofMs !== null)).toBe(true)
    expect(times.every(t => t.ms !== null && t.ms >= 0)).toBe(true)
    expect(disconnectRequested).toBe(inspected)
    expect(daemon).toBe('confirmed')
    for (const span of Object.values(timing.result())) {
      expect(span).not.toBeNull()
      expect(span!).toBeLessThanOrEqual(800)
    }
  } finally {
    socket?.close()
    clearInterval(sampling)
    observer.dispose()
    pipes.dispose()
    if (child.exitCode === null && child.signalCode === null) {
      if (!signalled) requestClose()
      await Promise.race([exited, pause(10_000, undefined, { ref: false })])
      if (child.exitCode === null && child.signalCode === null) {
        child.kill()
        await closed
      }
    }
    if (signalled) unlinkSync(file)
  }
}
