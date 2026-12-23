import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useThreadRuntime } from '../src/app/useThreadRuntime'
import { SettingsVisibility } from '../src/app/SettingsVisibility'
import { useUIStore } from '../src/store/ui.store'

const probes = vi.hoisted(() => ({
  listen: vi.fn(), unsubscribe: vi.fn(), load: vi.fn(), loadProjects: vi.fn()
}))
vi.mock('../src/app/threadChangeSync', () => ({
  syncThreadChanges() { probes.listen(); return probes.unsubscribe }
}))
vi.mock('../src/store/thread.store', () => ({
  useThreadStore: { getState: () => ({ ...probes, projects: [] }) }
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  useUIStore.setState({ isSettingsOpen: false, isWorkspaceSettingsOpen: false })
})

it.each([false, true])('attaches once on navigation or restore and detaches on unmount (restore %s)', restored => {
  const hook = renderHook((open: boolean) => useThreadRuntime(open), { initialProps: restored })
  if (!restored) {
    expect(probes.listen).not.toHaveBeenCalled()
    act(() => hook.result.current())
    expect(probes.load).toHaveBeenCalledOnce()
    hook.rerender(true)
  }
  act(() => hook.result.current())
  expect(probes.listen).toHaveBeenCalledOnce()
  expect(probes.load).toHaveBeenCalledOnce()
  expect(probes.loadProjects).toHaveBeenCalledOnce()
  hook.unmount()
  expect(probes.unsubscribe).toHaveBeenCalledOnce()
})

it('opens settings without rendering the workspace again and respects workspace scope', () => {
  const painted = vi.fn()
  function Workspace() {
    painted()
    return <SettingsVisibility allowWorkspace={false}>{() => <div role="dialog" />}</SettingsVisibility>
  }
  render(<Workspace />)
  act(() => useUIStore.getState().openWorkspaceSettings())
  expect(screen.queryByRole('dialog')).toBeNull()
  act(() => useUIStore.getState().toggleSettings())
  expect(screen.getByRole('dialog')).toBeTruthy()
  act(() => useUIStore.getState().toggleSettings())
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(painted).toHaveBeenCalledOnce()
})
