import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { expect, it, vi } from 'vitest'
import { AgentProcessTransport } from '../electron/main/services/conversation/process-transport'
import { managedAgentProcessRegistry } from '../electron/main/services/diagnostics/agent-process-registry'
import * as diagnostics from '../electron/main/services/runtime-diagnostics'
import { removeTempDir } from './helpers/removeTempDir'

vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  const spawn = vi.fn(), execFile = vi.fn()
  return { ...actual, default: { ...actual, spawn, execFile }, spawn, execFile }
})

it.skipIf(process.platform !== 'win32')('starts a hidden native Codex process directly for headless requests without the npm child launcher', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'oxe-process-transport-')), target = resolve(folder)
  if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith('oxe-process-transport-')) throw Error('Invalid fixture cleanup path')
  try {
    const root = join(folder, 'node_modules', '@openai', 'codex')
    const triple = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc'
    const executable = join(root, 'vendor', triple, 'bin', 'codex.exe')
    await mkdir(dirname(executable), { recursive: true }); await mkdir(join(root, 'bin'), { recursive: true })
    await writeFile(join(root, 'bin', 'codex.js'), ''); await writeFile(executable, '')
    const shim = join(folder, 'codex.cmd'); await writeFile(shim, '')
    const recorded = vi.spyOn(diagnostics, 'recordRuntime')
    const child = Object.assign(new EventEmitter(), { pid: 123, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null }) as ChildProcessWithoutNullStreams
    vi.mocked(spawn).mockReturnValue(child)
    const args = ['app-server', '--listen', 'stdio://']
    vi.stubEnv('OXESPACE_WORKSPACE_ID', 'parent-workspace')
    vi.stubEnv('OXESPACE_EXECUTION_TOKEN', 'parent-execution')
    vi.stubEnv('OPENAI_API_KEY', 'parent-api-key')
    const transport = new AgentProcessTransport(shim, args, folder, { OXESPACE_WORKSPACE_ID: 'thread-workspace', OXESPACE_MCP_PORT: '12345', OXESPACE_MCP_TOKEN: 'thread-bridge', OXESPACE_MEMORY_RUN_ID: 'thread-run', OPENAI_API_KEY: 'forbidden', OXESPACE_EXECUTION_ID: 'fresh-execution', OXESPACE_EXECUTION_TOKEN: 'fresh-main-lease', OXESPACE_EXECUTION_GENERATION: '2' })
    expect(spawn).toHaveBeenCalledWith(executable, args, expect.objectContaining({ cwd: folder, windowsHide: true, detached: false, stdio: 'pipe' }))
    expect(vi.mocked(spawn).mock.calls[0][2]).not.toHaveProperty('shell')
    expect(vi.mocked(spawn).mock.calls[0][2]?.env).not.toHaveProperty('ELECTRON_RUN_AS_NODE')
    expect(vi.mocked(spawn).mock.calls[0][2]?.env).toMatchObject({ OXESPACE_WORKSPACE_ID: 'thread-workspace', OXESPACE_MCP_PORT: '12345', OXESPACE_MCP_TOKEN: 'thread-bridge', OXESPACE_MEMORY_RUN_ID: 'thread-run' })
    expect(vi.mocked(spawn).mock.calls[0][2]?.env).not.toHaveProperty('OPENAI_API_KEY')
    expect(vi.mocked(spawn).mock.calls[0][2]?.env).toMatchObject({ OXESPACE_EXECUTION_ID: 'fresh-execution', OXESPACE_EXECUTION_TOKEN: 'fresh-main-lease', OXESPACE_EXECUTION_GENERATION: '2' })
    expect(vi.mocked(spawn).mock.calls[0][2]?.env?.OXESPACE_EXECUTION_TOKEN).not.toBe('parent-execution')
    child.emit('spawn')
    child.stderr.write('private provider output')
    child.emit('close', 7)
    Object.defineProperty(child, 'exitCode', { value: 7 })
    await transport.close()
    expect(recorded).toHaveBeenCalledWith('process-start', expect.objectContaining({ pid: 123, executable }))
    expect(recorded).toHaveBeenCalledWith('process-exit', expect.objectContaining({ pid: 123, exitCode: 7 }))
    expect(JSON.stringify(recorded.mock.calls)).not.toContain('private provider output')
    recorded.mockRestore()
    child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy()
  } finally { vi.unstubAllEnvs(); removeTempDir(target) }
})

