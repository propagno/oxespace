import { win32 } from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import { NODE_EXECUTABLE } from './helpers/node-child'
import { DaemonPtyClient, getActivePtyDaemonClient, setActivePtyDaemonClient } from '../electron/main/services/terminal/daemon-pty'
import { MAX_PLAN_PIDS, descendantsFromPs, endRunningHelpers, killProcessTree, planPosixKill, runHelper, terminatePty, type ProcessTreeDeps } from '../electron/main/utils/process-tree'

/** A fake process table: `alive` holds pids and `-pgid` groups; signals remove them per the rules given. */
function fakeOs(platform: NodeJS.Platform, alive: Set<number>, ps = '', ignoresTerm = new Set<number>()) {
  const calls: Array<[number, NodeJS.Signals | 0]> = []
  const runs: Array<[string, string[]]> = []
  const deps: Partial<ProcessTreeDeps> = {
    platform,
    graceMs: 120,
    run: async (file, args) => { runs.push([file, args]); return file === '/bin/ps' ? ps : '' },
    kill: (pid, signal) => {
      calls.push([pid, signal])
      if (!alive.has(pid)) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
      if (signal === 'SIGKILL' || (signal === 'SIGTERM' && !ignoresTerm.has(pid))) alive.delete(pid)
    }
  }
  return { deps, calls, runs }
}

/*
 * The fake trees here have pids no real process can have: odd (a Windows pid is always a multiple of 4) and above
 * Linux's pid_max (4,194,304) and macOS's 99,999. killProcessTree refuses this process's real pid and parent, so a fake
 * pid equal to the vitest worker's ended nothing: the POSIX PTY test's 900 read no ps on a Windows worker that had
 * pid 900 (job 141547987828), as a fake 1100 once did below (FL-16).
 */
