// @vitest-environment node
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseWindowExit } from '../../e2e/helpers/quit-window'
import { exitSpans } from '../../e2e/helpers/quit-exits'
import { daemonQuit, daemonTiming, quitLines, type DaemonQuit } from '../../e2e/helpers/quit-lines'
import { quitStepDetail } from '../../electron/main/quit-shutdown'
import { quitMark } from '../../electron/main/quit-marks'
import { DaemonPtyClient } from '../../electron/main/services/terminal/daemon-pty'
import { drainTerminalProcesses } from '../../electron/main/services/terminal/lifecycle-helpers'
import type { DaemonPtyModule } from '../../electron/main/services/terminal/daemon-pty-module'
import { PtyExitDrain } from '../../electron/main/services/terminal/quit-drain'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function capture() {
  const lines: Array<Record<string, unknown>> = []
  vi.spyOn(console, 'info').mockImplementation(line => lines.push(JSON.parse(line.slice('[quit] '.length))))
  return lines
}

describe('bounded quit diagnostics', () => {
  it('does not log by default and reports only validated Rust durations on opt-in', () => {
    vi.stubEnv('OXESPACE_QUIT_TRACE', undefined)
    const lines = capture()
    quitMark('request')
    expect(lines).toEqual([])
    vi.stubEnv('OXESPACE_QUIT_TRACE', '1')
    quitMark('daemon-reply', { stopMs: 5, releaseMs: 11, token: 'private' })
    for (const value of [-1, 1.5, 'secret', Infinity, NaN, null]) {
      quitMark('daemon-reply', { stopMs: 1, releaseMs: value })
    }
    const mark = { phase: 'daemon-reply', atMs: expect.any(Number) }
    expect(lines.shift()).toEqual({ ...mark, stopMs: 5, releaseMs: 11 })
    expect(lines).toEqual(Array(6).fill(mark))
  })

  it('cannot break quit even if stdout is already closed', () => {
    vi.stubEnv('OXESPACE_QUIT_TRACE', '1')
    vi.spyOn(console, 'info').mockImplementation(() => { throw Error('closed') })
    expect(() => quitMark('sequence-end')).not.toThrow()
  })

  it('waits for the local native callback in a mixed drain and reports a failed RPC separately', async () => {
    vi.useFakeTimers()
    const drain: Parameters<typeof drainTerminalProcesses>[0] = new PtyExitDrain()
    type Pty = Parameters<typeof drain.track>[0]
    const proxy = { pid: 101 } as Pty, local = { pid: 102 } as Pty
    drain.track(proxy)
    drain.track(local)
    const probe = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(Error(), { code: 'ESRCH' }) })
    const daemon = {
      owns: (pty: Pty) => pty === proxy,
      shutdown: async () => { throw Error('private transport detail') }
    } as unknown as DaemonPtyModule
    const forceKill = vi.fn()
    const result = drainTerminalProcesses(drain, daemon, 'win32', { forceKill })
    await vi.advanceTimersByTimeAsync(300)
    expect(probe.mock.calls).toEqual([[101, 0]])
    expect(drain.size).toBe(1)
    expect(forceKill.mock.calls).toEqual([[local]])
    drain.settle(local)
    expect(quitStepDetail(await result)).toBe('2 exited, 0 pending, daemon error')
  })

  it.each([
    ['win32', 16, 16, undefined, 900, true],
    ['win32', 16, 16, undefined, 1100, false],
    ['win32', 16, 15, undefined, 900, false],
    ['win32', 15, 15, undefined, 900, false],
    ['win32', 16, 16, 800, 900, false],
    ['linux', 16, 16, undefined, 900, false]
  ] as const)('bounds the post-drain RPC on %s with %i shells, %i exits, deadline %s and reply %i', async (os, count, exited, deadlineMs, replyMs, ok) => {
    vi.useFakeTimers()
    vi.stubEnv('OXESPACE_QUIT_TRACE', '1')
    const lines = capture()
    const drain: Parameters<typeof drainTerminalProcesses>[0] = new PtyExitDrain()
    const shells = Array.from({ length: count }, (_, pid) => ({ pid }) as Parameters<typeof drain.track>[0])
    shells.forEach(pty => drain.track(pty))
    const shutdown = vi.fn(() => new Promise<void>(resolve => setTimeout(resolve, replyMs)))
    const daemon = { shutdown, dispose: vi.fn() } as unknown as DaemonPtyModule
    const stop = drainTerminalProcesses(drain, daemon, os, { deadlineMs, forceKill: vi.fn(), warn: vi.fn() })
    shells.slice(0, exited).forEach(pty => drain.settle(pty))
    const tail = count === 16 && count === exited && os === 'win32' && !deadlineMs
    await vi.advanceTimersByTimeAsync(800)
    expect(lines.some(line => line.phase === 'daemon-tail')).toBe(tail)
    expect(daemon.dispose).toHaveBeenCalledTimes(tail ? 0 : 1)
    await vi.advanceTimersByTimeAsync(200)
    const result = await stop
    expect(result.pending).toBe(count - exited)
    expect(Boolean(result.daemonTimeout)).toBe(!ok)
    expect(shutdown).toHaveBeenCalledOnce()
    expect(daemon.dispose).toHaveBeenCalledTimes(ok ? 0 : 1)
  })

  it('separates an expired local deadline from receipt of a daemon reply', async () => {
    vi.stubEnv('OXESPACE_QUIT_TRACE', '1')
    vi.useFakeTimers()
    const lines = capture()
    const daemon = { shutdown: () => new Promise(() => {}), dispose: vi.fn() } as unknown as DaemonPtyModule
    const stop = drainTerminalProcesses(new PtyExitDrain(), daemon, 'win32', { graceMs: 0, deadlineMs: 80 })
    await vi.advanceTimersByTimeAsync(80)
    expect(await stop).toMatchObject({ daemonTimeout: true, pending: 0 })
    expect(lines.map(line => line.phase)).toEqual(['terminal-start', 'shell-drain', 'daemon-timeout', 'terminal-end'])
    expect(daemon.dispose).toHaveBeenCalledOnce()
  })

  it.each([undefined, { stopMs: 4, releaseMs: 90 }])('keeps the client result stable for timing %j', async shutdownTiming => {
    vi.stubEnv('OXESPACE_QUIT_TRACE', '1')
    const lines = capture()
    const client = new DaemonPtyClient({ endpoint: '/tmp/unused.sock', platform: 'linux', token: 'private' })
    const transport = client as unknown as { socket: EventEmitter; onData(chunk: string): void }
    const socket = new EventEmitter()
    transport.socket = Object.assign(socket, {
      write(line: string) {
        const { id } = JSON.parse(line)
        queueMicrotask(() => transport.onData(JSON.stringify({ id, ok: true, result: { terminated: 4, shutdownTiming } }) + '\n'))
        return true
      },
      end() { socket.emit('close') },
      destroy() {}
    })
    expect(await client.shutdown()).toEqual({ terminated: 4 })
    expect(lines.map(line => line.phase)).toEqual(['daemon-request', 'daemon-reply', 'daemon-detached'])
    expect(lines[1]).toEqual({ phase: 'daemon-reply', atMs: expect.any(Number), ...shutdownTiming })
  })

  it('preserves a rejected shutdown and never logs its error message', async () => {
    vi.stubEnv('OXESPACE_QUIT_TRACE', '1')
    const lines = capture()
    const client = new DaemonPtyClient({ endpoint: '/tmp/unused.sock', platform: 'linux', token: 'private' })
    await expect(client.shutdown()).rejects.toThrow('not connected')
    expect(lines.map(line => line.phase)).toEqual(['daemon-request', 'daemon-error', 'daemon-detached'])
    expect(JSON.stringify(lines)).not.toContain('private')
  })

  it.each([
    ['request reply detached', 'confirmed'],
    ['request timeout error detached', 'timeout'],
    ['request reply timeout detached', 'timeout'],
    ['request error detached', 'error'],
    ['request detached', 'incomplete'],
    ['request reply reply detached', 'incomplete'],
    ['reply detached', 'incomplete'],
    ['request', 'requested'],
    ['request reply', 'replied'],
    ['', 'unobserved']
  ])('classifies shutdown evidence for "%s" as %s', (events, expected) => {
    let state: DaemonQuit = 'unobserved'
    const write = quitLines(line => { state = daemonQuit(state, line) })
    for (const phase of events.split(' ').filter(Boolean)) {
      write(Buffer.from('[quit] {"phase":"daemon-'))
      write(Buffer.from(phase + '"}\r\n[quit] {broken\n[quit] process exit\n'))
    }
    expect(state).toBe(expected)
  })

  it('keeps the elapsed RPC budget even if a late timer never reported a timeout', () => {
    const times = daemonTiming()
    for (const [phase, atMs] of [['request', 10], ['reply', -1], ['detached', 8]]) {
      times.observe('[quit] ' + JSON.stringify({ phase: 'daemon-' + phase, atMs }))
    }
    expect(times.result()).toEqual({ ackMs: null, detachedMs: null })
    times.observe('[quit] {"phase":"daemon-reply","atMs":824}')
    times.observe('[quit] {"phase":"daemon-detached","atMs":825}')
    expect(times.result()).toEqual({ ackMs: 814, detachedMs: 815 })
  })

  it('separates the shell drain from a later daemon timeout without inventing a reply', () => {
    const times = daemonTiming()
    for (const [phase, atMs] of [['probe', 14795], ['accepted', 14821], ['daemon-request', 14859],
      ['shell-drain', 15169], ['daemon-timeout', 15669], ['sequence-end', 15672]]) {
      times.observe('[quit] ' + JSON.stringify({ phase, atMs }))
    }
    expect(times.spans()).toEqual({
      acceptMs: 26, windowMs: null, drainMs: 310, timeoutMs: 810,
      afterDrainToReplyMs: null, afterDrainToTimeoutMs: 500, sequenceEndMs: 877
    })
    expect(times.result()).toEqual({ ackMs: null, detachedMs: null })
  })

  it('separates native window approval from the drain without counting a repeated close', () => {
    const timing = daemonTiming()
    for (const [phase, atMs] of [['window-request', 4], ['guard-proceed', 34], ['window-request', 35],
      ['window-closed', 44], ['accepted', 45], ['daemon-request', 47], ['shell-drain', 400],
      ['daemon-reply', 460], ['sequence-end', 490]]) {
      timing.observe('[quit] ' + JSON.stringify({ phase, atMs }))
    }
    expect(timing.windowSpans()).toEqual({
      guardMs: 30, windowMs: 10, toAcceptedMs: 41, toDaemonMs: 2,
      drainMs: 353, afterReplyMs: 30, acceptedToEndMs: 445
    })
    expect(timing.spans().acceptMs).toBeNull()
  })

  it('keeps the OS deadline separate from missing or reversed process exit timestamps', () => {
    const result = { elapsedMs: 2600, alive: 17, left: 0, times: [
      { role: 'shell', ms: null }, { role: 'PTY owner', ms: 700 }, { role: 'Browser', ms: 2500 },
      { role: 'GPU', ms: 2540, command: 'private' }
    ] }
    const observation = parseWindowExit(JSON.stringify(result))
    expect(observation).toMatchObject({ elapsedMs: 2600, lastShellMs: null, ownerToBrowserMs: 1800, gpuToBrowserMs: null })
    expect(JSON.stringify(observation)).not.toContain('private')
    const withGap = (clockGapMs: number) => parseWindowExit(JSON.stringify({ ...result, clockGapMs }))
    expect(withGap(24).ownerToBrowserMs).toBe(1800)
    expect(withGap(25)).toMatchObject({ clockGapMs: 25, ownerToBrowserMs: null, elapsedMs: 2600 })
    expect(() => withGap(-1)).toThrow()
    for (const invalid of [{ elapsedMs: -1 }, { left: '0' }, { times: [{ role: 'unknown', ms: 1 }] },
      { times: [{ role: 'Browser', ms: -1 }] }]) {
      expect(() => parseWindowExit(JSON.stringify({ ...result, ...invalid }))).toThrow()
    }
  })

  it('preserves a timed-out observation without inventing exits or exposing raw identifiers', () => {
    const partial = { elapsedMs: 20008, timedOut: true, alive: 17, left: 17, clockGapMs: 30, times: [
      { role: 'Browser', ms: null, cpuMs: 65, pid: 123 },
      { role: 'GPU', ms: 1800, cpuMs: -5 },
      { role: 'Renderer', ms: null, cpuMs: 'private' },
      { role: 'PTY owner', ms: null, cpuMs: 0 }
    ] }
    const result = parseWindowExit(JSON.stringify(partial))
    expect(result).toMatchObject({ elapsedMs: 20008, left: 17, timedOut: true, jsToBrowserMs: null })
    expect(result.times).toEqual([
      { role: 'Browser', ms: null, cpuMs: 65 }, { role: 'GPU', ms: null },
      { role: 'Renderer', ms: null }, { role: 'PTY owner', ms: null, cpuMs: 0 }
    ])
    expect(() => parseWindowExit(JSON.stringify({ ...partial, timedOut: 'false' }))).toThrow()
  })

  it('records only recognized shutdown phases while waiting for a close decision', () => {
    const timing = daemonTiming()
    expect(timing.lastPhase()).toBe('unobserved')
    timing.observe('[quit] {"phase":"window-request","atMs":1}')
    timing.observe('[quit] {"phase":"guard-hold","atMs":12}')
    timing.observe('[quit] {"phase":"private","atMs":13}')
    expect(timing.lastPhase()).toBe('guard-hold')
    timing.observe('[quit] {"phase":"guard-cancel","atMs":15}')
    expect(timing.lastPhase()).toBe('guard-cancel')
    timing.observe('[quit] {"phase":"window-request","atMs":25}')
    expect(timing.lastPhase()).toBe('window-request')
  })

  it('distinguishes renderer exit and observer wakeup without discounting the deadline', () => {
    const times = [{ role: 'Renderer', ms: 1100 }, { role: 'Renderer', ms: 1430 }, { role: 'Browser', ms: 1950 }]
    const os = { epochMs: 1000, elapsedMs: 2101, wallMs: 2105, clockGapMs: 4, alive: 17, left: 0, times }
    const report = (patch: Partial<typeof os>) => parseWindowExit(JSON.stringify({ ...os, ...patch }), 1900)
    expect(report({})).toMatchObject({
      elapsedMs: 2101, browserToObservationMs: 155, jsToRendererMs: 530, rendererToBrowserMs: 520
    })
    for (const patch of [{ wallMs: 2106 }, { wallMs: 2126, clockGapMs: 25 }, { times: times.slice(0, 2) },
      { times: [...times, times[2]] }, { times: [{ role: 'Browser', ms: 2110 }] }]) {
      expect(report(patch).browserToObservationMs).toBeNull()
    }
    expect(exitSpans([...times, { role: 'Renderer', ms: null }], 900))
      .toMatchObject({ jsToRendererMs: null, rendererToBrowserMs: null })
  })

  it('uses epoch timestamps to isolate the native tail after JavaScript exits', () => {
    const samples = [{ role: 'Utility', ms: 860 }, { role: 'GPU', ms: 2725 }, { role: 'Browser', ms: 2801 }]
    expect(exitSpans(samples, 880)).toMatchObject({
      jsExitMs: 880, jsToBrowserMs: 1921, jsToUtilityMs: null, jsToGpuMs: 1845, gpuToBrowserMs: 76
    })
    expect(exitSpans(samples, null)).toMatchObject({ jsToBrowserMs: null, jsToGpuMs: null })
    expect(exitSpans(samples.slice(2), 880)).toMatchObject({ jsToGpuMs: null, gpuToBrowserMs: null })
  })

  it('separates the last shell, daemon and Chromium exits without mixing clocks', () => {
    const samples = [{ role: 'shell', ms: 422 }, { role: 'shell', ms: 222 },
      { role: 'PTY owner', ms: 967 }, { role: 'Browser', ms: 2801 }, { role: 'launcher', ms: 2925 }]
    expect(exitSpans(samples)).toEqual({
      lastShellMs: 422, lastShellToOwnerMs: 545, ownerToBrowserMs: 1834, browserToLauncherMs: 124
    })
    expect(exitSpans(samples.slice(3))).toEqual({
      lastShellMs: null, lastShellToOwnerMs: null, ownerToBrowserMs: null, browserToLauncherMs: 124
    })
    expect(exitSpans([...samples, { role: 'shell', ms: null }, { role: 'PTY owner', ms: 3011 }]))
      .toMatchObject({ lastShellMs: null, lastShellToOwnerMs: null, ownerToBrowserMs: null })
  })

  it('reassembles fragmented records and recovers after oversized output', () => {
    const lines: string[] = []
    const write = quitLines(line => lines.push(line))
    write(Buffer.from('ignore\r\n[qu'))
    write(Buffer.from('it] a\r'))
    write(Buffer.from('\n[quit] b\n[quit] ' + 'x'.repeat(4096)))
    write(Buffer.from('[quit] ignored\n[quit] c\n'))
    expect(lines).toEqual(['[quit] a', '[quit] b', '[quit] c'])
  })
})