it('only forwards valid scoped discovery keys supplied by main, never inherited relay variables', async () => {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: 0 }) as ChildProcessWithoutNullStreams
  vi.mocked(spawn).mockReturnValueOnce(child)
  const prefix = 'OXESPACE_LAZY_MCP_'
  const key = 'a'.repeat(64)
  const scope = 'b'.repeat(24)
  const simple = prefix + scope
  const stateless = prefix + 'STATELESS_' + scope
  vi.stubEnv(prefix + 'c'.repeat(24), key)
  vi.stubEnv(prefix + 'STATELESS_' + 'd'.repeat(24), key)
  try {
    const transport = new AgentProcessTransport(resolve('package.json'), [], process.cwd(), {
      [simple]: key, [stateless]: key, [stateless + 'a']: key, [stateless.slice(0, -1)]: key,
      [prefix + 'STATELESS_' + 'z'.repeat(24)]: key, [prefix + 'UNKNOWN_' + scope]: key,
      [prefix + 'e'.repeat(24)]: key + 'f', [prefix + 'STATELESS_' + 'f'.repeat(24)]: 'g'.repeat(64)
    })
    await transport.close()
    const env = vi.mocked(spawn).mock.calls.at(-1)?.[2]?.env ?? {}
    expect(Object.keys(env).filter(k => k.startsWith(prefix)).sort()).toEqual([simple, stateless].sort())
    expect(env[simple] === key && env[stateless] === key).toBe(true)
  } finally {
    vi.unstubAllEnvs()
    child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy()
  }
})

it('measures inherited pipe delay without dropping the final output on exit', () => {
  const child = Object.assign(new EventEmitter(), {
    pid: 7791, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null
  })
  vi.mocked(spawn).mockReturnValue(child as unknown as ChildProcessWithoutNullStreams)
  const recorded = vi.spyOn(diagnostics, 'recordRuntime')
  const clock = vi.spyOn(performance, 'now')
  try {
    const transport = new AgentProcessTransport(resolve('package.json'), [], process.cwd())
    const closed = vi.fn(), output = vi.fn()
    transport.onClose(closed)
    transport.onData(output)
    clock.mockReturnValue(100)
    child.emit('exit', 0)
    child.stdout.write(Buffer.from('tail'))
    expect(output).toHaveBeenCalledWith(Buffer.from('tail'))
    expect(closed).not.toHaveBeenCalled()
    clock.mockReturnValue(15100)
    child.emit('close', 0)
    expect(closed).toHaveBeenCalledTimes(1)
    expect(recorded).toHaveBeenCalledWith('process-exit', expect.objectContaining({ exitToCloseMs: 15000, stopToExitMs: undefined }))
  } finally {
    clock.mockRestore()
    recorded.mockRestore()
    managedAgentProcessRegistry.unregister(7791)
    child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy()
  }
})

it('closing a conversation whose agent already died by a signal signals nothing (its pid may be reused)', async () => {
  const child = Object.assign(new EventEmitter(), { pid: 456, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null }) as unknown as ChildProcessWithoutNullStreams
  vi.mocked(spawn).mockReturnValue(child)
  vi.mocked(execFile).mockClear()
  const kill = vi.spyOn(process, 'kill')
  try {
    // Any existing file will do: spawn is mocked. Not process.execPath, which OxeChat refuses under Electron (B13).
    const transport = new AgentProcessTransport(resolve('package.json'), ['agent.js'], process.cwd())
    child.emit('spawn')
    // The OOM killer or a kill -9: no exit code, a signal instead.
    Object.defineProperty(child, 'signalCode', { value: 'SIGKILL' })
    child.emit('close', null, 'SIGKILL')
    await transport.close()
    await transport.close()
    expect(execFile).not.toHaveBeenCalled()
    expect(kill).not.toHaveBeenCalled()
  } finally {
    kill.mockRestore()
    child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy()
  }
})