describe('process tree cleanup (BE-M-08)', () => {
  test.each(['linux', 'darwin'] as const)('quit shares ps on %s and checks fresh groups before escalation', async platform => {
    const roots = Array.from({ length: 16 }, (_, i) => 4200001 + 2 * i)
    const os = fakeOs(platform, new Set(roots), '', new Set(roots))
    const table = (changed: boolean) => roots.map(pid =>
      [pid, 1, changed && pid === roots[0] ? 999 : 888].join(' ')).join('\n') + '\n'
    const run = vi.fn().mockResolvedValueOnce(table(false)).mockResolvedValueOnce(table(true))
    await Promise.all(roots.map(pid => killProcessTree(pid, { ...os.deps, run, graceMs: 0, batchPosixQuit: true })))
    expect(run).toHaveBeenCalledTimes(2)
    expect(os.calls.filter(([, sig]) => sig === 'SIGKILL').map(([pid]) => pid)).toEqual(roots.slice(1))
  })

  test('Windows quit batches only eligible roots and releases each console after the walk', async () => {
    const os = fakeOs('win32', new Set())
    const deps = { ...os.deps, batchWindowsQuit: true }
    const kill = vi.fn()
    const stopped = [4200001, 4200003].map(pid => terminatePty({ pid, kill }, deps))
    stopped.push(...[4, process.pid, process.ppid, 4200001].map(pid => killProcessTree(pid, deps)))
    expect(kill).not.toHaveBeenCalled()
    await Promise.all(stopped)
    expect(os.runs).toHaveLength(1)
    expect(os.runs[0][1]).toEqual(['/pid', '4200001', '/pid', '4200003', '/T', '/F'])
    expect(kill).toHaveBeenCalledTimes(2)
    await killProcessTree(4200005, deps)
    expect(os.runs[1][1]).toEqual(['/pid', '4200005', '/T', '/F'])
  })

  test('a POSIX child that exits during ps cannot authorize signalling a recycled root or its new children', async () => {
    const root = 4200001
    const alive = new Set([root, root + 1])
    const os = fakeOs('linux', alive)
    let current = true
    const run = async () => {
      current = false
      return '4200001 9000 8000\n4200002 4200001 8000\n'
    }
    await killProcessTree(root, { ...os.deps, self: { pid: 9000, ppid: 8000 }, isCurrentChild: () => current, run })
    expect(os.calls).toHaveLength(0)
    await killProcessTree(root, { ...os.deps, self: { pid: 9001, ppid: 8000 }, isCurrentChild: () => true, run })
    expect(os.calls).toHaveLength(0)
  })

  test('reads descendants from ps output, across job groups, closest first', () => {
    const ps = ' 1 0 1\n 100 1 100\n 101 100 100\n 102 101 102\n 103 101 102\n 200 1 200\n 104 102 102\n garbage\n'
    expect(descendantsFromPs(ps, 100)).toEqual([101, 102, 103, 104])
    expect(descendantsFromPs(ps, 999)).toEqual([])
  })

  test('POSIX: SIGTERM to the group and every descendant, then SIGKILL to what ignored it', async () => {
    // 4200001 leads the group; 4200005 runs in a job group of its own and ignores SIGTERM.
    const alive = new Set([4200001, -4200001, 4200003, 4200005])
    const os = fakeOs('linux', alive, '4200001 1 4200001\n4200003 4200001 4200001\n4200005 4200003 4200005\n', new Set([4200005]))
    await killProcessTree(4200001, os.deps)
    expect(alive.size).toBe(0)
    expect(os.calls).toContainEqual([-4200001, 'SIGTERM'])
    expect(os.calls).toContainEqual([4200005, 'SIGTERM'])
    expect(os.calls).toContainEqual([4200005, 'SIGKILL'])
    // A second snapshot before SIGKILL, since something survived SIGTERM.
    expect(os.runs).toEqual([['/bin/ps', ['-A', '-o', 'pid=,ppid=,pgid=']], ['/bin/ps', ['-A', '-o', 'pid=,ppid=,pgid=']]])
  })

  test('POSIX: SIGKILL goes only to what a fresh ps still lists with its first group', async () => {
    // 4200003 and 4200005 ignore SIGTERM. By the SIGKILL, the root is gone, 4200005 was reparented to init (same group), and
    // 4200003's pid shows up in another group: a reused pid, never signalled again.
    const alive = new Set([4200001, -4200001, 4200003, 4200005])
    const snapshots = ['4200001 1 4200001\n4200003 4200001 4200001\n4200005 4200003 4200005\n', '4200003 1 5555\n4200005 1 4200005\n']
    const os = fakeOs('linux', alive, '', new Set([4200003, 4200005]))
    os.deps.run = async (file, args) => { os.runs.push([file, args]); return snapshots.shift() ?? '' }
    await killProcessTree(4200001, os.deps)
    const killed = os.calls.filter(([, signal]) => signal === 'SIGKILL').map(([pid]) => pid)
    expect(killed).toEqual([4200005])
    expect(os.runs).toHaveLength(2)
  })

  test('POSIX: settles early when everything left on SIGTERM, without SIGKILL', async () => {
    const alive = new Set([4200007, -4200007, 4200009])
    const os = fakeOs('darwin', alive, '4200007 1 4200007\n4200009 4200007 4200007\n')
    const started = Date.now()
    await killProcessTree(4200007, os.deps)
    expect(Date.now() - started).toBeLessThan(110)
    expect(os.calls.some(([, signal]) => signal === 'SIGKILL')).toBe(false)
  })

  test('POSIX: a failing ps still ends the root, but never signals a group it could not verify', async () => {
    const alive = new Set([4200011, -4200011])
    const os = fakeOs('linux', alive, '')
    await killProcessTree(4200011, os.deps)
    expect(alive.has(4200011)).toBe(false)
    expect(os.calls.some(([pid]) => pid < 0)).toBe(false)
  })

  test.runIf(process.platform === 'win32').each([{ graceMs: 120 }, { graceMs: 150, batchWindowsQuit: true }])('Windows quit uses the daemon before the OS fallback with %j', async options => {
    const previous = getActivePtyDaemonClient()
    const client = new DaemonPtyClient({ endpoint: String.raw`\\.\pipe\oxe-quit-test`, platform: 'win32', token: '' })
    vi.spyOn(client, 'connected', 'get').mockReturnValue(true)
    const terminate = vi.spyOn(client, 'killProcessTree').mockResolvedValue({ terminated: true })
    try {
      setActivePtyDaemonClient(client)
      await killProcessTree(4200013, options)
      expect(terminate).toHaveBeenCalledExactlyOnceWith(4200013)
      const os = fakeOs('win32', new Set())
      await killProcessTree(4200013, os.deps)
      expect(terminate).toHaveBeenCalledOnce()
      expect(os.runs).toHaveLength(1)
    } finally {
      setActivePtyDaemonClient(previous)
    }
  })

  test('Windows: the parent of this process and pid 4 (System) are refused before taskkill', async () => {
    const os = fakeOs('win32', new Set())
    os.deps.self = { pid: 4200023, ppid: 4200021 }
    await killProcessTree(4200021, os.deps)
    await killProcessTree(4, os.deps)
    await killProcessTree(process.ppid, os.deps)
    expect(os.runs).toEqual([])
    await killProcessTree(4200027, os.deps)
    expect(os.runs).toHaveLength(1)
  })

  test('Windows: one taskkill /T /F on the root, by its absolute System32 path', async () => {
    const os = fakeOs('win32', new Set())
    await killProcessTree(4200013, os.deps)
    const taskkill = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe')
    expect(os.runs).toEqual([[taskkill, ['/pid', '4200013', '/T', '/F']]])
    expect(os.calls).toEqual([])
  })

  test('a helper still running when the app exits is ended, so it cannot hold the stdio of the app after the exit', async () => {
    // A real child, as taskkill is on quit: it would run 20 s; ending the helpers releases it at once.
    const running = runHelper(NODE_EXECUTABLE, ['-e', 'setTimeout(() => undefined, 20000)'], 30_000)
    await new Promise(resolve => setTimeout(resolve, 200))
    const started = Date.now()
    expect(endRunningHelpers()).toBe(1)
    await expect(running).resolves.toBe('')
    expect(Date.now() - started).toBeLessThan(5_000)
    // Nothing is left to end, and a helper that finished by itself is no longer tracked.
    expect(endRunningHelpers()).toBe(0)
    await expect(runHelper(NODE_EXECUTABLE, ['-e', 'process.stdout.write("done")'], 30_000)).resolves.toBe('done')
    expect(endRunningHelpers()).toBe(0)
  }, 15_000)

  test('idempotent: concurrent calls share one kill; invalid pids and our own pid are ignored', async () => {
    const os = fakeOs('win32', new Set())
    await Promise.all([killProcessTree(4200015, os.deps), killProcessTree(4200015, os.deps)])
    expect(os.runs).toHaveLength(1)
    await killProcessTree(undefined, os.deps)
    await killProcessTree(0, os.deps)
    await killProcessTree(-5, os.deps)
    await killProcessTree(process.pid, os.deps)
    expect(os.runs).toHaveLength(1)
  })

  test('never throws, even when every primitive does', async () => {
    const deps: Partial<ProcessTreeDeps> = {
      platform: 'linux', graceMs: 10,
      run: async () => { throw new Error('no ps') },
      kill: () => { throw new Error('boom') }
    }
    await expect(killProcessTree(4200017, deps)).resolves.toBeUndefined()
    await expect(terminatePty({ pid: 4200019, kill: () => { throw new Error('gone') } }, deps)).resolves.toBeUndefined()
    await expect(terminatePty(null, deps)).resolves.toBeUndefined()
  })

  test('Windows PTY: the tree goes before the pseudo console is released', async () => {
    const order: string[] = []
    const deps: Partial<ProcessTreeDeps> = {
      platform: 'win32',
      run: async (file) => { order.push(file); return '' },
      kill: () => {}
    }
    const pty = { pid: 4200021, kill: vi.fn(() => { order.push('pty.kill') }) }
    const done = terminatePty(pty, deps)
    expect(pty.kill).not.toHaveBeenCalled()
    await done
    expect(order).toEqual([expect.stringMatching(/[\\/]System32[\\/]taskkill\.exe$/i), 'pty.kill'])
  })

  test('POSIX PTY: the tree (its ps snapshot included) goes before the PTY is released', async () => {
    const alive = new Set([4200023, -4200023, 4200025])
    const order: string[] = []
    const os = fakeOs('linux', alive, '4200023 1 4200023\n4200025 4200023 4200023\n')
    const run = os.deps.run!
    os.deps.run = async (file, args, timeout) => { order.push('ps'); return run(file, args, timeout) }
    const pty = { pid: 4200023, kill: vi.fn(() => { order.push('pty.kill') }) }
    const done = terminatePty(pty, os.deps)
    expect(pty.kill).not.toHaveBeenCalled()
    await done
    expect(order).toEqual(['ps', 'pty.kill'])
    expect(alive.size).toBe(0)
  })
})

