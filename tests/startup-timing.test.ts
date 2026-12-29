// @vitest-environment node
import { EventEmitter } from 'node:events'
import { performance } from 'node:perf_hooks'
import { beforeEach, expect, it, vi } from 'vitest'
import { createFakeIpcMain } from './helpers/fake-ipc-main'

const ipc = createFakeIpcMain()
const recorded: Array<{ event: string; detail: Record<string, unknown> }> = []
vi.mock('electron', () => ({ ipcMain: ipc }))
vi.mock('../electron/main/services/runtime-diagnostics', () => ({
  recordRuntime: (event: string, detail: Record<string, unknown>) => recorded.push({ event, detail })
}))

const { markAppReady, measureStartup, measureWorkspaceStartup, trackWindowStartup } = await import('../electron/main/startup-timing')
const { IPC_CHANNELS } = await import('../shared/types/ipc')

beforeEach(() => { recorded.length = 0; performance.clearMeasures() })

it('times sync and async phases without touching their results', async () => {
  expect(measureStartup('window-create', () => 42)).toBe(42)
  await expect(measureStartup('ipc-handlers', async () => { await new Promise(resolve => setTimeout(resolve, 20)); return 'ok' })).resolves.toBe('ok')
  expect(recorded.map(item => item.detail.phase)).toEqual(['window-create', 'ipc-handlers'])
  expect(recorded.every(item => item.event === 'startup-phase')).toBe(true)
  expect(Number(recorded[1].detail.durationMs)).toBeGreaterThanOrEqual(15)
  expect(performance.getEntriesByName('oxe:ipc-handlers', 'measure')).toHaveLength(1)
})

it('times a failed database open without swallowing or publishing the original error', () => {
  const failure = Error('private database path')
  expect(() => measureStartup('database', () => { throw failure })).toThrow(failure)
  expect(recorded.map(item => item.detail.phase)).toEqual(['database'])
  expect(JSON.stringify(recorded)).not.toContain(failure.message)
})

it('still records a phase whose async work fails', async () => {
  await expect(measureStartup('ipc-handlers', () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
  expect(recorded).toEqual([expect.objectContaining({ detail: expect.objectContaining({ phase: 'ipc-handlers' }) })])
})

it.each([0, 30])('measures consecutive workspace phases once for %i synthetic projects', async count => {
  const projects = Array.from({ length: count }, (_, i) => 'private/project-' + i)
  const result = await measureStartup('workspace-services', () => measureWorkspaceStartup(async begin => {
    begin('workspace-imports')
    await Promise.all(projects.map(project => Promise.resolve(project)))
    begin('workspace-panes')
    return projects
  }))
  expect(result).toBe(projects)
  expect(recorded.map(item => item.detail.phase)).toEqual(['workspace-imports', 'workspace-panes', 'workspace-services'])
  expect(JSON.stringify(recorded)).not.toContain('private/project')
  const [imports, panes] = recorded.map(item => item.detail)
  for (const phase of [imports, panes]) {
    expect(phase.loopIdleMs).toBeGreaterThanOrEqual(0)
    expect(phase.loopIdleMs).toBeLessThanOrEqual(Number(phase.durationMs))
  }
  const [first, second] = ['workspace-imports', 'workspace-panes'].map(k => performance.getEntriesByName('oxe:' + k, 'measure')[0])
  expect(first.startTime + first.duration).toBeLessThanOrEqual(second.startTime)
  expect(first.duration + second.duration).toBeLessThanOrEqual(Number(recorded[2].detail.durationMs))
})

it('finishes the failing phase and preserves an unavailable workspace error without logging it', async () => {
  const unavailable = Error('ENOENT private/project')
  await expect(measureWorkspaceStartup(async begin => {
    begin('workspace-imports')
    await Promise.resolve()
    begin('workspace-thread-register')
    throw unavailable
  })).rejects.toBe(unavailable)
  expect(recorded.map(item => item.detail.phase)).toEqual(['workspace-imports', 'workspace-thread-register'])
  expect(JSON.stringify(recorded)).not.toContain('private/project')
})

it('preserves startup failures if the loop counter and diagnostics writer are unavailable', async () => {
  const unavailable = Error('workspace unavailable')
  const counter = vi.spyOn(performance, 'eventLoopUtilization').mockImplementation(() => { throw Error('unsupported') })
  const writer = vi.spyOn(recorded, 'push').mockImplementation(() => { throw Error('storage full') })
  try {
    await expect(measureWorkspaceStartup(async begin => {
      begin('workspace-query')
      throw unavailable
    })).rejects.toBe(unavailable)
    expect(writer).toHaveBeenCalledOnce()
    expect(writer.mock.calls[0][0].detail.loopIdleMs).toBeUndefined()
    expect(performance.getEntriesByName('oxe:workspace-query', 'measure')).toHaveLength(1)
  } finally {
    writer.mockRestore()
    counter.mockRestore()
  }
})

it('measures ready-to-show and interactive from process start, the first report only', async () => {
  markAppReady()
  const window = new EventEmitter() as unknown as import('electron').BrowserWindow
  expect(trackWindowStartup(window)).toBe(window)
  // The channel is already taken, as a catch-all mock would find it.
  expect(() => ipc.handle(IPC_CHANNELS.diagnostics.reportInteractive, () => null)).toThrow()
  ;(window as unknown as EventEmitter).emit('ready-to-show')
  ;(window as unknown as EventEmitter).emit('show')
  ;(window as unknown as EventEmitter).emit('show')
  await ipc.invoke(IPC_CHANNELS.diagnostics.reportInteractive)
  await ipc.invoke(IPC_CHANNELS.diagnostics.reportInteractive)
  expect(recorded.map(item => item.detail.phase)).toEqual(['app-ready', 'ready-to-show', 'window-visible', 'interactive'])
  expect(performance.getEntriesByName('oxe:window-visible', 'measure')).toHaveLength(1)
  const interactive = performance.getEntriesByName('oxe:interactive', 'measure')[0]
  expect(interactive.startTime).toBe(0)
  // A second window (macOS reactivation) registers nothing twice.
  expect(() => trackWindowStartup(new EventEmitter() as unknown as import('electron').BrowserWindow)).not.toThrow()
})
