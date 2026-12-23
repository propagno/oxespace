// Front D1 · a pairing QR that names the VPN address, for a phone away from the LAN. Loopback stands in for both
// adapters: 127.0.0.1 is the LAN, 127.0.0.2 on an adapter named like Tailscale is the VPN.
import { afterEach, describe, expect, test } from 'vitest'
import { readPairingUri } from '../../shared/remote/protocol'
import { Harness, LOOPBACK } from '../helpers/remote-gateway-harness'

const harnesses: Harness[] = []
afterEach(async () => { await Promise.all(harnesses.splice(0).map(value => value.close())) })
const VPN = { ...LOOPBACK, tailscale0: [{ address: '127.0.0.2', family: 'IPv4' as const, internal: false, netmask: '255.0.0.0', mac: '00:00:00:00:00:00', cidr: '127.0.0.2/8' }] }
const host = (uri: string) => { const read = readPairingUri(uri); if (!read.ok) throw new Error('unreadable QR'); return read.qr.host }
const make = (allowVpn: boolean) => {
  const h = new Harness({ interfaces: () => VPN, isAllowedAddress: address => address === '127.0.0.1' || address === '127.0.0.2', allowVpnAddresses: () => allowVpn })
  harnesses.push(h)
  return h
}

describe('front D1 · pairing over the VPN', () => {
  test('names the VPN address when asked, and the LAN otherwise', async () => {
    const h = make(true)
    await h.enable()
    expect(h.gateway.status().listening?.addresses).toEqual(['127.0.0.1', '127.0.0.2'])
    expect(host(h.gateway.startPairing({ via: 'vpn' }).uri)).toBe('127.0.0.2')
    expect(host(h.gateway.startPairing().uri)).toBe('127.0.0.1')
  })

  test('refuses a VPN pairing while the gateway does not listen on the VPN, before any code is made', async () => {
    const h = make(false)
    await h.enable()
    expect(() => h.gateway.startPairing({ via: 'vpn' })).toThrow('Not listening on a VPN')
    const audits = h.db.prepare("SELECT COUNT(*) AS n FROM remote_audit WHERE action = 'pairing-start'").get() as { n: number }
    expect(audits.n).toBe(0)
    expect(() => h.gateway.startPairing({ via: 'cloud' })).toThrow('Invalid pairing input')
  })
})
