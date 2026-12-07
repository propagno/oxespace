import { describe, expect, it, vi } from 'vitest'
import { TOOL_REGISTRY } from '../electron/main/mcp-internal/tool-registry'
import { createOxeApi, type PreloadIpc } from '../electron/preload/api'
import { FORBIDDEN_CAPABILITIES, MCP_COVERAGE } from '../shared/mcp-coverage'
import { IPC_CHANNELS } from '../shared/types/ipc'
import { mainMessage, type MessageParams } from '../shared/messages'
import {
  REMOTE_DEFAULT_DESKTOP_NAME, REMOTE_MAX_DESKTOP_NAME_LENGTH, REMOTE_MIN_PORT, REMOTE_PAIRING_FAILURE_REASONS, type RemoteGatewayStatus, type RemotePairingFailureReason
} from '../shared/types/remote'


const ACTIONS = ['setEnabled', 'startPairing', 'cancelPairing', 'answerPairing', 'revoke', 'rename', 'setDesktopName', 'setPhoneWrite', 'setPhoneHidden', 'setAllowVpn', 'firewallStatus', 'firewallRepair', 'firewallUndo', 'vpnDiagnostics'] as const

describe('Settings › Devices contract (remote.*)', () => {
  it('uses stable channel names', () => {
    expect(IPC_CHANNELS.remote).toEqual({
      status: 'remote:status', devices: 'remote:devices', changed: 'remote:changed', setEnabled: 'remote:set-enabled', startPairing: 'remote:start-pairing',
      cancelPairing: 'remote:cancel-pairing', answerPairing: 'remote:answer-pairing', revoke: 'remote:revoke', rename: 'remote:rename',
      setDesktopName: 'remote:set-desktop-name', setPhoneWrite: 'remote:set-phone-write', setPhoneHidden: 'remote:set-phone-hidden', setAllowVpn: 'remote:set-allow-vpn', pairingFailed: 'remote:pairing-failed',
      firewallStatus: 'remote:firewall-status', firewallRepair: 'remote:firewall-repair', firewallUndo: 'remote:firewall-undo', vpnDiagnostics: 'remote:vpn-diagnostics'
    })
  })

  it('keeps every action with the person: forbidden to MCP, and no tool reaches the gateway', () => {
    expect(FORBIDDEN_CAPABILITIES).toContain('remote.gateway_admin')
    const admin = MCP_COVERAGE['remote.gateway_admin']
    expect('forbidden' in admin && !('tools' in admin)).toBe(true)
    expect(admin.ipc).toEqual(ACTIONS.map(action => `remote.${action}`))
    const read = MCP_COVERAGE['remote.devices_read']
    expect('excluded' in read && !('tools' in read)).toBe(true)
    // F5 A52: oxespace_device_screenshot is the local adb read tool; the remote gateway still has none.
    expect(TOOL_REGISTRY.map(entry => entry.descriptor.name).filter(name => /remote|device|pair|gateway/i.test(name))).toEqual(['oxespace_device_screenshot'])
  })

  it('refuses ports the system reserves, and shows phones a chosen name, never the host name', () => {
    expect(REMOTE_MIN_PORT).toBe(1024)
    expect(REMOTE_DEFAULT_DESKTOP_NAME).toBe('OXESpace')
    expect(REMOTE_MAX_DESKTOP_NAME_LENGTH).toBe(32)
  })

  it('exposes each channel through the preload, and nothing else', async () => {
    const ipc: PreloadIpc = { invoke: vi.fn().mockResolvedValue(undefined), on: vi.fn(), removeListener: vi.fn() }
    const remote = createOxeApi(ipc).remote!
    await remote.status()
    await remote.devices()
    await remote.setEnabled({ enabled: true, port: 47_321 })
    await remote.startPairing()
    await remote.startPairing({ via: 'vpn' })
    await remote.cancelPairing()
    await remote.answerPairing({ promptId: 'p', accept: true })
    await remote.revoke({ deviceId: 'd' })
    await remote.rename({ deviceId: 'd', name: 'Phone' })
    await remote.setDesktopName({ name: 'Estudos' })
    await remote.setPhoneWrite({ paneId: 'p1', allowed: true })
    await remote.setPhoneHidden!({ paneId: 'p1', hidden: true })
    await remote.setAllowVpn!({ allowed: true })
    await remote.firewallStatus!()
    await remote.firewallRepair!()
    await remote.firewallUndo!()
    await remote.vpnDiagnostics!()
    expect(vi.mocked(ipc.invoke).mock.calls).toEqual([
      [IPC_CHANNELS.remote.status], [IPC_CHANNELS.remote.devices], [IPC_CHANNELS.remote.setEnabled, { enabled: true, port: 47_321 }],
      [IPC_CHANNELS.remote.startPairing], [IPC_CHANNELS.remote.startPairing, { via: 'vpn' }], [IPC_CHANNELS.remote.cancelPairing], [IPC_CHANNELS.remote.answerPairing, { promptId: 'p', accept: true }],
      [IPC_CHANNELS.remote.revoke, { deviceId: 'd' }], [IPC_CHANNELS.remote.rename, { deviceId: 'd', name: 'Phone' }],
      [IPC_CHANNELS.remote.setDesktopName, { name: 'Estudos' }],
      [IPC_CHANNELS.remote.setPhoneWrite, { paneId: 'p1', allowed: true }],
      [IPC_CHANNELS.remote.setPhoneHidden, { paneId: 'p1', hidden: true }],
      [IPC_CHANNELS.remote.setAllowVpn, { allowed: true }],
      // 1.4.3 P1: no input at all; main reads the port and the program itself.
      [IPC_CHANNELS.remote.firewallStatus], [IPC_CHANNELS.remote.firewallRepair], [IPC_CHANNELS.remote.firewallUndo],
      // Front D1: read only, no input.
      [IPC_CHANNELS.remote.vpnDiagnostics]
    ])
    remote.onChanged(vi.fn())
    expect(ipc.on).toHaveBeenCalledWith(IPC_CHANNELS.remote.changed, expect.any(Function))
    expect(Object.keys(remote).sort()).toEqual(['answerPairing', 'cancelPairing', 'devices', 'firewallRepair', 'firewallStatus', 'firewallUndo', 'onChanged', 'onPairingFailed', 'rename', 'revoke', 'setAllowVpn', 'setDesktopName', 'setEnabled', 'setPhoneHidden', 'setPhoneWrite', 'startPairing', 'status', 'vpnDiagnostics'])
  })

  it('hands a failed pairing to the window as a C3 message, and stops when unsubscribed', () => {
    const ipc: PreloadIpc = { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() }
    const listener = vi.fn()
    const stop = createOxeApi(ipc).remote!.onPairingFailed(listener)
    const [[channel, wrapped]] = vi.mocked(ipc.on).mock.calls
    expect(channel).toBe(IPC_CHANNELS.remote.pairingFailed)
    const message = mainMessage('remote.pairing.failed', { reason: 'expired' })
    wrapped({} as never, message)
    expect(listener).toHaveBeenCalledWith(message)
    stop()
    expect(ipc.removeListener).toHaveBeenCalledWith(IPC_CHANNELS.remote.pairingFailed, wrapped)
  })

  it('names the reasons a pairing can fail for, the same as the message code carries', () => {
    expect([...REMOTE_PAIRING_FAILURE_REASONS]).toEqual(['invalid', 'expired', 'refused', 'limit', 'peer-closed', 'reserved-name', 'no-contact'])
    const reasons: Array<MessageParams['remote.pairing.failed']['reason']> = [...REMOTE_PAIRING_FAILURE_REASONS]
    const back: RemotePairingFailureReason[] = reasons
    expect(back).toHaveLength(7)
  })

  it('reports whether the gateway ever listened, as part of every status', () => {
    const status: RemoteGatewayStatus = {
      enabled: false, desktopName: REMOTE_DEFAULT_DESKTOP_NAME, listening: null, fingerprint: null, devices: 0, maxDevices: 5, phoneWritePanes: [], listenedBefore: false
    }
    expect(Object.keys(status)).toContain('listenedBefore')
  })
})