it('only includes complete native timing pairs from an observed daemon reply', () => {
  for (const releaseMs of [0, -1, 1.2, undefined]) {
    const timing = daemonTiming()
    timing.observe('[quit] {"phase":"daemon-request","atMs":5}')
    timing.observe('[quit] ' + JSON.stringify({ phase: 'daemon-reply', atMs: 15, stopMs: 7, releaseMs }))
    if (releaseMs === 0) expect(timing.windowSpans()).toMatchObject({ stopMs: 7, releaseMs: 0 })
    else expect(timing.windowSpans()).not.toHaveProperty('stopMs')
    expect(timing.result().ackMs).toBe(10)
  }
})

it('correlates native exits with the JS exit hook only when both clocks agree', () => {
  const os = { epochMs: 1000, elapsedMs: 900, alive: 17, left: 0, clockGapMs: 0,
    times: [{ role: 'Browser', ms: 870 }, { role: 'GPU', ms: 800 }] }
  const timing = daemonTiming()
  for (const [phase, atMs, epochMs] of [['accepted', 110, 1010], ['sequence-end', 500],
    ['will-quit', 510], ['app-quit', 520], ['process-exit', 600, 1500]]) {
    timing.observe('[quit] ' + JSON.stringify({ phase, atMs, epochMs }))
  }
  expect(timing.windowSpans()).toMatchObject({ endToWillQuitMs: 10, willQuitToAppQuitMs: 10, appQuitToExitMs: 80 })
  const report = parseWindowExit(JSON.stringify(os), timing.exitEpoch())
  expect(report).toMatchObject({ jsExitMs: 500, jsToGpuMs: 300, jsToBrowserMs: 370 })
  expect(report).not.toHaveProperty('epochMs')
  for (const clockGapMs of [undefined, 25]) {
    expect(parseWindowExit(JSON.stringify({ ...os, clockGapMs }), 1500).jsExitMs).toBeNull()
  }
  for (const stamp of [undefined, NaN, 999, 1950]) {
    expect(parseWindowExit(JSON.stringify(os), stamp).jsExitMs).toBeNull()
  }
})

it('rejects an exit stamp without consent or after clock drift', () => {
  for (const epochMs of [undefined, 500, 700, 925, 975]) {
    const timing = daemonTiming()
    timing.observe('[quit] ' + JSON.stringify({ phase: 'accepted', atMs: 100, epochMs }))
    timing.observe('[quit] {"phase":"process-exit","atMs":150,"epochMs":1000}')
    expect(timing.exitEpoch()).toBeUndefined()
  }
})
