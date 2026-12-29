// @vitest-environment node
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { killProcessTree, trackMcpProcess } from '../../electron/main/services/mcp-stdio-helpers'

const helpers = vi.hoisted(() => ({
  current: vi.fn(),
  stopTree: vi.fn(async (_pid: number, _options: { platform: NodeJS.Platform }) => {})
}))
vi.mock('../../electron/main/utils/process-tree', () => ({ killProcessTree: helpers.stopTree }))
vi.mock('../../electron/main/services/terminal/daemon-pty', () => ({ getActivePtyDaemonClient: helpers.current }))

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const asPlatform = (value: NodeJS.Platform): void => { Object.defineProperty(process, 'platform', { ...platform, value }) }
const child = (pid: number) => ({ pid, kill: vi.fn(), exitCode: null, signalCode: null }) as unknown as ChildProcessWithoutNullStreams
const daemon = () => ({
  trackProcess: vi.fn().mockResolvedValue({}),
  killGroup: vi.fn().mockResolvedValue({ terminated: true })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', platform)
  helpers.current.mockReset()
  helpers.stopTree.mockClear()
})

describe('MCP stdio process supervision', () => {
  it.each(['linux', 'darwin'] as const)('keeps the wrapper alive for the daemon tree walk on %s', async value => {
    asPlatform(value)
    const owner = daemon()
    helpers.current.mockReturnValue(owner)
    const a = child(51001), b = child(51002)
    trackMcpProcess('one', a)
    trackMcpProcess('two', b)
    killProcessTree(a)
    killProcessTree(a)
    await Promise.resolve()
    expect(owner.trackProcess).toHaveBeenCalledTimes(2)
    expect(owner.trackProcess).toHaveBeenCalledWith({ groupId: 'mcp:51001', label: 'one', pid: 51001, kind: 'mcp' }, 800)
    expect(owner.killGroup).toHaveBeenCalledOnce()
    expect(owner.killGroup).toHaveBeenCalledWith('mcp:51001', 800)
    expect(a.kill).not.toHaveBeenCalled()
    expect(b.kill).not.toHaveBeenCalled()
    expect(helpers.stopTree).not.toHaveBeenCalled()
  })

  it.each(['missing', 'timeout', 'replaced', 'offline'])('stops the whole OS tree once when the owner is %s', async reason => {
    asPlatform('linux')
    const owner = daemon()
    helpers.current.mockReturnValue(reason === 'offline' ? null : owner)
    const server = child(51003)
    trackMcpProcess('one', server)
    if (reason === 'missing') owner.killGroup.mockResolvedValueOnce({ terminated: false })
    if (reason === 'timeout') owner.killGroup.mockRejectedValueOnce(new Error('timeout'))
    const replacement = daemon()
    if (reason === 'replaced') helpers.current.mockReturnValue(replacement)
    killProcessTree(server)
    killProcessTree(server)
    await Promise.resolve()
    expect(replacement.killGroup).not.toHaveBeenCalled()
    expect(server.kill).not.toHaveBeenCalled()
    expect(helpers.stopTree).toHaveBeenCalledOnce()
    expect(helpers.stopTree).toHaveBeenCalledWith(51003, { platform: 'linux', isCurrentChild: expect.any(Function) })
  })

  it('avoids signalling a recycled PID when the child exits before a failed group reply', async () => {
    asPlatform('linux')
    const owner = daemon()
    helpers.current.mockReturnValue(owner)
    owner.killGroup.mockResolvedValueOnce({ terminated: false })
    const server = child(51004)
    trackMcpProcess('one', server)
    killProcessTree(server)
    Object.assign(server, { exitCode: 0 })
    await Promise.resolve()
    expect(helpers.stopTree).not.toHaveBeenCalled()
  })

  it('keeps the OS walk for Windows jobs that might cover only the root', async () => {
    asPlatform('win32')
    const owner = daemon()
    helpers.current.mockReturnValue(owner)
    const server = child(51005)
    trackMcpProcess('one', server)
    killProcessTree(server)
    await Promise.resolve()
    expect(owner.killGroup).toHaveBeenCalledOnce()
    expect(helpers.stopTree).toHaveBeenCalledOnce()
    expect(helpers.stopTree).toHaveBeenCalledWith(51005, { platform: 'win32', isCurrentChild: expect.any(Function) })
  })
})
