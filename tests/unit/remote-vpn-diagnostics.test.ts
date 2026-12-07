// Front D1 · guided VPN: which step comes next, where a VPN pairing QR points, and what input it accepts.
import type { NetworkInterfaceInfo } from 'node:os'
import { describe, expect, it } from 'vitest'
import { diagnoseVpn, findVpnAdapter, pairingHost, parsePairingInput, type VpnDiagnosticsInput } from '../../electron/main/services/remote/vpn-diagnostics'
import type { RemoteFirewallStatus } from '../../shared/types/remote'

const v4 = (address: string, internal = false) => ({ address, family: 'IPv4', internal, netmask: '255.255.255.0', mac: '00:00:00:00:00:00', cidr: `${address}/24` }) as NetworkInterfaceInfo
const v6 = (address: string) => ({ address, family: 'IPv6', internal: false, netmask: 'ffff::', mac: '00:00:00:00:00:00', cidr: `${address}/64`, scopeid: 0 }) as NetworkInterfaceInfo
const LAN = { 'Wi-Fi': [v4('192.168.0.10')] }
const TAILNET = { ...LAN, Tailscale: [v6('fd7a:115c:a1e0::1'), v4('100.101.102.103')] }
const firewall = (extra: Partial<Extract<RemoteFirewallStatus, { supported: true }>> = {}): RemoteFirewallStatus => ({
  supported: true, port: 47321, ruleName: 'r', repairCommand: 'x', undoCommand: 'y', inspectionAvailable: true, ruleAllowed: true,
  blockingRuleDetected: false, ownRulePresent: true, privateFirewallEnabled: true, networkCategory: 'private', ...extra
})
const input = (extra: Partial<VpnDiagnosticsInput> = {}): VpnDiagnosticsInput => ({
  interfaces: TAILNET, allowVpn: true, listening: { addresses: ['192.168.0.10', '100.101.102.103'], port: 47321 },
  categories: new Map([['tailscale', 'private']]), firewall: firewall(), ...extra
})
const states = (result: ReturnType<typeof diagnoseVpn>) => Object.fromEntries(result.steps.map(step => [step.id, step.state]))

describe('the VPN adapter', () => {
  it('finds Tailscale first and dials its 100.64/10 address', () => {
    expect(findVpnAdapter({ wg0: [v4('10.8.0.2')], ...TAILNET })).toEqual({ name: 'Tailscale', kind: 'tailscale', address: '100.101.102.103' })
    expect(findVpnAdapter({ wg0: [v4('10.8.0.2')] })).toEqual({ name: 'wg0', kind: 'wireguard', address: '10.8.0.2' })
    expect(findVpnAdapter({ zt0: [v6('fd00::5')] })).toEqual({ name: 'zt0', kind: 'zerotier', address: 'fd00::5' })
  })
  it('ignores the LAN, internal addresses and an adapter without one to dial', () => {
    expect(findVpnAdapter(LAN)).toBeNull()
    expect(findVpnAdapter({ tailscale0: [v4('100.64.0.1', true)] })).toBeNull()
    expect(findVpnAdapter({ tailscale0: [] })).toBeNull()
  })
})

describe('the guided steps', () => {
  it('starts at installing a VPN when none is found', () => {
    const result = diagnoseVpn(input({ interfaces: LAN, allowVpn: false, listening: null, firewall: null }))
    expect(result.next).toBe('install')
    expect(result.adapter).toBeNull()
    expect(result.canPairOverVpn).toBe(false)
  })
  it('then the opt-in, then listening on the VPN', () => {
    expect(diagnoseVpn(input({ allowVpn: false, listening: { addresses: ['192.168.0.10'], port: 47321 }, firewall: null })).next).toBe('allow')
    expect(diagnoseVpn(input({ listening: null, firewall: null })).next).toBe('listen')
  })
  it('a Public VPN network or a Block rule is a warning; a missing rule is to do', () => {
    expect(states(diagnoseVpn(input({ categories: new Map([['tailscale', 'public']]) }))).firewall).toBe('warning')
    expect(states(diagnoseVpn(input({ firewall: firewall({ blockingRuleDetected: true }) }))).firewall).toBe('warning')
    const missing = diagnoseVpn(input({ firewall: firewall({ ruleAllowed: false }) }))
    expect(missing.next).toBe('firewall')
    expect(missing.canPairOverVpn).toBe(true)
  })
  it('off Windows the firewall step is done, and pairing is next once everything else is', () => {
    const result = diagnoseVpn(input({ firewall: { supported: false } }))
    expect(states(result)).toEqual({ install: 'done', allow: 'done', listen: 'done', firewall: 'done', pair: 'todo' })
    expect(result.next).toBe('pair')
    expect(result.port).toBe(47321)
  })
})

describe('the pairing QR', () => {
  const addresses = [{ address: '192.168.0.10', host: '192.168.0.10', family: 'IPv4' as const }, { address: '100.101.102.103', host: '100.101.102.103', family: 'IPv4' as const }]
  it('names the LAN by default and the VPN only where the gateway listens on it', () => {
    expect(pairingHost(addresses, 'lan', null)).toBe('192.168.0.10')
    expect(pairingHost(addresses, 'vpn', '100.101.102.103')).toBe('100.101.102.103')
    expect(pairingHost(addresses, 'vpn', '100.64.9.9')).toBeNull()
    expect(pairingHost(addresses, 'vpn', null)).toBeNull()
  })
  it('accepts nothing, {} or exactly { via }', () => {
    expect(parsePairingInput(undefined)).toBe('lan')
    expect(parsePairingInput({})).toBe('lan')
    expect(parsePairingInput({ via: 'vpn' })).toBe('vpn')
    for (const bad of ['vpn', [], { via: 'cloud' }, { via: 'vpn', host: '1.2.3.4' }, { host: '1.2.3.4' }]) expect(() => parsePairingInput(bad), JSON.stringify(bad)).toThrow('Invalid pairing input')
  })
})
