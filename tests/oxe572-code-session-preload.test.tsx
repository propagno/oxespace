// OXE-572 · A session that opened with a workspace in OxeCode does not warm OxeChat's chunk at idle; a first start and
// an OxeChat user still do. Only the workspaces read from disk at start-up count, not one the first-run wizard made.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runIdlePreload, type PreloadEnvironment, type PreloadTarget } from '../src/lib/idlePreload'
import { VIEW_CHUNKS } from '../src/components/Navigation/ModeViews'
import { useWorkspaceStore } from '../src/store/workspace.store'

vi.mock('../src/components/Settings/SettingsHost', () => ({ preloadSettings: vi.fn(async () => undefined) }))
vi.mock('../src/components/Workspace/usageChunk', () => ({ USAGE_CHUNK: { load: vi.fn(async () => ({})), get: () => undefined } }))
vi.mock('../src/components/OxeQuery/oxequery-bridge', () => ({ onOxeQueryAction: () => () => {}, performOxeQueryAction: vi.fn() }))
vi.mock('../src/components/OxeQuery/oxequery.commands', () => ({}))

const big: PreloadEnvironment = { navigator: { deviceMemory: 8, getBattery: async () => ({ charging: true }) }, performance: { memory: { usedJSHeapSize: 50, jsHeapSizeLimit: 1000 } } }
const loaders = () => {
  const calls: PreloadTarget[] = []
  return { calls, loaders: { settings: () => { calls.push('settings'); return Promise.resolve() } } }
}
const workspace = (panes: number, id = 'w1') => ({ id, name: 'w', rootPath: '/r', layout: '1x1', isActive: true, panes: Array.from({ length: panes }, (_, i) => ({ id: `${id}-p${i}`, type: 'terminal', rowIndex: 0, columnIndex: i })) })
let saved: unknown[] = []
let release: (() => void) | null = null
let threadLoad: ReturnType<typeof vi.spyOn>

/** Starts the app's bootstrap against `saved` workspaces on disk. */
const boot = (disk: unknown[], options: { hold?: boolean } = {}): Promise<void> => {
  saved = disk
  const gate = options.hold ? new Promise<void>(resolve => { release = resolve }) : Promise.resolve()
  vi.stubGlobal('oxe', { workspace: { list: async () => { await gate; return saved }, shellProfiles: async () => [] } })
  return useWorkspaceStore.getState().bootstrap()
}

beforeEach(() => {
  localStorage.clear()
  threadLoad = vi.spyOn(VIEW_CHUNKS.thread, 'load').mockResolvedValue([] as never)
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); release = null; useWorkspaceStore.setState({ workspaces: [], isLoading: false } as never) })

describe('OXE-572 · the OxeChat chunk is warmed only when OxeChat may be next', () => {
  it('a profile with no view stored and a workspace open in OxeCode loads only Settings at idle', async () => {
    await boot([workspace(4)])
    const marks = vi.spyOn(performance, 'mark')
    const { calls, loaders: given } = loaders()
    expect(await runIdlePreload(() => false, { env: big, loaders: given })).toEqual(['settings'])
    expect(threadLoad).not.toHaveBeenCalled()
    expect(calls).toEqual(['settings'])
    expect(marks.mock.calls.map(([name]) => name)).toContain('oxe:preload:view-skipped:code-session')
  })

  it('a first start (no view stored, no workspace) still warms OxeChat', async () => {
    await boot([])
    const { loaders: given } = loaders()
    expect(await runIdlePreload(() => false, { env: big, loaders: given })).toEqual(['thread', 'settings'])
    expect(threadLoad).toHaveBeenCalledTimes(1)
  })

  it('a workspace the first-run wizard made before idle is still a first start: OxeChat is warmed', async () => {
    await boot([])
    useWorkspaceStore.setState({ workspaces: [workspace(1, 'wizard')] } as never)
    const { loaders: given } = loaders()
    expect(await runIdlePreload(() => false, { env: big, loaders: given })).toEqual(['thread', 'settings'])
    expect(threadLoad).toHaveBeenCalledTimes(1)
  })

  it('an OxeChat user (OxeChat stored as the recent view) still warms it with a workspace open', async () => {
    await boot([workspace(2)])
    const { loaders: given } = loaders()
    expect(await runIdlePreload(() => false, { recent: 'thread', env: big, loaders: given })).toEqual(['thread', 'settings'])
    expect(threadLoad).toHaveBeenCalledTimes(1)
  })

  it('saved workspaces still loading at idle are waited for before deciding', async () => {
    const booting = boot([workspace(1)], { hold: true })
    expect(useWorkspaceStore.getState().isLoading).toBe(true)
    const { loaders: given } = loaders()
    const run = runIdlePreload(() => false, { env: big, loaders: given })
    await Promise.resolve()
    release?.()
    await booting
    expect(await run).toEqual(['settings'])
    expect(threadLoad).not.toHaveBeenCalled()
  })

  it('an explicit codeSession wins over the store', async () => {
    await boot([])
    const { loaders: given } = loaders()
    expect(await runIdlePreload(() => false, { env: big, loaders: given, codeSession: true })).toEqual(['settings'])
    expect(threadLoad).not.toHaveBeenCalled()
  })
})
