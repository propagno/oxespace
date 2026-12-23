import { app, BrowserWindow, ipcMain, safeStorage, type IpcMainInvokeEvent } from 'electron'
import type { AppDatabase } from '../db'
import type { MainMessage } from '../../../shared/messages'
import { IPC_CHANNELS } from '../../../shared/types/ipc'
import type { RemoteChange } from '../../../shared/types/remote'
import type { RemoteAgentStateHost, RemoteAgentsHost, RemoteTerminalHost, RemoteThreadHost } from '../services/remote/desktop'
import type { PaneConversationSource } from '../services/remote/pane-conversation'
import type { RemoteGateway } from '../services/remote/gateway'
import { mainLanguage } from '../i18n'
import { parseNoInput } from '../services/remote/inputs'
import { onEveryBeforeQuit } from '../before-quit'
import { channelService, onChannelChanged } from '../services/channels/channel-runtime'
import type { RemoteChannelsRead } from '../services/remote/desktop'

/** Front C/D2: the channel service as the phone may read it (no writes), or null while the beta is off. */
const remoteChannels = (): RemoteChannelsRead | null => {
  const service = channelService()
  return service ? { list: id => service.list(id), read: (id, after) => service.read(id, after), onChanged: onChannelChanged } : null
}

/**
 * Settings › Devices (B9). Every channel is the person's own action, accepted only from the app's main frame (the IPC sender guard); none is
 * an MCP tool. The gateway module loads on the first call, so a person who never opens Settings › Devices never loads
 * it, and it starts off on every launch. `hosts` are what phones may watch and do (M4, M5); the gateway gets only
 * the narrow view of them in `services/remote/desktop`.
 */
