// Front D1 · the guided VPN panel in Settings › Devices: read only, the next step marked, hidden without the read.
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DevicesVpn } from '../src/components/Settings/DevicesVpn'
import type { RemoteVpnDiagnostics } from '../shared/types/remote'

const result = (extra: Partial<RemoteVpnDiagnostics> = {}): RemoteVpnDiagnostics => ({
  adapter: { name: 'Tailscale', kind: 'tailscale', address: '100.101.102.103' }, allowVpn: false, listeningOnVpn: false, networkCategory: 'private', port: 47321,
  steps: [{ id: 'install', state: 'done' }, { id: 'allow', state: 'todo' }, { id: 'listen', state: 'todo' }, { id: 'firewall', state: 'todo' }, { id: 'pair', state: 'todo' }],
  next: 'allow', canPairOverVpn: false, ...extra
})
const stub = (remote: object | undefined) => { Object.defineProperty(window, 'oxe', { value: remote ? { remote } : undefined, configurable: true, writable: true }) }
afterEach(() => { cleanup(); stub(undefined) })

describe('guided VPN panel', () => {
  it('lists the steps with the next one marked, and names the VPN it found', async () => {
    stub({ vpnDiagnostics: vi.fn().mockResolvedValue(result()) })
    const onChange = vi.fn()
    render(<DevicesVpn allowVpn={false} listening onChange={onChange} />)
    const panel = await screen.findByTestId('devices-vpn')
    expect(panel.querySelector('[data-step="allow"]')).toHaveAttribute('aria-current', 'step')
    expect(panel.querySelector('[data-step="install"]')).toHaveAttribute('data-state', 'done')
    expect(screen.getByText('Found Tailscale at 100.101.102.103.')).toBeInTheDocument()
    expect(onChange).toHaveBeenCalledWith(false)
  })

  it('explains a Public VPN network, and reads again on demand', async () => {
    const read = vi.fn().mockResolvedValue(result({ networkCategory: 'public', listeningOnVpn: true, canPairOverVpn: true, next: 'firewall',
      steps: [{ id: 'install', state: 'done' }, { id: 'allow', state: 'done' }, { id: 'listen', state: 'done' }, { id: 'firewall', state: 'warning' }, { id: 'pair', state: 'todo' }] }))
    stub({ vpnDiagnostics: read })
    const onChange = vi.fn()
    render(<DevicesVpn allowVpn listening onChange={onChange} />)
    expect(await screen.findByText(/calls the VPN network Public/)).toBeInTheDocument()
    expect(onChange).toHaveBeenCalledWith(true)
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }))
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  })

  it('shows nothing in an app without the read, or when it fails', async () => {
    stub({})
    const { container, unmount } = render(<DevicesVpn allowVpn={false} listening={false} />)
    expect(container).toBeEmptyDOMElement()
    unmount()
    stub({ vpnDiagnostics: vi.fn().mockRejectedValue(new Error('x')) })
    const onChange = vi.fn()
    const second = render(<DevicesVpn allowVpn={false} listening={false} onChange={onChange} />)
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(false))
    expect(second.container).toBeEmptyDOMElement()
  })
})
