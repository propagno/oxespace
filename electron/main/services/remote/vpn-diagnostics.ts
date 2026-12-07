import type { NetworkInterfaceInfo } from 'node:os'
import type { RemoteFirewallNetwork, RemoteFirewallStatus, RemoteNetworkCategory, RemoteVpnDiagnostics, RemoteVpnKind, RemoteVpnStep } from '../../../../shared/types/remote'
import { isCgnatAddress, VPN_ADAPTER, type ListenAddress } from './network'

/**
 * Guided VPN (front D1): reaching this computer from a phone outside the LAN through the person's own VPN (Tailscale,
 * WireGuard, ZeroTier), with no relay or cloud of ours. Read only: it looks at this computer's adapters, the opt-in,
 * where the gateway listens and the firewall, and names the next step. Nothing here changes a setting, and the
 * firewall repair stays the person's click through UAC. Adapter names are local facts; no address leaves this computer.
 */

const kindOf = (name: string): RemoteVpnKind =>
  /^tailscale/i.test(name) ? 'tailscale' : /^(?:wg|wireguard)/i.test(name) ? 'wireguard' : /^(?:zerotier|zt)/i.test(name) ? 'zerotier' : 'other'

/** The address a phone on the VPN dials: the adapter's 100.64/10 one, else its IPv4, else its IPv6 unique local one. */
function vpnAddressOf(entries: readonly NetworkInterfaceInfo[]): string | null {
  const live = entries.filter(entry => !entry.internal)
  return live.find(entry => isCgnatAddress(entry.address))?.address
    ?? live.find(entry => entry.family === 'IPv4')?.address
    ?? live.find(entry => entry.family === 'IPv6' && /^f[cd]/i.test(entry.address))?.address
    ?? null
}

/** The first VPN adapter with an address a phone can dial (Tailscale first), or null. */
export function findVpnAdapter(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>): { name: string; kind: RemoteVpnKind; address: string } | null {
  const found = Object.entries(interfaces)
    .filter(([name]) => VPN_ADAPTER.test(name))
    .map(([name, entries]) => ({ name, kind: kindOf(name), address: vpnAddressOf(entries ?? []) }))
    .filter((entry): entry is { name: string; kind: RemoteVpnKind; address: string } => entry.address !== null)
  return found.find(entry => entry.kind === 'tailscale') ?? found[0] ?? null
}

/**
 * Where a pairing QR points. `via: 'vpn'` names the VPN address the gateway listens on, so a phone away from the LAN
 * can pair; null when the gateway does not listen on one (the opt-in is off or no VPN is up). Otherwise the LAN first.
 */
export function pairingHost(addresses: readonly ListenAddress[], via: 'lan' | 'vpn', vpnAddress: string | null): string | null {
  if (via === 'lan') return addresses[0]?.address ?? null
  return vpnAddress && addresses.some(entry => entry.address === vpnAddress) ? vpnAddress : null
}

/** `{}` or `{ via: 'lan' | 'vpn' }`; anything else is refused before a code is made. */
export function parsePairingInput(value: unknown): 'lan' | 'vpn' {
  if (value === undefined || value === null) return 'lan'
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid pairing input')
  const keys = Object.keys(value), via = (value as { via?: unknown }).via
  if (!keys.length) return 'lan'
  if (keys.length !== 1 || keys[0] !== 'via' || (via !== 'lan' && via !== 'vpn')) throw new Error('Invalid pairing input')
  return via
}

export interface VpnDiagnosticsInput {
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>
  allowVpn: boolean
  /** Where the gateway listens, or null while it is off. */
  listening: { addresses: readonly string[]; port: number } | null
  /** Windows' network category per adapter (lower-case name); empty elsewhere. */
  categories: ReadonlyMap<string, RemoteNetworkCategory>
  /** The firewall read for the VPN address; null when not read (no VPN, gateway off) or `supported: false`. */
  firewall: RemoteFirewallStatus | null
}

/** The firewall step for the VPN adapter: a Block rule or a Public profile is a warning; a missing rule is to do. */
function firewallStep(firewall: RemoteFirewallStatus | null, category: RemoteFirewallNetwork): RemoteVpnStep['state'] {
  if (!firewall?.supported) return 'done' // off Windows, a development build: nothing to check
  if (firewall.blockingRuleDetected || category === 'public') return 'warning'
  return firewall.ruleAllowed ? 'done' : 'todo'
}

export function diagnoseVpn(input: VpnDiagnosticsInput): RemoteVpnDiagnostics {
  const adapter = findVpnAdapter(input.interfaces)
  const category: RemoteFirewallNetwork = adapter ? input.categories.get(adapter.name.toLowerCase()) ?? 'unknown' : 'unknown'
  const listeningOnVpn = Boolean(adapter && input.listening?.addresses.includes(adapter.address))
  const steps: RemoteVpnStep[] = [
    { id: 'install', state: adapter ? 'done' : 'todo' },
    { id: 'allow', state: input.allowVpn ? 'done' : 'todo' },
    { id: 'listen', state: listeningOnVpn ? 'done' : 'todo' },
    { id: 'firewall', state: listeningOnVpn ? firewallStep(input.firewall, category) : 'todo' },
    { id: 'pair', state: 'todo' }
  ]
  // Steps are in order: the first one not done is the next, and `pair` becomes the next once the rest are done.
  const next = steps.find(step => step.state !== 'done')!.id
  return {
    adapter: adapter ? { name: adapter.name, kind: adapter.kind, address: adapter.address } : null,
    allowVpn: input.allowVpn,
    listeningOnVpn,
    networkCategory: category,
    ...(input.listening ? { port: input.listening.port } : {}),
    steps,
    next,
    canPairOverVpn: listeningOnVpn
  }
}
