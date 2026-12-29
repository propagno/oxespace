// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { detectDevServers } from '../../shared/dev-server'
import type { BackgroundJob } from '../../shared/types/background'
import { buildDevServerMenuItems, useDevServers } from '../../src/components/WebPreview/DevServerMenu'
import { i18n } from '../../src/i18n'
import { useBackgroundStore } from '../../src/store/background.store'
import { runInThreadShell } from '../../src/lib/threadShell'

vi.mock('../../src/lib/threadShell', () => ({
  THREAD_SHELL_SLOTS: 8, threadShellPane: (id: string) => id,
  runInThreadShell: vi.fn(), stopThreadShell: vi.fn()
}))

const initial = useBackgroundStore.getState()
const previous = window.oxe
const project = { id: 'repo', rootPath: 'C:/repo' }
const packageJson = JSON.stringify({ scripts: { dev: 'vite' } })
const config = detectDevServers({ packageJson, launchJson: null })[0]
const job: BackgroundJob = {
  id: 'current', workspaceId: project.id, label: 'dev server: dev', command: config.command!,
  cwd: 'c:\\repo', status: 'running', startedAtMs: 1, finishedAtMs: null, exitCode: null
}
function install() {
  const data = new Map<string, (event: { data: string }) => void>()
  Object.defineProperty(window, 'oxe', { configurable: true, value: {
    app: { platform: 'win32' },
    fs: { readFile: async ({relativePath}: {relativePath:string}) => ({content:relativePath === 'package.json' ? packageJson : ''}) },
    terminal: {
      onData: (id: string, notify: (event: {data:string}) => void) => { data.set(id, notify); return () => data.delete(id) },
      onExit: () => () => {}
    }
  } })
  useBackgroundStore.setState({ loadJobs: vi.fn(), startJob: vi.fn().mockResolvedValue(job), stopJob: vi.fn() })
  return data
}
afterEach(() => {
  cleanup()
  useBackgroundStore.setState(initial)
  Object.defineProperty(window, 'oxe', { configurable: true, value: previous })
})

test('Code ignores sibling jobs and a replacement job never inherits the previous port', async () => {
  install()
  const others = [{...job, id:'a', workspaceId:'other'}, {...job, id:'b', cwd:'C:/other'}, {...job, id:'c', command:'other'}]
  useBackgroundStore.setState({jobsByWorkspace: {repo: others}})
  const { result } = renderHook(() => useDevServers(project))
  await waitFor(() => expect(result.current.servers.length).toBe(1))
  expect(result.current.isRunning(config)).toBe(false)
  await result.current.stop(config)
  expect(useBackgroundStore.getState().stopJob).not.toHaveBeenCalled()
  act(() => useBackgroundStore.setState({
    jobsByWorkspace:{repo:[...others,job]}, outputByJob:{current:['Local: http://localhost:5344/']}
  }))
  await act(async () => { await result.current.start(config) })
  expect(result.current.urlOf(config)).toBe('http://localhost:5344/')
  await result.current.stop(config)
  expect(useBackgroundStore.getState().stopJob).toHaveBeenCalledWith('current')
  act(() => useBackgroundStore.setState({jobsByWorkspace:{repo:[{...job,id:'next'}]}}))
  expect(result.current.starting).toBeNull()
  expect(result.current.urlOf(config)).toBe(config.url)
})

test('Chat isolates pending starts and a failed restart clears the former port and running state', async () => {
  const data = install()
  const { result, rerender } = renderHook((id: string) => useDevServers(project, id), { initialProps:'first' })
  await waitFor(() => expect(result.current.servers.length).toBe(1))
  await act(async () => { await result.current.start(config) })
  act(() => data.get('first')!({data:'Local: http://localhost:5345/'}))
  expect(result.current.urlOf(config)).toBe('http://localhost:5345/')
  const open = vi.fn()
  const item = buildDevServerMenuItems(result.current, vi.fn(), open, vi.fn(), i18n.getFixedT(null, 'code')).at(-1)
  if (item && 'onSelect' in item) item.onSelect?.()
  expect(open).toHaveBeenCalledWith('http://localhost:5345/', true)
  rerender('second')
  expect(result.current.starting).toBeNull()
  expect(result.current.urlOf(config)).toBe(config.url)
  rerender('first')
  vi.mocked(runInThreadShell).mockRejectedValueOnce(new Error('failed to start'))
  await act(async () => { await expect(result.current.start(config)).rejects.toThrow('failed to start') })
  expect(result.current.isRunning(config)).toBe(false)
  expect(result.current.urlOf(config)).toBe(config.url)
  expect(result.current.starting).toBeNull()
})

test('a delayed launch in a previous Chat cannot replace a newer pending server', async () => {
  install()
  let finish!: () => void
  vi.mocked(runInThreadShell).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve('old') }))
  const { result, rerender } = renderHook((id: string) => useDevServers(project, id), {initialProps:'old'})
  const old = result.current.start(config)
  rerender('new')
  await act(async () => { await result.current.start({...config, name:'new'}) })
  await act(async () => { finish(); await old })
  expect(result.current.starting?.name).toBe('new')
  await act(async () => { await result.current.stop(config) })
})
