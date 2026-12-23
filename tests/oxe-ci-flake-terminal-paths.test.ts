// OXE-575 · The terminal's project-path attach is static: it binds while the pane mounts, so no lazy import of it can
// resolve after the view (or a test's environment) is gone.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const attach = vi.hoisted(() => vi.fn())
vi.mock('../src/components/Terminal/terminalPathsAttach', () => ({ attach }))

import { attachTerminalPaths } from '../src/components/Terminal/terminalPaths'

describe('OXE-575 · terminal project paths', () => {
  it('o anexo de caminhos é estático e liga na montagem', () => {
    const dispose = vi.fn()
    attach.mockReturnValueOnce({ dispose })
    const terminal = {} as never
    const host = {} as HTMLElement
    const handle = attachTerminalPaths(terminal, host, 'ws-1')
    // Bound in the same call, with no promise left to resolve later.
    expect(attach).toHaveBeenCalledTimes(1)
    expect(attach).toHaveBeenCalledWith(terminal, host, 'ws-1')
    handle.dispose()
    expect(dispose).toHaveBeenCalledTimes(1)
    const source = readFileSync(join(__dirname, '../src/components/Terminal/terminalPaths.ts'), 'utf8')
    expect(source).not.toMatch(/import\(/)
  })

  it('without a host or a workspace nothing is attached', () => {
    attach.mockClear()
    attachTerminalPaths({} as never, null, 'ws-1').dispose()
    attachTerminalPaths({} as never, {} as HTMLElement, undefined).dispose()
    expect(attach).not.toHaveBeenCalled()
  })
})
