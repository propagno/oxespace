// @vitest-environment node
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { Parser } from 'web-tree-sitter'
import { evaluateShellCommand } from '../electron/main/services/conversation/shell-command-rules'
import { forgetShellParserForTests, parseShell, shellParserReady, warmShellParser } from '../electron/main/services/conversation/shell-parse'

beforeAll(async () => { expect(await warmShellParser()).toBe(true) })

const rules = { allow: [], deny: [], useDefaults: true }
const decide = (line: string, r = rules) => evaluateShellCommand(line, r).decision

describe('parseShell', () => {
  it('ships a scanner without the legacy isalpha import missing from the runtime', async () => {
    const imports = async (file: string) => WebAssembly.Module.imports(await WebAssembly.compile(readFileSync(file))).map(i => i.name)
    // Keep the broken binary in devDependencies only, as a regression fixture. Never run it.
    expect(await imports('node_modules/tree-sitter-wasms/out/tree-sitter-bash.wasm')).toContain('isalpha')
    expect(await imports('node_modules/@vscode/tree-sitter-wasm/wasm/tree-sitter-bash.wasm')).not.toContain('isalpha')
  })

  it('keeps parsing case arms, writes and normal commands across long agent sessions', () => {
    for (let i = 0; i < 1024; i++) {
      const result = parseShell('case "$ext" in ts) git status ;; *) echo ' + i + ' > log ;; esac')
      expect(result).toEqual({ commands: ['git status', 'echo ' + i], writes: ['log'], unanalysable: false })
    }
    expect(decide('case word in word) ls ;; *) rm x ;; esac')).toBe('deny')
    expect(decide('git status')).toBe('allow')
  })

  it('lists every simple command, also inside groups, loops and substitutions', () => {
    expect(shellParserReady()).toBe(true)
    expect(parseShell('git status && ls | wc -l')?.commands).toEqual(['git status', 'ls', 'wc -l'])
    expect(parseShell('(cd a && make)')?.commands).toEqual(['cd a', 'make'])
    expect(parseShell('for f in a b; do cat $f; done')?.commands).toEqual(['cat $f'])
    expect(parseShell('ls $(whoami)')?.commands).toEqual(['ls $(whoami)', 'whoami'])
    expect(parseShell('echo "a && b" && ls')?.commands).toEqual(['echo "a && b"', 'ls'])
  })

  it('finds file writes, including glued ones, and skips duplication and input', () => {
    expect(parseShell('echo x>out')?.writes).toEqual(['out'])
    expect(parseShell('echo x >>log 2>&1')?.writes).toEqual(['log'])
    expect(parseShell('ls &> all.txt')?.writes).toEqual(['all.txt'])
    expect(parseShell('cat < in')?.writes).toEqual([])
    expect(parseShell('ls 2>&1')?.writes).toEqual([])
    expect(parseShell('echo "a>b"')?.writes).toEqual([])
  })

  it('gives up on what it cannot judge', () => {
    for (const line of ['$cmd a', 'FOO=bar ls', 'export X=1', 'f() { rm x; }', 'echo "unterminated', 'ls ||| x']) {
      expect(parseShell(line)?.unanalysable, line).toBe(true)
    }
  })
})

describe('parseShell frees its WebAssembly tree (1.6.16 hotfix)', () => {
  afterEach(async () => {
    vi.restoreAllMocks()
    if (!shellParserReady()) {
      forgetShellParserForTests()
      expect(await warmShellParser()).toBe(true)
    }
  })
  const trackTrees = () => {
    const deleted: boolean[] = []
    const parse = Parser.prototype.parse
    vi.spyOn(Parser.prototype, 'parse').mockImplementation(function (this: Parser, ...args: Parameters<Parser['parse']>) {
      const tree = parse.apply(this, args)
      if (tree) {
        const index = deleted.push(false) - 1
        const free = tree.delete.bind(tree)
        tree.delete = () => { deleted[index] = true; free() }
      }
      return tree
    })
    return deleted
  }

  it('deletes the tree of a line with a syntax error, not only of a clean one', () => {
    const deleted = trackTrees()
    expect(parseShell('ls ||| x')?.unanalysable).toBe(true)
    expect(parseShell('echo "unterminated')?.unanalysable).toBe(true)
    expect(parseShell('git status && ls')?.commands).toEqual(['git status', 'ls'])
    expect(deleted).toEqual([true, true, true])
  })

  it('quarantines a broken scanner at warm-up without a second attempt', async () => {
    forgetShellParserForTests()
    const parse = vi.spyOn(Parser.prototype, 'parse').mockImplementation(() => { throw new TypeError('unresolved import') })
    expect(await warmShellParser()).toBe(false)
    expect(await warmShellParser()).toBe(false)
    expect(decide('git status')).toBe('ask')
    expect(parse).toHaveBeenCalledOnce()
  })

  it('fails closed, without throwing, when the grammar itself throws', async () => {
    const parse = vi.spyOn(Parser.prototype, 'parse').mockImplementation(() => { throw new Error('RuntimeError: memory access out of bounds') })
    expect(parseShell('git status')).toEqual({ commands: [], writes: [], unanalysable: true })
    expect(shellParserReady()).toBe(false)
    expect(await warmShellParser()).toBe(false)
    for (let i = 0; i < 512; i++) expect(decide('git status')).toBe('ask')
    expect(parse).toHaveBeenCalledOnce()
  })
})

describe('evaluateShellCommand with the bash grammar', () => {
  it('judges commands inside substitutions and groups', () => {
    expect(decide('ls $(whoami)')).toBe('ask')
    expect(decide('ls $(git status)')).toBe('allow')
    expect(decide('ls $(rm -rf /)')).toBe('deny')
    expect(decide('(git status; ls)')).toBe('allow')
    expect(decide('(git status; rm x)')).toBe('deny')
    expect(decide('for f in a b; do cat $f; done')).toBe('allow')
    expect(decide('for f in a b; do rm $f; done')).toBe('deny')
  })

  it('asks when the command name is computed or assigned', () => {
    expect(decide('$cmd a')).toBe('ask')
    expect(decide('FOO=bar ls')).toBe('ask')
    expect(decide('x=$(rm -rf /)')).toBe('ask')
  })

  it('asks for any redirect to a file, glued or not, and keeps the null device free', () => {
    expect(decide('echo x>out')).toBe('ask')
    expect(decide('git status > /dev/null 2>&1')).toBe('allow')
    expect(decide('cat < in')).toBe('allow')
    expect(decide('cat a | tee out')).toBe('ask')
  })

  it('does not read a here-document body as commands, but reads where it is piped', () => {
    expect(decide("cat <<'EOF'\nrm -rf /\nEOF")).toBe('allow')
    expect(decide("bash <<'EOF'\nls\nEOF")).toBe('ask')
  })

  it('keeps the text splitter for the script inside a PowerShell wrapper', () => {
    expect(decide('pwsh -Command "Get-ChildItem; Get-Date"')).toBe('allow')
    expect(decide('pwsh -Command "Get-ChildItem; Remove-Item x"')).toBe('deny')
  })
})