export function registerRemoteIpc(db: AppDatabase, hosts?: { threads: Promise<RemoteThreadHost>; terminals: RemoteTerminalHost; agentState: RemoteAgentStateHost; agents?: RemoteAgentsHost; paneConversations?: PaneConversationSource }): { startPairing: () => Promise<import('../../../shared/types/remote').RemotePairingOffer> } {
  let gateway: Promise<RemoteGateway> | null = null
  const send = (channel: string, payload: unknown) => {
    for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send(channel, payload)
  }
  const broadcast = (change: RemoteChange) => send(IPC_CHANNELS.remote.changed, change)
  const pairingFailed = (message: MainMessage) => send(IPC_CHANNELS.remote.pairingFailed, message)
  const load = () => gateway ??= Promise.all([
    import('../services/remote/gateway'),
    import('../services/remote/desktop'),
    import('../services/remote/text'),
    import('../services/terminal/oxed-domain-clients'),
    hosts?.threads
  ]).then(([{ RemoteGateway }, { createRemoteDesktop }, { setNativeRemoteTextScrubber }, { scrubRemoteTextNative }, threads]) => {
    setNativeRemoteTextScrubber((text, roots) => scrubRemoteTextNative(text, [...roots]).then(r => (r ? r.text : null)))
    return new RemoteGateway({ db, storage: safeStorage, broadcast, pairingFailed, ...(hosts?.paneConversations ? { paneConversations: hosts.paneConversations } : {}), ...(hosts && threads ? { desktop: createRemoteDesktop({ db, threads, terminals: hosts.terminals, agentState: hosts.agentState, agents: hosts.agents, language: () => mainLanguage() === 'pt-BR' ? 'pt-BR' : 'en', channels: remoteChannels }) } : {}) })
  })
  const handle = (channel: string, run: (gateway: RemoteGateway, input: unknown) => unknown) => {
    ipcMain.handle(channel, async (_event: IpcMainInvokeEvent, input: unknown) => {
      return run(await load(), input)
    })
  }
  const noInput = (run: (gateway: RemoteGateway) => unknown) => (gateway: RemoteGateway, input: unknown) => { parseNoInput(input); return run(gateway) }

  handle(IPC_CHANNELS.remote.status, noInput(gateway => gateway.status()))
  handle(IPC_CHANNELS.remote.devices, noInput(gateway => gateway.devices()))
  handle(IPC_CHANNELS.remote.setEnabled, (gateway, input) => gateway.setEnabled(input))
  handle(IPC_CHANNELS.remote.startPairing, (gateway, input) => gateway.startPairing(input))
  handle(IPC_CHANNELS.remote.cancelPairing, noInput(gateway => gateway.cancelPairing()))
  handle(IPC_CHANNELS.remote.answerPairing, (gateway, input) => gateway.answerPairing(input))
  handle(IPC_CHANNELS.remote.revoke, (gateway, input) => gateway.revoke(input))
  handle(IPC_CHANNELS.remote.rename, (gateway, input) => gateway.rename(input))
  handle(IPC_CHANNELS.remote.setDesktopName, (gateway, input) => gateway.setDesktopName(input))
  handle(IPC_CHANNELS.remote.setPhoneWrite, (gateway, input) => gateway.setPhoneWrite(input))
  // CR-34: the person's own "Show on phone"; never a phone command or an MCP tool.
  handle(IPC_CHANNELS.remote.setPhoneHidden, (gateway, input) => gateway.setPhoneHidden(input))
  // OXE-383: the person's own VPN opt-in; never a phone command or an MCP tool.
  handle(IPC_CHANNELS.remote.setAllowVpn, (gateway, input) => gateway.setAllowVpn(input))
  // 1.4.3 P1: the firewall check reads the port and the QR's address from the gateway; the module loads on first use.
  const firewall = (run: (module: typeof import('../services/remote/windows-firewall'), port: number | null, address: string | undefined, env: import('../services/remote/windows-firewall').FirewallEnvironment) => unknown) =>
    noInput(async gateway => {
      const listening = gateway.status().listening
      const module = await import('../services/remote/windows-firewall')
      return run(module, listening?.port ?? null, listening?.addresses[0], { platform: process.platform, enabled: module.firewallCheckEnabled(process.env, app.isPackaged), executablePath: process.execPath, systemRoot: process.env.SystemRoot })
    })
  handle(IPC_CHANNELS.remote.firewallStatus, firewall((module, port, address, env) => module.inspectFirewall(port, address, env)))
  handle(IPC_CHANNELS.remote.firewallRepair, firewall((module, port, address, env) => module.repairFirewall(port, address, env)))
  handle(IPC_CHANNELS.remote.firewallUndo, firewall((module, port, address, env) => module.undoFirewall(port, address, env)))
  // Front D1: the guided VPN steps. Read only; the firewall is read for the VPN address, not the QR's LAN one.
  handle(IPC_CHANNELS.remote.vpnDiagnostics, noInput(async gateway => {
    const [{ networkInterfaces }, vpn, profile, fw] = await Promise.all([import('node:os'), import('../services/remote/vpn-diagnostics'), import('../services/remote/network-profile'), import('../services/remote/windows-firewall')])
    const status = gateway.status(), interfaces = networkInterfaces(), adapter = vpn.findVpnAdapter(interfaces)
    const env = { platform: process.platform, enabled: fw.firewallCheckEnabled(process.env, app.isPackaged), executablePath: process.execPath, systemRoot: process.env.SystemRoot }
    const onVpn = adapter && status.listening?.addresses.includes(adapter.address)
    const [categories, firewall] = await Promise.all([profile.networkCategories(), onVpn ? fw.inspectFirewall(status.listening!.port, adapter.address, env) : null])
    return vpn.diagnoseVpn({ interfaces, allowVpn: status.allowVpn === true, listening: status.listening, categories, firewall })
  }))

  onEveryBeforeQuit(() => { void gateway?.then(loaded => loaded.stop()) })
  // The Android panel's "pair this device": the same offer the pairing screen opens, asked for from main.
  return { startPairing: async () => (await load()).startPairing() }
}