/*
 * A CI runner as `ps -A -o pid=,ppid=,pgid=` sees it, with this test process as the vitest worker (900). A fake PTY
 * with pid 1 (tests/integration/pane-resume.test.ts) once reached the real kill on Linux: kill(-1, SIGTERM) signals
 * every process the user owns, and every orphan is a ps descendant of init, so the runner lost its Runner.Worker.
 */
const RUNNER_PS = [
  '   1    0    1', // init
  ' 500    1  500', // Runner.Listener
  ' 600  500  600', // Runner.Worker
  ' 700  600  700', // the step's shell
  ' 800  700  700', // npm / vitest main
  ' 900  800  700', // this vitest worker
  '1000    1 1000', // an unrelated daemon, reparented to init
  // The tree the tests end has odd pids: killProcessTree also refuses the real process.pid, and a Windows pid (always a
  // multiple of 4) once matched a fake 1100 here, so nothing was signalled (FL-16).
  '1103  900 1103', // a PTY this process started (setsid)
  '1105 1103 1103', //   its shell's child
  '1107 1105 1107', //   a job in a group of its own
  '1200  900  700', // a child of ours that stayed in our group
  '1300  900 1300', // a detached child of ours (the conversation transport's agent)
  '1301 1300 1300'  //   its child
].join('\n') + '\n'
const SELF = { pid: 900, ppid: 800 }
const ANCESTRY = [1, 500, 600, 700, 800, 900]

