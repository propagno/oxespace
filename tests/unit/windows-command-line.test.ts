// @vitest-environment node
/**
 * OXE-544 · `npm run dev` printed DEP0190 ("Passing args to a child process with shell option true ... only
 * concatenated"): the spawns that need cmd.exe on Windows (npm `.cmd` shims for claude, gh, oxe, an MCP server's
 * npx.cmd) handed Node an argument array with `shell: true`, which Node joins with spaces. They now hand one escaped
 * command line and no arguments.
 */
import { spawn } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { escapeWindowsCmdArgument, shellSafeInvocation, windowsCmdLine } from '../../electron/main/utils/windows-command-line'
import { removeTempDir } from '../helpers/removeTempDir'

const ROOT = join(__dirname, '..', '..')
const HOSTILE = ['-y', '@scope/server', String.raw`C:\My Project`, 'a&calc', '100%', 'say "hi"', String.raw`dir\ `, 'x|y', '(z)']

describe('one cmd.exe command line instead of shell: true with an argument array', () => {
  it('quotes each argument for the program and escapes every cmd.exe metacharacter, the program path too', () => {
    expect(windowsCmdLine(String.raw`C:\Program Files\nodejs\npx.cmd`, ['-y', 'a&calc', '100%', 'say "hi"']))
      .toBe(String.raw`C:\Program^ Files\nodejs\npx.cmd ^"-y^" ^"a^&calc^" ^"100^%^" ^"say^ \^"hi\^"^"`)
    expect(escapeWindowsCmdArgument(String.raw`C:\dir\ `)).toBe(String.raw`^"C:\dir\^ ^"`)
    expect(escapeWindowsCmdArgument(String.raw`end\\`)).toBe(String.raw`^"end\\\\^"`)
    // A shim under node_modules/.bin is parsed by cmd.exe once more: its arguments are escaped twice.
    expect(windowsCmdLine(String.raw`C:\repo\node_modules\.bin\tool.cmd`, ['a&b'])).toBe(String.raw`C:\repo\node_modules\.bin\tool.cmd ^^^"a^^^&b^^^"`)
  })

  it('uses no shell and keeps the argument array off Windows, or when no shell is needed', () => {
    expect(shellSafeInvocation('gh', ['api', 'copilot_internal/user'], true, 'linux')).toEqual({ file: 'gh', args: ['api', 'copilot_internal/user'], shell: false })
    expect(shellSafeInvocation('gh.exe', ['--version'], false, 'win32')).toEqual({ file: 'gh.exe', args: ['--version'], shell: false })
    expect(shellSafeInvocation('claude', ['--version'], true, 'win32')).toEqual({ file: 'claude ^"--version^"', args: [], shell: true })
  })

  it('no spawn in main passes an argument array together with a literal shell: true', () => {
    const offenders: string[] = []
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) walk(path)
        else if (entry.name.endsWith('.ts')) {
          const text = readFileSync(path, 'utf8')
          // `shell: true` or `shell: process.platform === 'win32'` next to a non-empty argument array in the same call.
          for (const match of text.matchAll(/\b(?:spawn|execFile|exec|spawnSync|execFileSync)\(\s*[^,()]+,\s*(\[[^\]]+\]|args|config\.args)\s*,\s*\{[^}]*shell:\s*(?:true|process\.platform === 'win32')/g)) {
            offenders.push(`${path.slice(ROOT.length + 1)}: ${match[0].slice(0, 80)}`)
          }
        }
      }
    }
    walk(join(ROOT, 'electron', 'main'))
    expect(offenders).toEqual([])
  })

  it.skipIf(process.platform !== 'win32')('on Windows a .cmd shim receives every argument whole, and Node warns nothing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oxespace cmd line '))
    try {
      const script = join(dir, 'argv.js')
      await writeFile(script, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))\n', 'utf8')
      const shim = join(dir, 'tool.cmd')
      await writeFile(shim, `@"${process.execPath}" "${script}" %*\r\n`, 'utf8')
      const warn = vi.spyOn(process, 'emitWarning')
      const run = shellSafeInvocation(shim, HOSTILE, true)
      const out = await new Promise<string>((resolve, reject) => {
        const child = spawn(run.file, run.args, { shell: run.shell, windowsHide: true })
        let text = ''
        child.stdout.on('data', chunk => { text += String(chunk) })
        child.on('error', reject)
        child.on('close', () => resolve(text))
      })
      expect(JSON.parse(out)).toEqual(HOSTILE)
      expect(warn).not.toHaveBeenCalled()
      warn.mockRestore()
    } finally {
      await removeTempDir(dir)
    }
  })
})
