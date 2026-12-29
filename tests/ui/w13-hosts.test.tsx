import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { RemoteHostsSection } from '../../src/components/Sidebar/RemoteHostsSection'

const original = window.oxe
afterEach(() => { cleanup(); window.oxe = original; vi.unstubAllGlobals() })
const host = { id: 'one', name: 'Sertão', username: 'fixture', host: 'example.invalid', port: 2222, pinnedFingerprint: 'fixture', updatedAt: 1 }
const pane = { hostId: host.id, status: 'disconnected', paneId: 'ssh-panel', workspaceId: 'alpha' }

async function setup(panes: typeof pane[], response: () => Promise<unknown>) {
  let ready = () => {}
  vi.stubGlobal('requestIdleCallback', (fn: () => void) => { ready = fn; return 1 })
  vi.stubGlobal('cancelIdleCallback', vi.fn())
  const call = vi.fn(async (op: string, _input?: unknown) => {
    if (op === 'hosts.list') return { ok: true, data: [host] }
    if (op === 'hosts.panes') return { ok: true, data: panes }
    return response()
  })
  window.oxe = { remoteHosts: { call, onChanged: () => () => {} } } as never
  const activate = vi.fn(async () => {})
  const section = (id: string) => <RemoteHostsSection activeWorkspaceId={id} onActivatePane={activate} />
  const view = render(section('alpha'))
  await act(async () => ready())
  return { call, activate, switchProject: () => view.rerender(section('beta')) }
}

it('identifies the host and coalesces reconnect without opening a local terminal', async () => {
  const { call, activate } = await setup([pane], async () => ({ ok: false, error: { message: 'Offline' } }))
  expect(screen.getByText('fixture@example.invalid:2222')).toBeVisible()
  const reconnect = screen.getByRole('button', { name: /Reconnect.*Sertão/ })
  await act(async () => { reconnect.click(); reconnect.click() })
  expect(call.mock.calls.filter(([op]) => op === 'hosts.reconnectPane')).toEqual([['hosts.reconnectPane', { paneId: 'ssh-panel' }]])
  expect(screen.getByText('Offline')).toBeVisible()
  expect(activate).not.toHaveBeenCalled()
})

it('ignores a late host confirmation after the workspace changes', async () => {
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const { call, switchProject } = await setup([], async () => {
    await pending
    return { ok: false, error: { code: 'host-key-unknown', reasons: ['test'] } }
  })
  const open = screen.getByRole('button', { name: /Open remote terminal on Sertão/ })
  fireEvent.click(open)
  expect(call).toHaveBeenCalledWith('hosts.openPane', { hostId: 'one', workspaceId: 'alpha' })
  switchProject()
  await act(async () => release())
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(call.mock.calls.some(([op]) => op === 'hosts.pinFingerprint')).toBe(false)
})

it('refuses an unexpected destination before activation', async () => {
  const { activate } = await setup([], async () => ({ ok: true, data: { ...pane, hostId: 'other' } }))
  fireEvent.click(screen.getByRole('button', { name: /Open remote terminal on Sertão/ }))
  await waitFor(() => expect(screen.getByText(/SSH destination changed/)).toBeVisible())
  expect(activate).not.toHaveBeenCalled()
})
