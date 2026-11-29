// @vitest-environment node
/**
 * OXE-544 · gh on Windows: a gh.cmd/gh.bat gets the same quoted command line as the other CLIs (claude, oxe, an MCP
 * server's npx.cmd), through utils/windows-command-line.ts, and gh.exe is preferred when `where` lists both.
 */
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { GhExec, type SpawnAsyncFn, type SpawnAsyncOptions } from '../../electron/main/services/github/gh-exec'
import { shellSafeInvocation } from '../../electron/main/utils/windows-command-line'
import { removeTempDir } from '../helpers/removeTempDir'

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const asPlatform = (value: NodeJS.Platform): void => { Object.defineProperty(process, 'platform', { ...platform, value }) }
afterEach(() => { Object.defineProperty(process, 'platform', platform) })

function recorder(reply: (command: string, args: string[]) => { stdout?: string; status?: number } = () => ({})) {
  const calls: Array<{ command: string; args: string[]; options: SpawnAsyncOptions }> = []
  const spawnCommand: SpawnAsyncFn = async (command, args, options) => {
    calls.push({ command, args, options })
    const { stdout = '', status = 0 } = reply(command, args)
    return { stdout, stderr: '', status }
  }
  return { calls, spawnCommand }
}

describe('gh through a Windows script shim', () => {
  const ARGS = ['pr', 'create', '--title', 'Fix the "top bar" layout', '--body', 'Two lines of text', '--head', 'feature/top-bar']

  test('a gh.cmd gets one quoted command line and no argument array, as the other CLIs do', async () => {
    asPlatform('win32')
    const { calls, spawnCommand } = recorder()
    const gh = new GhExec({ spawnCommand })
    const shim = String.raw`C:\Users\me\AppData\Roaming\npm\gh.cmd`
    await gh.spawn(shim, ARGS, tmpdir())
    expect(calls).toHaveLength(1)
    const expected = shellSafeInvocation(shim, ARGS, true)
    expect({ command: calls[0].command, args: calls[0].args, shell: calls[0].options.shell }).toEqual({ command: expected.file, args: [], shell: true })
    expect(calls[0].command).toBe(String.raw`C:\Users\me\AppData\Roaming\npm\gh.cmd ^"pr^" ^"create^" ^"--title^" ^"Fix^ the^ \^"top^ bar\^"^ layout^" ^"--body^" ^"Two^ lines^ of^ text^" ^"--head^" ^"feature/top-bar^"`)
  })

  test('gh.exe, or gh off Windows, keeps its argument array and no shell', async () => {
    for (const [os, command] of [['win32', String.raw`C:\Program Files\GitHub CLI\gh.exe`], ['linux', 'gh']] as const) {
      asPlatform(os)
      const { calls, spawnCommand } = recorder()
      await new GhExec({ spawnCommand }).spawn(command, ARGS, tmpdir())
      expect({ command: calls[0].command, args: calls[0].args, shell: calls[0].options.shell }).toEqual({ command, args: ARGS, shell: false })
    }
  })

  describe('which gh is used', () => {
    let dir = ''
    afterEach(async () => { if (dir) await removeTempDir(dir) })

    test('gh.exe is preferred when where.exe lists a script shim first', async () => {
      dir = await mkdtemp(join(tmpdir(), 'oxespace-gh-'))
      const cmd = join(dir, 'gh.cmd'), exe = join(dir, 'gh.exe')
      await writeFile(cmd, '@echo off\r\n', 'utf8')
      await writeFile(exe, '', 'utf8')
      const { spawnCommand } = recorder((command) => command === 'gh' ? { status: 1 } : command === 'where.exe' ? { stdout: `${cmd}\r\n${exe}\r\n` } : {})
      await expect(new GhExec({ spawnCommand }).resolveGhExecutable(tmpdir())).resolves.toBe(exe)
    })

    test('a script shim is still used when it is the only gh', async () => {
      dir = await mkdtemp(join(tmpdir(), 'oxespace-gh-'))
      const cmd = join(dir, 'gh.cmd')
      await writeFile(cmd, '@echo off\r\n', 'utf8')
      const { spawnCommand } = recorder((command) => command === 'gh' ? { status: 1 } : command === 'where.exe' ? { stdout: `${cmd}\r\n` } : {})
      await expect(new GhExec({ spawnCommand }).resolveGhExecutable(tmpdir())).resolves.toBe(cmd)
    })
  })
})
