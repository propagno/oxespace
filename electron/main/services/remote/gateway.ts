import { createHash, randomBytes, type KeyObject, type X509Certificate } from 'node:crypto'
import https from 'node:https'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import type { Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { WebSocketServer } from 'ws'
import type { AppDatabase } from '../../db'
import { mainMessage, type MainMessage } from '../../../../shared/messages'
import { MainMessageError } from '../../ipc/main-message-error'
import {
  isHelloChallenge, pairingUri, pairingVerification, REMOTE_LIMITS, REMOTE_PAIRING_PATH, REMOTE_PROTOCOL_VERSION, REMOTE_WS_PATH,
  type RemoteAuthFrame, type RemoteCommand, type RemoteErrorReason, type RemotePairingErrorCode, type RemotePairResponse, type RemoteSubscription
} from '../../../../shared/remote/protocol'
import {
  REMOTE_DEFAULT_DESKTOP_NAME, REMOTE_MIN_PORT, type RemoteChange, type RemoteDevice, type RemoteGatewayStatus, type RemoteNetworkCategory, type RemotePairingFailureReason, type RemotePairingOffer
} from '../../../../shared/types/remote'
import { createSecretCipher, type SafeStorageLike } from '../oxequery/secret-cipher'
import { certificateFingerprint, createGatewayCertificate, decodeKeyDer, encodeKeyDer, readCertificateDer, readPrivateKeyDer } from './certificate'
import { auditDetail, RemoteCommands } from './commands'
import { mentionsForbidden, RemoteConnection, type AuthOutcome, type ConnectionHost, type RemoteCommandAnswer, type RemoteTopicSource } from './connection'
import type { RemoteDesktop } from './desktop'
import {
  AUTH_FAILURE_AUDITS_PER_MINUTE, buildGatewayStatus, buildRemoteDevices, checkConnectionLimits, closeServer, gatePaneTopic,
  GatewayStartError, gatewayStartFailureReason, json, MAX_CONNECTIONS, notePaneSubscribe, PAIRING_FAILURE_REASON,
  PAIRING_FAILURES_SHOWN_PER_MINUTE, PAIRING_STATUS, paneSubscribeAnswer, parseSetPhoneHiddenInput, readValidatedPairRequest,
  revokedAuthAnswer, shouldAuditRateLimit, shouldWriteLastSeen, signedInDetails, takeCommandSlot, takeMinuteQuota,
  UNUSED_PAIRING_TTL_MS, type MinuteWindow
} from './gateway-helpers'
import {
  deviceNotFound, parseAnswerPairingInput, parseDesktopNameInput, parseDeviceId, parseDeviceInput, parseRenameInput, parseSetEnabledInput, parseSetPhoneWriteInput
} from './inputs'
import { isPrivateAddress, listenAddresses, peerAddress, preferRoute, vpnPeerAllowed, type ListenAddress } from './network'
import { defaultRouteAddress, interfaceOf, networkCategories } from './network-profile'
import { PAIRING_PROMPT_TIMEOUT_MS, PairingDesk } from './pairing'
import { RemoteStore, TooManyDevicesError, type DeviceRecord } from './store'
import { parseAllowVpnInput, remoteVpnAllowed, setRemoteVpnAllowed } from './vpn-setting'
import { findVpnAdapter, pairingHost, parsePairingInput } from './vpn-diagnostics'
import { createTopics } from './topics'
import { paneConversationsFor, paneConversationTopic, type PaneConversationSource } from './pane-conversation'
import { AccessTokens, sameSecret, tokenProofAccepted, verifyRefreshSignature } from './tokens'
import { frameSocket, refuseUpgrade, upgradeRefusal, WS_CLOSE } from './websocket'

export { UNUSED_PAIRING_TTL_MS }

/**
 * The desktop side of the remote gateway (B9 · M1–M3): HTTPS and WSS on one port, on private interfaces only, off
 * until the person turns it on in Settings › Devices, and off again on every launch. `POST /pair` pairs a phone after
 * the person accepts on screen; the WebSocket at `REMOTE_WS_PATH` (`/v1/ws`) speaks the C5 protocol, framed by `ws`.
 *
 * Nothing here can reach the internal MCP server, agent executions or accounts: the gateway is built from the database,
 * `safeStorage` and the `RemoteDesktop` it is given (M4 topics, M5 commands), and nothing else.
 */

export interface RemoteGatewayDeps {
  db: AppDatabase
  storage: SafeStorageLike
  broadcast(change: RemoteChange): void
  /** A phone's pairing attempt failed: `remote.pairing.failed` with its reason only, never who or where. */
  pairingFailed?(message: MainMessage): void
  now?: () => number
  interfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>
  /** Which interface addresses may be listened on; private ones only, unless a test says otherwise. */
  isAllowedAddress?: (address: string) => boolean
  /** OXE-383: the person's opt-in to a VPN adapter's 100.64/10 address (Tailscale, WireGuard). Off when absent. */
  allowVpnAddresses?: () => boolean
  promptTimeoutMs?: number
  /** Windows' network category per interface alias (lower case); a read-only PowerShell query by default. */
  networkCategories?: () => Promise<Map<string, RemoteNetworkCategory>>
  /** How long a shown code is watched for `no-contact`; until it expires by default (tests shorten it). */
  offerWatchMs?: number
  /** The local address of the default route, for the QR; a UDP socket that sends nothing by default. */
  routeAddress?: () => Promise<string | null>
  /** B9.2: how long a pairing may go unused; `UNUSED_PAIRING_TTL_MS` by default (tests shorten it). */
  unusedPairingTtlMs?: number
  /** What phones may watch and do (M4, M5). Without it no topic has data and every command is `forbidden`. */
  desktop?: RemoteDesktop
  /** Overrides of single topic sources (tests). */
  topics?: Partial<Record<RemoteSubscription, RemoteTopicSource>>
  /** Topic timings, for tests. */
  topicTiming?: { pollMs?: number; debounceMs?: number; flushMs?: number }
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  /** Connection slots, for tests. */
  limits?: { connections?: number; unauthenticatedPerAddress?: number; unauthenticated?: number }
  /** BE-A46-c5: pane agents' conversations; read from the database's recorded sessions by default (with a desktop). */
  paneConversations?: PaneConversationSource
}

interface Running {
  port: number
  addresses: ListenAddress[]
  servers: https.Server[]
  fingerprint: string
  tokens: AccessTokens
}

interface GatewayMaterial { certificate: X509Certificate; key: KeyObject; fingerprint: string }

export class RemoteGateway implements ConnectionHost {
  private readonly store: RemoteStore
  private readonly pairing: PairingDesk
  private running: Running | null = null
  private error: RemoteGatewayStatus['error']
  private queue: Promise<unknown> = Promise.resolve()
  private readonly connections = new Set<RemoteConnection>()
  private readonly sockets = new Set<Duplex>()
  private readonly commandTimes = new Map<string, number[]>()
  private readonly lastSeenWrite = new Map<string, number>()
  private readonly authAudits: MinuteWindow = { windowStart: 0, count: 0 }
  private readonly pairingFailuresShown: MinuteWindow = { windowStart: 0, count: 0 }
  /** The network profile of the interface the QR names, read when the gateway starts and when a code is shown. */
  private network: RemoteGatewayStatus['network']
  /** The code on screen: whether any request reached the pairing path while it was shown, and when it lapses. */
  private offerWatch: { contacted: boolean; timer: ReturnType<typeof setTimeout> } | null = null
  /** Panes the person let phones type into: in memory only, so off on every launch, and never set by a phone or MCP. */
  private readonly phoneWritePanes = new Set<string>()
  /** CR-34: panes kept off the phone entirely (shown by default: no row). Persisted per pane; set only from the window. */
  private readonly phoneHiddenPanes: Set<string>
  /** CR-34: how to end each open terminal or paneConversation stream, by pane. */
  private readonly paneStreams = new Map<string, Set<() => void>>()
  /** B9.2: devices paired on this launch that have not signed in yet, and when they lapse. In memory only. */
  /** A paused entry (the gateway is off) has no timer and never lapses until the gateway is on again (T96). */
  private readonly unused = new Map<string, { expiresAt: number; timer: ReturnType<typeof setTimeout> | null }>()
  private readonly workspaceListeners = new Set<() => void>()
  private readonly rateLimitAudited = new Map<string, number>()
  private readonly topics: Partial<Record<RemoteSubscription, RemoteTopicSource>>
  private readonly commands: RemoteCommands | null
  private readonly conversations: PaneConversationSource | undefined
  /** Signs access tokens. Made at each launch and kept only in memory: a restart ends every access token, never a pairing. */
  private readonly tokenKey = randomBytes(32)
  /** Front D3: devices that listed `auth.pop.v1` while this gateway runs; their tokens need a proof (tokens die with it). */
  private readonly popDevices = new Set<string>()
  /** `ws` with compression off and the C5 frame cap; it never listens itself, upgrades are handed to it. */
  private readonly websockets = new WebSocketServer({ noServer: true, maxPayload: REMOTE_LIMITS.maxFrameBytes, perMessageDeflate: false, clientTracking: false })

  constructor(private readonly deps: RemoteGatewayDeps) {
    this.store = new RemoteStore(deps.db, this.now)
    this.phoneHiddenPanes = new Set(this.store.hiddenPanes())
    this.pairing = new PairingDesk(this.now, deps.promptTimeoutMs ?? PAIRING_PROMPT_TIMEOUT_MS, prompt => this.deps.broadcast({ pairing: prompt }))
    this.store.pruneAudit()
    // A failing read here must not take the gateway down for the whole run (it is built once, on first use).
    try { this.expireUnusedAtLaunch() } catch { /* the in-memory watch still covers what this launch pairs */ }
    const desktop = deps.desktop
    const conversations = deps.paneConversations ?? (desktop ? paneConversationsFor(deps.db, () => desktop.roots()) : undefined)
    this.conversations = conversations
    this.topics = {
      ...(desktop ? createTopics({
        desktop, phoneWrite: () => this.phoneWritePanes, phoneHidden: () => this.phoneHiddenPanes, ...deps.topicTiming,
        ...(conversations ? { paneConversation: (paneId: string) => conversations.has(paneId) } : {}),
        onWorkspacesChanged: listener => { this.workspaceListeners.add(listener); return () => { this.workspaceListeners.delete(listener) } }
      }) : {}),
      ...(conversations ? { paneConversation: paneConversationTopic(conversations) } : {}),
      ...deps.topics
    }
    // CR-34: a hidden pane has no terminal stream and no conversation; an open one ends when the pane is hidden.
    const built = this.topics
    this.topics = {
      ...built,
      ...(built.terminal ? { terminal: gatePaneTopic(built.terminal, true, this.phoneHiddenPanes, this.paneStreams) } : {}),
      ...(built.paneConversation ? { paneConversation: gatePaneTopic(built.paneConversation, false, this.phoneHiddenPanes, this.paneStreams) } : {})
    }
    this.commands = desktop ? new RemoteCommands({ desktop, now: this.now, phoneWrite: () => this.phoneWritePanes, phoneHidden: () => this.phoneHiddenPanes, ...(conversations ? { paneConversations: conversations } : {}) }) : null
  }

  readonly now = (): number => (this.deps.now ?? Date.now)()

  /** What phones see in `hello` and the QR: "OXESpace" or the person's choice, never the host name. */
  get desktopName(): string {
    return this.store.settings().desktopName ?? REMOTE_DEFAULT_DESKTOP_NAME
  }

  // ---- The window's channels ----------------------------------------------------------------------------------

  status(): RemoteGatewayStatus {
    const settings = this.store.settings()
    return buildGatewayStatus({
      running: this.running,
      desktopName: this.desktopName,
      certificateDer: settings.certificateDer,
      activeDevices: this.store.activeCount(),
      phoneWritePanes: this.phoneWritePanes,
      phoneHiddenPanes: this.phoneHiddenPanes,
      allowVpn: remoteVpnAllowed(this.deps.db),
      listenedBefore: settings.listenedBefore,
      network: this.network,
      pendingPairing: this.pairing.current() ?? undefined,
      error: this.error
    })
  }

  devices(): RemoteDevice[] {
    return buildRemoteDevices(this.store.devices(), this.connections)
  }

  async setEnabled(value: unknown): Promise<RemoteGatewayStatus> {
    const input = parseSetEnabledInput(value)
    return this.serialize(async () => {
      if (!input.enabled) {
        await this.shutdown('person')
        this.error = undefined
        // Turning it off also takes back every pane the phone could type into.
        this.clearPhoneWrite()
      } else {
        const port = input.port ?? this.store.settings().port
        if (this.running?.port !== port) {
          await this.shutdown('restart')
          try {
            if (port < REMOTE_MIN_PORT) throw new GatewayStartError(mainMessage('remote.port.privileged', { port }))
            this.running = await this.start(port)
            this.error = undefined
            this.refreshNetwork()
            this.resumeUnused()
            this.store.savePort(port)
            this.store.markListened()
            this.store.audit({ action: 'enable', outcome: 'ok', detail: `port ${port}` })
          } catch (caught) {
            this.error = gatewayStartFailureReason(caught)
            this.store.audit({ action: 'enable', outcome: 'failed', detail: this.error.code })
          }
        }
      }
      const status = this.status()
      this.deps.broadcast({ status, devices: this.devices() })
      return status
    })
  }

  /** OXE-383: "Also reach this computer over a VPN", off by default; stored, audited, and applied by listening again. */
  async setAllowVpn(value: unknown): Promise<RemoteGatewayStatus> {
    const allowed = parseAllowVpnInput(value)
    return this.serialize(async () => {
      const port = this.running?.port
      if (allowed !== remoteVpnAllowed(this.deps.db)) {
        setRemoteVpnAllowed(this.deps.db, allowed)
        this.store.audit({ action: 'vpn', outcome: allowed ? 'on' : 'off' })
        // Every open connection closes, so no VPN peer stays connected once it is off; then it listens again.
        if (port !== undefined) {
          await this.shutdown('restart')
          try { this.running = await this.start(port); this.error = undefined; this.refreshNetwork(); this.resumeUnused() } catch (caught) {
            this.error = gatewayStartFailureReason(caught)
            this.store.audit({ action: 'enable', outcome: 'failed', detail: this.error.code })
          }
        }
      }
      const status = this.status()
      this.deps.broadcast({ status, devices: this.devices() })
      return status
    })
  }

  startPairing(value?: unknown): RemotePairingOffer {
    const via = parsePairingInput(value), running = this.running
    if (!running) throw new MainMessageError(mainMessage('remote.gateway.offline', {}), 'Turn the gateway on first')
    // Front D1: `via: 'vpn'` names the VPN address, for a phone away from the LAN; checked before a code is made.
    const host = pairingHost(running.addresses, via, via === 'vpn' ? findVpnAdapter((this.deps.interfaces ?? networkInterfaces)())?.address ?? null : null)
    if (!host) throw new MainMessageError(mainMessage('remote.pairing.noVpn', {}), 'Not listening on a VPN')
    if (this.store.activeCount() >= REMOTE_LIMITS.maxDevices) {
      throw new MainMessageError(mainMessage('remote.pairing.limit', { max: REMOTE_LIMITS.maxDevices }), 'Too many devices')
    }
    const { code, expiresAt } = this.pairing.start()
    this.store.audit({ action: 'pairing-start', outcome: 'ok' })
    this.watchOffer(expiresAt)
    // The profile can change while the gateway runs (another Wi-Fi); read it again, then tell the window.
    this.refreshNetwork()
    // `exp` only tells the phone how long the code lasts; PairingDesk still decides whether it is valid.
    return { uri: pairingUri({ v: REMOTE_PROTOCOL_VERSION, host, port: running.port, fp: running.fingerprint, code, name: this.desktopName, exp: expiresAt }), expiresAt }
  }

  cancelPairing(): void {
    this.stopOfferWatch()
    if (this.pairing.cancel()) this.store.audit({ action: 'pairing-cancel', outcome: 'ok' })
  }

  /**
   * A code that lapses without any request reaching the pairing path tells the window `no-contact`: the phone never got
   * here (a firewall, a Public network, another network). Without it the person sees nothing happen.
   */
  private watchOffer(expiresAt: number): void {
    this.stopOfferWatch()
    const timer = setTimeout(() => {
      const watch = this.offerWatch
      this.offerWatch = null
      if (watch && !watch.contacted && this.running) this.tellPairingFailed('no-contact')
    }, this.deps.offerWatchMs ?? Math.max(0, expiresAt - this.now()))
    timer.unref?.()
    this.offerWatch = { contacted: false, timer }
  }

  private stopOfferWatch(): void {
    if (this.offerWatch) clearTimeout(this.offerWatch.timer)
    this.offerWatch = null
  }

  /**
   * Reads the network profile in the background, then tells the window. Never awaited: a slow or failing read
   * (PowerShell can take seconds) never delays switching the gateway on or showing a code.
   */
  private refreshNetwork(): void {
    const running = this.running
    void this.readNetwork().then(() => {
      if (this.running !== running) return
      try { this.deps.broadcast({ status: this.status() }) } catch { /* a closed window */ }
    }, () => undefined)
  }

  /** Reads the network profile of the interface the QR names. Never throws, never changes anything. */
  private async readNetwork(): Promise<void> {
    const running = this.running
    if (!running) { this.network = undefined; return }
    const interfaces = (this.deps.interfaces ?? networkInterfaces)()
    const name = interfaceOf(running.addresses[0].address, interfaces)
    const categories = await (this.deps.networkCategories ?? (() => networkCategories(this.deps.platform ?? process.platform)))().catch(() => new Map<string, RemoteNetworkCategory>())
    const category = name ? categories.get(name.toLowerCase()) : undefined
    if (this.running !== running) return
    this.network = name && category ? { interfaceName: name, category } : undefined
  }

  answerPairing(value: unknown): void {
    const input = parseAnswerPairingInput(value)
    this.pairing.answer(input.promptId, input.accept)
  }

  revoke(value: unknown): void {
    const { deviceId } = parseDeviceInput(value)
    if (!this.store.revoke(deviceId)) throw deviceNotFound()
    this.forgetUnused(deviceId)
    for (const connection of this.connections) if (connection.deviceId === deviceId) connection.revoke()
    this.commandTimes.delete(deviceId)
    this.commands?.forget(deviceId)
    this.store.audit({ action: 'revoke', outcome: 'ok', deviceId })
    this.deps.broadcast({ devices: this.devices(), status: this.status() })
  }

  rename(value: unknown): RemoteDevice {
    const { deviceId, name } = parseRenameInput(value)
    if (!this.store.rename(deviceId, name)) throw deviceNotFound()
    this.store.audit({ action: 'rename', outcome: 'ok', deviceId })
    const devices = this.devices()
    this.deps.broadcast({ devices })
    return devices.find(device => device.deviceId === deviceId)!
  }

  setDesktopName(value: unknown): RemoteGatewayStatus {
    const { name } = parseDesktopNameInput(value)
    this.store.saveDesktopName(name)
    this.store.audit({ action: 'desktop-name', outcome: name === null ? 'default' : 'set' })
    const status = this.status()
    this.deps.broadcast({ status })
    return status
  }

  /** Lets phones type into one pane, or stops it. The window's own action: never a phone command or an MCP tool. */
  setPhoneWrite(value: unknown): RemoteGatewayStatus {
    const { paneId, allowed } = parseSetPhoneWriteInput(value)
    // CR-34: a pane kept off the phone cannot be typed into from it either; show it first.
    if (allowed && this.phoneHiddenPanes.has(paneId)) return this.status()
    const changed = allowed !== this.phoneWritePanes.has(paneId)
    if (allowed) this.phoneWritePanes.add(paneId)
    else this.phoneWritePanes.delete(paneId)
    if (changed) {
      this.store.audit({ action: 'phone-write', outcome: allowed ? 'on' : 'off' })
      this.workspacesChanged()
    }
    const status = this.status()
    this.deps.broadcast({ status })
    return status
  }

  /**
   * CR-34 (HML-F10-1): "Show on phone" per pane, on by default. Hidden, the pane is gone from the phone entirely: out of
   * the workspaces and agents topics, its terminal subscribe refused like an unknown pane's, no conversation, and every
   * open stream of it ends with `pane-hidden`. It also takes back typing from the phone. Persisted per pane and audited
   * when it changes; the window's own action, never a phone command or an MCP tool.
   */
  setPhoneHidden(value: unknown): RemoteGatewayStatus {
    const { paneId, hidden } = parseSetPhoneHiddenInput(value)
    if (hidden !== this.phoneHiddenPanes.has(paneId)) {
      this.store.setPaneHidden(paneId, hidden)
      if (hidden) this.phoneHiddenPanes.add(paneId)
      else this.phoneHiddenPanes.delete(paneId)
      this.store.audit({ action: 'phone-hidden', outcome: hidden ? 'on' : 'off' })
      if (hidden) {
        if (this.phoneWritePanes.delete(paneId)) this.store.audit({ action: 'phone-write', outcome: 'off' })
        this.endPaneStreams(paneId)
      }
      this.workspacesChanged()
    }
    const status = this.status()
    this.deps.broadcast({ status })
    return status
  }

  private endPaneStreams(paneId: string): void {
    for (const ender of [...(this.paneStreams.get(paneId) ?? [])]) { try { ender() } catch { /* a closed stream */ } }
  }

  private clearPhoneWrite(): void {
    if (!this.phoneWritePanes.size) return
    this.phoneWritePanes.clear()
    this.store.audit({ action: 'phone-write', outcome: 'cleared' })
    this.workspacesChanged()
  }

  private workspacesChanged(): void {
    for (const listener of [...this.workspaceListeners]) { try { listener() } catch { /* a closed subscription */ } }
  }

  /** On quit: closes everything, like switching it off. */
  stop(): Promise<void> {
    // B9.2: a pairing still unused when the app quits is removed now. Nothing marks it on disk (no table, no migration),
    // so the next launch could not tell it from a phone in use, and it would hold a slot for good (SECURITY #458).
    for (const deviceId of [...this.unused.keys()]) this.expireUnused(deviceId, false)
    return this.serialize(() => this.shutdown('quit'))
  }

  // ---- Lifecycle ----------------------------------------------------------------------------------------------

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task)
    this.queue = next.catch(() => undefined)
    return next
  }

  private async start(port: number): Promise<Running> {
    const material = this.material()
    const route = await (this.deps.routeAddress ?? defaultRouteAddress)().catch(() => null)
    const addresses = preferRoute(listenAddresses((this.deps.interfaces ?? networkInterfaces)(), this.deps.isAllowedAddress ?? isPrivateAddress, { allowVpn: this.allowVpn() }), route)
    if (!addresses.length) throw new GatewayStartError(mainMessage('remote.network.noPrivateInterface', {}))
    const servers: https.Server[] = [], bound: ListenAddress[] = []
    for (const address of addresses) {
      const server = this.createServer(material)
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen({ host: address.host, port, exclusive: true }, () => { server.off('error', reject); resolve() })
        })
        servers.push(server); bound.push(address)
      } catch (caught) {
        const code = (caught as NodeJS.ErrnoException).code
        if (code === 'EADDRINUSE' || code === 'EACCES') {
          await Promise.all(servers.map(closeServer))
          throw new GatewayStartError(mainMessage('remote.port.inUse', { port }))
        }
        // An address that vanished or cannot be bound (an IPv6 zone, a disconnected adapter) is skipped.
      }
    }
    if (!servers.length) throw new GatewayStartError(mainMessage('remote.network.noPrivateInterface', {}))
    return { port, addresses: bound, servers, fingerprint: material.fingerprint, tokens: new AccessTokens(this.tokenKey, this.now) }
  }

  /** The certificate, made the first time and read back from `safeStorage` after that, as DER only. */
  private material(): GatewayMaterial {
    const cipher = createSecretCipher(this.deps.storage, this.deps.platform, this.deps.env)
    // Each reason says what to do (SRE on Linux: basic_text is refused for the private key, and the person needs the way out).
    const missing = cipher.reason()
    if (missing === 'no-keyring') throw new GatewayStartError(mainMessage('remote.keyring.missing', {}))
    if (missing) throw new GatewayStartError(mainMessage('remote.storage.unavailable', {}))
    const settings = this.store.settings()
    if (settings.certificateDer && settings.certificateKey) {
      try {
        const certificate = readCertificateDer(settings.certificateDer)
        const key = readPrivateKeyDer(decodeKeyDer(cipher.decrypt(settings.certificateKey)))
        if (!certificate.checkPrivateKey(key)) throw new Error('mismatch')
        return { certificate, key, fingerprint: certificateFingerprint(settings.certificateDer) }
      } catch {
        // The stored key cannot be read back (the system key changed): a new certificate means every phone's pin
        // is wrong, so every device is revoked and pairs again.
        const revoked = this.store.revokeAll()
        this.store.audit({ action: 'certificate', outcome: 'replaced', detail: `${revoked} devices revoked` })
      }
    }
    try {
      const certificate = createGatewayCertificate(this.now())
      this.store.saveCertificate({ der: certificate.der, encryptedKey: cipher.encrypt(encodeKeyDer(certificate.keyDer)) })
      this.store.audit({ action: 'certificate', outcome: 'created' })
      return { certificate: readCertificateDer(certificate.der), key: readPrivateKeyDer(certificate.keyDer), fingerprint: certificateFingerprint(certificate.der) }
    } catch {
      throw new GatewayStartError(mainMessage('remote.certificate.failed', {}))
    }
  }

  /** OXE-383: off unless the person opted in. */
  private allowVpn(): boolean {
    return this.deps.allowVpnAddresses?.() ?? false
  }

  private createServer(material: GatewayMaterial): https.Server {
    // Node's TLS options take PEM only: it is written here from the parsed DER, and never read back.
    const server = https.createServer({
      cert: material.certificate.toString(), key: material.key.export({ format: 'pem', type: 'pkcs8' }), minVersion: 'TLSv1.2', handshakeTimeout: 10_000, maxHeaderSize: 8 * 1024
    }, (req, res) => { void this.request(req, res) })
    server.headersTimeout = 10_000
    server.requestTimeout = (this.deps.promptTimeoutMs ?? PAIRING_PROMPT_TIMEOUT_MS) + 30_000
    server.keepAliveTimeout = 5_000
    server.maxHeadersCount = 64
    server.maxConnections = MAX_CONNECTIONS * 2
    server.on('connection', (socket: Socket) => {
      // OXE-383: a 100.64/10 peer only with the VPN opt-in and only on a VPN listener; nothing is read from it first.
      if (!vpnPeerAllowed(socket.remoteAddress, socket.localAddress, this.allowVpn())) { socket.destroy(); return }
      this.sockets.add(socket)
      socket.on('close', () => this.sockets.delete(socket))
    })
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => this.upgrade(req, socket, head))
    server.on('tlsClientError', () => { /* a client that is not speaking TLS, or not trusting us: nothing to answer */ })
    return server
  }

  private async shutdown(reason: 'person' | 'restart' | 'quit'): Promise<void> {
    const running = this.running
    this.running = null
    this.network = undefined
    this.stopOfferWatch()
    this.pauseUnused()
    this.pairing.reset()
    if (!running) return
    for (const connection of this.connections) { connection.close(WS_CLOSE.goingAway); connection.closed() }
    // Each was settled above (last-seen written); the late close events from `ws` find nothing left to do.
    this.connections.clear()
    const closing = Promise.all(running.servers.map(closeServer))
    for (const socket of this.sockets) socket.destroy()
    this.sockets.clear()
    await closing
    this.store.audit({ action: 'disable', outcome: 'ok', detail: reason })
  }

  // ---- HTTPS: pairing -----------------------------------------------------------------------------------------

  private async request(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const running = this.running
    if (!running) return json(res, 503, { code: 'not-found' })
    if (req.url !== REMOTE_PAIRING_PATH) return json(res, 404, { code: 'not-found' })
    // Something reached the pairing path while a code was shown: whatever happens next, it is not `no-contact`.
    if (this.offerWatch) this.offerWatch.contacted = true
    if (req.method !== 'POST') return json(res, 405, { code: 'malformed' })
    const address = peerAddress(req.socket.remoteAddress)
    if (!this.pairing.attempt(address)) {
      this.store.audit({ action: 'pairing', outcome: 'pairing-locked', remoteAddress: address })
      return this.pairFailure(res, 'pairing-locked')
    }
    const outcome = (code: string) => this.store.audit({ action: 'pairing', outcome: code, remoteAddress: address })
    const validated = await readValidatedPairRequest(req)
    if (!validated.ok) {
      if (validated.code === 'reserved-name') outcome('reserved-name')
      return this.pairFailure(res, validated.code)
    }
    const { code, deviceName, publicKey } = validated

    const claim = this.pairing.claim(code)
    if (claim !== 'ok') { outcome(claim); return this.pairFailure(res, claim) }
    if (this.store.activeCount() >= REMOTE_LIMITS.maxDevices) { outcome('too-many-devices'); return this.pairFailure(res, 'too-many-devices') }

    const asked = this.pairing.ask(deviceName, pairingVerification(createHash('sha256').update(publicKey).digest()))
    if (!asked) { outcome('pairing-refused'); return this.pairFailure(res, 'pairing-refused') }
    // A phone that hangs up takes its question off the screen.
    const abandon = () => { if (!res.writableEnded) this.pairing.settle('abandoned', asked.promptId) }
    res.on('close', abandon)
    const answer = await asked.answer
    res.off('close', abandon)
    // The phone hung up while the question was on screen: nobody to answer, but the window is told why it closed.
    if (res.destroyed || res.writableEnded) { outcome('abandoned'); this.tellPairingFailed('peer-closed'); return }
    // No answer in time is `expired` for the window; the phone hears `pairing-refused` either way.
    if (answer === 'expired') { outcome('pairing-refused'); return this.pairFailure(res, 'pairing-refused', 'expired') }
    if (answer !== 'accepted' || this.running !== running) { outcome('pairing-refused'); return this.pairFailure(res, 'pairing-refused') }
    let device: DeviceRecord
    try { device = this.store.addDevice(deviceName, publicKey) } catch (caught) {
      if (caught instanceof TooManyDevicesError) { outcome('too-many-devices'); return this.pairFailure(res, 'too-many-devices') }
      throw caught
    }
    const response: RemotePairResponse = { deviceId: device.deviceId, ...running.tokens.issue(device.deviceId) }
    this.store.audit({ action: 'pairing', outcome: 'paired', deviceId: device.deviceId, remoteAddress: address })
    this.watchUnused(device.deviceId)
    json(res, 200, response)
    this.deps.broadcast({ devices: this.devices(), status: this.status() })
  }

  /** The phone's answer, and the window's: every failed attempt reaches it once, with the reason and nothing else. */
  private pairFailure(res: ServerResponse, code: RemotePairingErrorCode, reason = PAIRING_FAILURE_REASON[code]): void {
    json(res, PAIRING_STATUS[code], { code })
    this.tellPairingFailed(reason)
  }

  /** `remote.pairing.failed` to the window, at most `PAIRING_FAILURES_SHOWN_PER_MINUTE` a minute. */
  private tellPairingFailed(reason: RemotePairingFailureReason): void {
    if (!takeMinuteQuota(this.pairingFailuresShown, this.now(), PAIRING_FAILURES_SHOWN_PER_MINUTE)) return
    try { this.deps.pairingFailed?.(mainMessage('remote.pairing.failed', { reason })) } catch { /* a closed window */ }
  }

  // ---- WSS: the protocol --------------------------------------------------------------------------------------

  private upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => socket.destroy())
    if (!this.running || req.url !== REMOTE_WS_PATH) return refuseUpgrade(socket, 404)
    const refusal = upgradeRefusal(req)
    if (refusal !== null) return refuseUpgrade(socket, refusal)
    const address = peerAddress(req.socket.remoteAddress)
    const limit = checkConnectionLimits(this.connections, address, this.deps.limits)
    if (!limit.ok) return refuseUpgrade(socket, limit.status)
    if (limit.evict) {
      limit.evict.evict()
      if (this.connections.size >= limit.maxConnections) return refuseUpgrade(socket, 503)
    }
    // `ws` checks the handshake itself (version, key) and answers 400 to a bad one.
    this.websockets.handleUpgrade(req, socket, head, ws => {
      const connection = new RemoteConnection(address, this)
      // BE-A46-c5 (test 6): a refused `paneConversation` subscribe reads no-conversation, never not-found.
      const paneSubscribes = new Set<string>()
      const framed = frameSocket(ws)
      connection.attach({ get isOpen() { return framed.isOpen }, close: code => framed.close(code), sendText: text => framed.sendText(paneSubscribeAnswer(text, paneSubscribes)) })
      this.connections.add(connection)
      ;(socket as Socket).setNoDelay?.(true)
      ;(socket as Socket).setKeepAlive?.(true, 30_000)
      ws.on('message', (data, isBinary) => {
        if (isBinary) return connection.close(WS_CLOSE.unsupportedData)
        const text = Buffer.isBuffer(data) ? data.toString('utf8') : Buffer.concat(data as Buffer[]).toString('utf8')
        notePaneSubscribe(text, paneSubscribes)
        connection.receive(text)
      })
      // A frame over the cap, bad UTF-8, an unmasked frame: `ws` closes with the matching code by itself.
      ws.on('error', () => { setTimeout(() => ws.terminate(), 500).unref?.() })
      ws.on('close', () => connection.closed())
    })
  }

  authenticate(frame: RemoteAuthFrame, challenge: string, address: string): AuthOutcome {
    const running = this.running
    if (!running) return { ok: false, code: 'internal' }
    const outcome = this.check(running, frame, challenge)
    if (!outcome.ok) this.auditAuthFailure(outcome.code, address, 'deviceId' in outcome ? outcome.deviceId : undefined)
    // The pairing was used: it no longer lapses.
    else { this.forgetUnused(outcome.deviceId); if (frame.features?.includes('auth.pop.v1')) this.popDevices.add(outcome.deviceId) }
    return outcome.ok ? outcome : { ok: false, code: outcome.code, ...('reason' in outcome && outcome.reason ? { reason: outcome.reason } : {}) }
  }

  private check(running: Running, frame: RemoteAuthFrame, challenge: string): AuthOutcome | { ok: false; code: 'unauthenticated' | 'token-expired' | 'revoked'; deviceId?: string; reason?: RemoteErrorReason } {
    if (frame.accessToken !== undefined) {
      const token = running.tokens.check(frame.accessToken)
      if (!token.ok) return token
      const device = this.store.device(token.deviceId)
      if (!device) return { ok: false, code: 'unauthenticated' }
      // Still `revoked` on the wire (a 1.4.2 phone reads it as before); the reason lets a newer phone say "pair again" (T96).
      if (this.lapsed(device.deviceId)) return { ok: false, code: 'revoked', deviceId: device.deviceId, reason: 'pairing-lapsed' }
      if (device.revoked) return revokedAuthAnswer(device)
      if (!tokenProofAccepted({ publicKeySpki: device.publicKey, fingerprint: running.fingerprint, deviceId: device.deviceId, nonce: challenge, accessToken: frame.accessToken, proof: frame.proof, required: this.popDevices.has(device.deviceId) })) return { ok: false, code: 'unauthenticated', deviceId: device.deviceId }
      // The same token back, with what is left of it: an access token never extends itself.
      return { ok: true, deviceId: device.deviceId, expiresAt: token.expiresAt, result: { accessToken: frame.accessToken, expiresInMs: token.expiresAt - this.now(), ...signedInDetails(device) } }
    }
    const refresh = frame.refresh!
    let deviceId: string
    try { deviceId = parseDeviceId(refresh.deviceId) } catch { return { ok: false, code: 'unauthenticated' } }
    const device = this.store.device(deviceId)
    if (!device) return { ok: false, code: 'unauthenticated' }
    if (this.lapsed(deviceId)) return { ok: false, code: 'revoked', deviceId, reason: 'pairing-lapsed' }
    if (device.revoked) return revokedAuthAnswer(device)
    if (!isHelloChallenge(refresh.nonce) || !sameSecret(refresh.nonce, challenge)) return { ok: false, code: 'unauthenticated', deviceId }
    if (!verifyRefreshSignature(device.publicKey, running.fingerprint, deviceId, refresh.nonce, refresh.signature)) return { ok: false, code: 'unauthenticated', deviceId }
    const result = running.tokens.issue(deviceId)
    return { ok: true, deviceId, expiresAt: this.now() + result.expiresInMs, result: { ...result, ...signedInDetails(device) } }
  }

  // ---- B9.2: a pairing nobody used --------------------------------------------------------------------------

  private watchUnused(deviceId: string, pairedAt = this.now()): void {
    this.forgetUnused(deviceId)
    const ttl = this.deps.unusedPairingTtlMs ?? UNUSED_PAIRING_TTL_MS
    const expiresAt = pairedAt + ttl
    // Never longer than the time itself: a wall clock set back before a relaunch would otherwise stretch it. The timer
    // runs on monotonic time and removes the pairing whatever the wall clock says (SECURITY #476).
    const timer = setTimeout(() => this.expireUnused(deviceId), Math.min(ttl, Math.max(0, expiresAt - this.now())))
    timer.unref?.()
    this.unused.set(deviceId, { expiresAt, timer })
  }

  /**
   * At launch: a pairing the last run left unused. A crash or a kill skips `stop()`, and a phone that never signed in
   * could then sign in later by refresh (its device key), past the two minutes (HML on #458). Nothing new is stored:
   * every sign-in writes `last_seen_at` (`authenticated` → `seen`), and pairing sets it to `paired_at`, so a device whose
   * last sight is not after its pairing never signed in. Past its time it is removed now; within it, it gets what is left.
   */
  private expireUnusedAtLaunch(): void {
    for (const device of this.store.devices()) {
      // No last sight recorded at all says nothing either way: kept, as before.
      if (device.lastSeenAt === null || device.lastSeenAt > device.pairedAt) continue
      this.watchUnused(device.deviceId, device.pairedAt)
      if (this.unused.get(device.deviceId)!.expiresAt <= this.now()) this.expireUnused(device.deviceId, false)
    }
  }

  private forgetUnused(deviceId: string): void {
    const entry = this.unused.get(deviceId)
    if (!entry) return
    if (entry.timer) clearTimeout(entry.timer)
    this.unused.delete(deviceId)
  }

  /**
   * T96: while the gateway is off, no phone can sign in, so the window of an unused pairing must not run out then.
   * Switching off pauses every unused pairing; switching on gives each one the whole window again. Quitting still
   * removes them (`stop()`), and the next launch's check (`expireUnusedAtLaunch`) is unchanged.
   */
  private pauseUnused(): void {
    for (const entry of this.unused.values()) {
      if (entry.timer) clearTimeout(entry.timer)
      entry.timer = null
      entry.expiresAt = Number.POSITIVE_INFINITY
    }
  }

  private resumeUnused(): void {
    for (const [deviceId, entry] of [...this.unused]) if (entry.timer === null) this.watchUnused(deviceId)
  }

  /**
   * Whether this device's pairing went unused past its time; it is removed then. Also the clock's check, not only the
   * timer's (which fires even when the wall clock goes back). A wall clock that jumps forward can refuse a phone early;
   * it then pairs again. That costs availability, never safety, and keeps one clock for the whole gateway.
   */
  private lapsed(deviceId: string): boolean {
    const entry = this.unused.get(deviceId)
    if (!entry || entry.expiresAt > this.now()) return false
    this.expireUnused(deviceId)
    return true
  }

  /** Removes an unused pairing: the device leaves the list and its slot, the trail and the window are told. */
  private expireUnused(deviceId: string, tellWindow = true): void {
    const entry = this.unused.get(deviceId)
    if (!entry) return
    if (entry.timer) clearTimeout(entry.timer)
    let revoked: boolean
    // Runs from a timer: a busy or failing database must not throw in main. The entry then stays, so the phone is still
    // refused at sign-in (`lapsed`) and the removal is tried again there (SECURITY #458).
    try { revoked = this.store.revoke(deviceId) } catch { return }
    this.unused.delete(deviceId)
    if (!revoked) return
    this.commands?.forget(deviceId)
    this.store.audit({ action: 'pairing', outcome: 'unused-expired', deviceId })
    if (!tellWindow) return
    this.tellPairingFailed('expired')
    try { this.deps.broadcast({ devices: this.devices(), status: this.status() }) } catch { /* a closed window */ }
  }

  /** Recorded, but at most a few a minute, so a flood of bad connections cannot flood the trail. */
  private auditAuthFailure(code: string, address: string, deviceId?: string): void {
    if (!takeMinuteQuota(this.authAudits, this.now(), AUTH_FAILURE_AUDITS_PER_MINUTE)) return
    this.store.audit({ action: 'auth-failure', outcome: code, remoteAddress: address, deviceId: deviceId ?? null })
  }

  isRevoked(deviceId: string): boolean {
    return this.store.device(deviceId)?.revoked !== false
  }

  async runCommand(deviceId: string, command: RemoteCommand, args: unknown): Promise<RemoteCommandAnswer> {
    const taken = takeCommandSlot(this.commandTimes, deviceId, this.now())
    if (!taken.ok) {
      this.auditRateLimited(deviceId, command)
      return { ok: false, code: 'rate-limited', retryAfterMs: taken.retryAfterMs }
    }
    let answer: RemoteCommandAnswer
    if (args !== undefined && mentionsForbidden(args)) answer = { ok: false, code: 'forbidden' }
    else if (!this.commands) answer = { ok: false, code: 'forbidden' }
    else answer = await this.commands.run(deviceId, command, args)
    this.store.audit({ action: 'command', outcome: answer.ok ? 'ok' : answer.code, deviceId, detail: auditDetail(command, args) })
    return answer
  }

  unknownCommand(deviceId: string): RemoteCommandAnswer {
    const taken = takeCommandSlot(this.commandTimes, deviceId, this.now())
    if (!taken.ok) {
      this.auditRateLimited(deviceId, 'unknown')
      return { ok: false, code: 'rate-limited', retryAfterMs: taken.retryAfterMs }
    }
    // The name the phone sent is not recorded: it is anything the phone chose.
    this.store.audit({ action: 'command', outcome: 'unknown-command', deviceId, detail: 'unknown' })
    return { ok: false, code: 'unknown-command' }
  }

  /** The first refusal of each minute per device is recorded, so a phone hammering the limit cannot flood the trail. */
  private auditRateLimited(deviceId: string, command: string): void {
    if (!shouldAuditRateLimit(this.rateLimitAudited, deviceId, this.now())) return
    this.store.audit({ action: 'command', outcome: 'rate-limited', deviceId, detail: command })
  }

  topic(topic: RemoteSubscription): RemoteTopicSource | undefined {
    return this.topics[topic]
  }

  authenticated(connection: RemoteConnection): void {
    const deviceId = connection.deviceId!
    this.lastSeenWrite.delete(deviceId)
    this.seen(deviceId)
    // B9.2: a sign-in always leaves the last sight after the pairing, even in the same millisecond or with the clock set
    // back, so a launch after a crash never takes a phone in use for an unused pairing (`expireUnusedAtLaunch`).
    const device = this.store.device(deviceId)
    if (device && device.lastSeenAt !== null && device.lastSeenAt <= device.pairedAt) this.store.touch(deviceId, device.pairedAt + 1)
    this.deps.broadcast({ devices: this.devices() })
  }

  seen(deviceId: string): void {
    const now = this.now()
    if (!shouldWriteLastSeen(this.lastSeenWrite, deviceId, now)) return
    this.store.touch(deviceId, now)
  }

  closed(connection: RemoteConnection): void {
    this.connections.delete(connection)
    // BE-A46-c5: a device with no connection left loses its conversation handles.
    if (connection.deviceId && ![...this.connections].some(other => other.deviceId === connection.deviceId)) {
      this.conversations?.forgetDevice(connection.deviceId)
      // A phone that is gone no longer holds any terminal's size.
      this.deps.desktop?.releaseTerminalSizes(connection.deviceId)
    }
    if (!connection.deviceId) return
    this.store.touch(connection.deviceId, this.now())
    this.deps.broadcast({ devices: this.devices() })
  }
}