it('registers the spawned agent PID immediately and keeps it managed on stdin errors until the process actually exits', async () => {
  const child = Object.assign(new EventEmitter(), { pid: 7788, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null }) as unknown as ChildProcessWithoutNullStreams
  vi.mocked(spawn).mockReturnValue(child)
  const onClose = vi.fn()
  try {
    const transport = new AgentProcessTransport(resolve('package.json'), ['acp'], process.cwd(), undefined, {
      managedProcess: { provider: 'antigravity', kind: 'chat', contextId: 'thread:agy-1', label: 'Agy chat' }
    })
    transport.onClose(onClose)
    // Registered synchronously before the async 'spawn' event fires.
    expect(managedAgentProcessRegistry.has(7788)).toBe(true)
    // A transient stdin pipe error must NOT drop a still-running OS process into the external list.
    child.stdin.emit('error', new Error('EPIPE'))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(managedAgentProcessRegistry.has(7788)).toBe(true)
    // Unregisters only when the child actually exits.
    Object.defineProperty(child, 'exitCode', { value: 0 })
    child.emit('close', 0, null)
    expect(managedAgentProcessRegistry.has(7788)).toBe(false)
    await transport.close()
  } finally {
    managedAgentProcessRegistry.unregister(7788)
    child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy()
  }
})

it.each([undefined, 'thread'] as const)('retains the explicit idle owner %s across spawn and clears it on PID reuse', async idleOwner => {
  const pid = 71946
  const child = Object.assign(new EventEmitter(), {
    pid, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null
  }) as unknown as ChildProcessWithoutNullStreams
  vi.mocked(spawn).mockReturnValueOnce(child)
  try {
    new AgentProcessTransport(resolve('package.json'), [], process.cwd(), {}, { thread: 'test' }, undefined, idleOwner)
    const registry = managedAgentProcessRegistry
    expect(registry.get(pid)?.contextId).toBe('thread:test')
    expect(registry.get(pid)?.idleOwner).toBe(idleOwner)
    child.emit('spawn')
    const record = registry.get(pid)!
    expect(record.idleOwner).toBe(idleOwner)
    const next = registry.register({
      rootPid: pid, provider: 'codex', contextId: 'process:next', label: 'Next', kind: 'chat', startedAt: record.startedAt + 1
    })
    expect(next.idleOwner).toBeUndefined()
    child.emit('close', 0, null)
    expect(registry.get(pid)).toBe(next)
  } finally {
    managedAgentProcessRegistry.unregister(pid)
    child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy()
  }
})

it('a delayed close and exit cannot stop or unregister a replacement with the same PID', async () => {
  const pid = 71947
  const child = Object.assign(new EventEmitter(), {
    pid, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null
  }) as unknown as ChildProcessWithoutNullStreams
  vi.mocked(spawn).mockReturnValue(child)
  const kill = vi.spyOn(process, 'kill').mockReturnValue(true)
  vi.mocked(execFile).mockClear()
  try {
    const transport = new AgentProcessTransport(resolve('package.json'), ['acp'], process.cwd())
    const original = managedAgentProcessRegistry.get(pid)!
    const stop = vi.fn(async () => {})
    managedAgentProcessRegistry.register({ ...original, startedAt: original.startedAt + 1, stop })
    await transport.close()
    child.emit('exit', 0, null)
    child.emit('close', 0, null)
    expect(managedAgentProcessRegistry.get(pid)?.stop).toBe(stop)
    expect(stop).not.toHaveBeenCalled()
    expect(execFile).not.toHaveBeenCalled()
    expect(kill).not.toHaveBeenCalled()
  } finally {
    kill.mockRestore()
    managedAgentProcessRegistry.unregister(pid)
    child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy()
  }
})