function recordingKill() {
  const calls: Array<[number, NodeJS.Signals | 0]> = []
  const deps: Partial<ProcessTreeDeps> = {
    platform: 'linux', self: SELF, graceMs: 30,
    run: async () => RUNNER_PS,
    // Everything "exists" and ignores signals, so every signal the plan allows is sent, SIGKILL included.
    kill: (pid, signal) => { calls.push([pid, signal]) }
  }
  return { deps, calls }
}

describe('process tree cleanup never reaches beyond the tree it was asked to end', () => {
  test('pid 0, 1, negative, non-integer, this process and its ancestors: nothing is signalled, ps is not even read', async () => {
    for (const pid of [0, 1, -1, -700, 1.5, Number.NaN, ...ANCESTRY]) {
      const { deps, calls } = recordingKill()
      await killProcessTree(pid, deps)
      expect(calls, String(pid)).toEqual([])
    }
  })

  test('a PTY with pid 1 is released without a single signal', async () => {
    const { deps, calls } = recordingKill()
    const pty = { pid: 1, kill: vi.fn() }
    await terminatePty(pty, deps)
    expect(calls).toEqual([])
    expect(pty.kill).toHaveBeenCalledTimes(1)
  })

  test('the plan refuses init, every ancestor and this process, whatever ps says', () => {
    for (const root of [0, 1, -1, ...ANCESTRY]) expect(planPosixKill(RUNNER_PS, root, SELF), String(root)).toBeNull()
    // The parent is refused even without a snapshot.
    expect(planPosixKill('', SELF.ppid, SELF)).toBeNull()
  })

  test('a tree this process started: its group and verified descendants only', async () => {
    expect(planPosixKill(RUNNER_PS, 1103, SELF)).toEqual({ root: 1103, group: true, pids: [1105, 1107] })
    const { deps, calls } = recordingKill()
    await killProcessTree(1103, deps)
    const signalled = new Set(calls.map(([pid]) => pid))
    expect([...signalled].sort((a, b) => a - b)).toEqual([-1103, 1103, 1105, 1107])
    expect(calls).toContainEqual([1107, 'SIGKILL'])
  })

  test('a child left in our own group is signalled by pid, never by group', () => {
    expect(planPosixKill(RUNNER_PS, 1200, SELF)).toEqual({ root: 1200, group: false, pids: [] })
  })

  test('a group that holds a process of our ancestry is never signalled as a group', () => {
    const ps = `${RUNNER_PS}1400  900 1400\n1401 1400 1401\n`.replace(' 900  800  700', ' 900  800 1400')
    expect(planPosixKill(ps, 1400, SELF)).toEqual({ root: 1400, group: false, pids: [1401] })
  })

  test('a root missing from a non-empty snapshot (gone, reused, or cut) is not signalled at all', () => {
    expect(planPosixKill(RUNNER_PS, 4242, SELF)).toBeNull()
  })

  test('a truncated ps that cut an ancestor row: the ancestor is not in the snapshot and nothing is signalled', async () => {
    // ps ended by its timeout mid-table: the rows from 600 on (Runner.Worker, the step shell, ...) never arrived, so
    // the walk up from this process finds nothing and 600 is not shielded. It must not be signalled anyway.
    const truncated = RUNNER_PS.slice(0, RUNNER_PS.indexOf(' 600  500') + 6)
    expect(truncated.endsWith('\n')).toBe(false)
    for (const root of [600, 700, 800]) expect(planPosixKill(truncated, root, SELF), String(root)).toBeNull()
    const { deps, calls } = recordingKill()
    deps.run = async () => truncated
    await killProcessTree(600, deps)
    expect(calls).toEqual([])
  })

  test('malformed lines, non-decimal numbers and an unterminated last line are ignored', () => {
    const ps = [
      '2000 900 2000',
      '2001 2000 2001',
      '2002 2000 1e2', // exponent
      '2003 2000 0x10', // hex
      '0x7d4 2000 2004', // hex pid
      '2005 2000', // two fields
      '2006 2000 2006 7', // four fields
      '-2007 2000 2007', // signed
      '2008 2000 2008' // no newline: a cut line
    ].join('\n')
    expect(planPosixKill(ps, 2000, SELF)).toEqual({ root: 2000, group: true, pids: [2001] })
    // "4 1 45" cut to "4 1 4" would claim that 4 leads its own group; the cut line is dropped, so 4 is unknown.
    expect(planPosixKill('2 1 2\n4 1 4', 4, SELF)).toBeNull()
    expect(planPosixKill('2 1 2\n4 1 45\n', 4, SELF)).toEqual({ root: 4, group: false, pids: [] })
  })

  test('a 20,000-child table is planned fast and capped', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const rows = (rootPgid: number, childPgid: (pid: number) => number): string => {
        const lines = [`2000 900 ${rootPgid}`]
        for (let pid = 3000; pid < 23000; pid++) lines.push(`${pid} 2000 ${childPgid(pid)}`)
        return lines.join('\n') + '\n'
      }
      // Each child in a group of its own and the root in ours: no group to lean on, so the closest MAX_PLAN_PIDS.
      const ungrouped = rows(700, pid => pid)
      const started = performance.now()
      const plan = planPosixKill(ungrouped, 2000, SELF)
      expect(performance.now() - started).toBeLessThan(1000)
      expect(plan?.group).toBe(false)
      expect(plan?.pids).toHaveLength(MAX_PLAN_PIDS)
      expect(plan?.pids[0]).toBe(3000)
      // The root leads a verified group holding them all: the group alone.
      expect(planPosixKill(rows(2000, () => 2000), 2000, SELF)).toEqual({ root: 2000, group: true, pids: [] })
      expect(warn).toHaveBeenCalledTimes(2)
    } finally { warn.mockRestore() }
  })

  test('across every root, no signal ever reaches init, an ancestor, an unrelated process, or a group not verified', async () => {
    for (const root of [1, 500, 600, 700, 800, 900, 1000, 1103, 1105, 1200, 1300, 4242]) {
      const { deps, calls } = recordingKill()
      await killProcessTree(root, deps)
      for (const [pid] of calls) {
        expect(Math.abs(pid), `root ${root}`).toBeGreaterThanOrEqual(2)
        expect(ANCESTRY, `root ${root} signalled ${pid}`).not.toContain(Math.abs(pid))
        if (root !== 1000) expect(Math.abs(pid), `root ${root}`).not.toBe(1000)
        if (pid < 0) expect([-1000, -1103, -1300], `root ${root}`).toContain(pid)
      }
    }
  })
})
