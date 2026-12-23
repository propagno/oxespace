// OXE-505 · The sidebar's remote hosts ask main for their list once the window is idle, not during the first render:
// the first call makes main load the remote-hosts controller (ssh2, the keychain cipher) while the window is starting.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { RemoteHostsSection } from '../src/components/Sidebar/RemoteHostsSection'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('OXE-505 · remote hosts list after the first render', () => {
  test('the list is asked for at idle, and change notifications still refresh it', async () => {
    const idle: Array<() => void> = []
    vi.stubGlobal('requestIdleCallback', (cb: () => void) => { idle.push(cb); return idle.length })
    vi.stubGlobal('cancelIdleCallback', () => undefined)
    let changed: (() => void) | null = null
    const call = vi.fn(async () => ({ ok: true, data: [] }))
    const original = window.oxe
    window.oxe = { ...(original ?? {}), remoteHosts: { call, onChanged: (cb: () => void) => { changed = cb; return () => { changed = null } } } } as never
    try {
      render(<RemoteHostsSection activeWorkspaceId={null} onActivatePane={async () => undefined} />)
      expect(call).not.toHaveBeenCalled()
      await act(async () => { idle.forEach(cb => cb()) })
      expect(call).toHaveBeenCalledWith('hosts.list')
      expect(call).toHaveBeenCalledWith('hosts.panes')
      call.mockClear()
      await act(async () => { changed?.() })
      expect(call).toHaveBeenCalledWith('hosts.list')
    } finally {
      window.oxe = original
    }
  })
})
