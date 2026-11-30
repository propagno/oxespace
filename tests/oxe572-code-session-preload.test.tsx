// OXE-572 · A session that opened with a workspace in OxeCode does not warm OxeChat's chunk at idle; a first start and
// an OxeChat user still do.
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
const workspace = (panes: number) => ({ id: 'w1', name: 'w', rootPath: '/r', layout: '1x1', panes: Array.from({ length: panes }, (_, i) => ({ id: `p${i}` })) })
let threadLoad: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  localStorage.clear()
  threadLoad = vi.spyOn(VIEW_CHUNKS.thread, 'load').mockResolvedValue([] as never)
  useWorkspaceStore.setState({ workspaces: [], isLoading: false } as never)
})
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); useWorkspaceStore.setState({ workspaces: [] } as never) })

describe('OXE-572 · the OxeChat chunk is warmed only when OxeChat may be next', () => {
  it('a profile with no view stored and a workspace open in OxeCode loads only Settings at idle', async () => {
    useWorkspaceStore.setState({ workspaces: [workspace(4)] } as never)
    const marks = vi.spyOn(performance, 'mark')
    const { calls, loaders: given } = loaders()
    expect(await runIdlePreload(() => false, { env: big, loaders: given })).toEqual(['settings'])
    expect(threadLoad).not.toHaveBeenCalled()
    expect(calls).toEqual(['settings'])
    expect(marks.mock.calls.map(([name]) => name)).toContain('oxe:preload:view-skipped:code-session')
  })

  it('a first start (no view stored, no workspace) still warms OxeChat', async () => {
    const { loaders: given } = loaders()
    expect(await runIdlePreload(() => false, { env: big, loaders: given })).toEqual(['thread', 'settings'])
    expect(threadLoad).toHaveBeenCalledTimes(1)
  })

  it('an OxeChat user (OxeChat stored as the recent view) still warms it with a workspace open', async () => {
    useWorkspaceStore.setState({ workspaces: [workspace(2)] } as never)
    const { loaders: given } = loaders()
    expect(await runIdlePreload(() => false, { recent: 'thread', env: big, loaders: given })).toEqual(['thread', 'settings'])
    expect(threadLoad).toHaveBeenCalledTimes(1)
  })

  it('saved workspaces still loading at idle are waited for before deciding', async () => {
    useWorkspaceStore.setState({ workspaces: [], isLoading: true } as never)
    const { loaders: given } = loaders()
    const run = runIdlePreload(() => false, { env: big, loaders: given })
    await Promise.resolve()
    useWorkspaceStore.setState({ workspaces: [workspace(1)], isLoading: false } as never)
    expect(await run).toEqual(['settings'])
    expect(threadLoad).not.toHaveBeenCalled()
  })

  it('an explicit codeSession wins over the store', async () => {
    const { loaders: given } = loaders()
    expect(await runIdlePreload(() => false, { env: big, loaders: given, codeSession: true })).toEqual(['settings'])
    expect(threadLoad).not.toHaveBeenCalled()
  })
})
