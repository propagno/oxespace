import type https from 'node:https'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { mainMessage } from '../../../../shared/messages'
import { MainMessageError } from '../../ipc/main-message-error'
import {
  readPairRequest, REMOTE_LIMITS, REMOTE_PROTOCOL_VERSION,
  type RemoteErrorReason, type RemotePairingErrorCode
} from '../../../../shared/remote/protocol'
import type { RemoteDevice, RemoteGatewayStatus, RemotePairingFailureReason } from '../../../../shared/types/remote'
import { certificateFingerprint } from './certificate'
import type { RemoteTopicSource } from './connection'
import { cleanDeviceName, deviceNameProblem } from './inputs'
import type { ListenAddress } from './network'
import { desktopOsName } from './os-name'
import type { DeviceRecord } from './store'
import { readDevicePublicKey } from './tokens'

export const MAX_CONNECTIONS = 16
export const MAX_UNAUTHENTICATED_PER_ADDRESS = 4
/** Connections still to sign in, across every address: half the slots, so signed-in phones always have the other half. */
export const MAX_UNAUTHENTICATED = 8
export const SEEN_WRITE_INTERVAL_MS = 60_000
export const AUTH_FAILURE_AUDITS_PER_MINUTE = 20
/** Failed pairings told to the window per minute, so a flood of bad requests from the LAN cannot flood the window. */
export const PAIRING_FAILURES_SHOWN_PER_MINUTE = 20
/**
 * B9.2: a pairing the phone never used. A phone that was paired signs in right away with the token it got; one that
 * has not within this time (the app closed, the network changed, the scan was a mistake) is removed, so an orphan
 * never stays in Settings › Devices nor holds one of the device slots. It then hears `revoked`, like a removed phone.
 */
export const UNUSED_PAIRING_TTL_MS = 2 * 60_000

/** CR-34: the last event of a terminal stream whose pane was hidden: clears the screen and its scrollback. */
export const CLEAR_SCREEN = '\u001b[2J\u001b[3J\u001b[H'
const PHONE_HIDDEN_PANE_ID = /^[A-Za-z0-9._:-]{1,200}$/

export class GatewayStartError extends Error {
  constructor(readonly reason: NonNullable<RemoteGatewayStatus['error']>) { super(reason.code) }
}

export function gatewayStartFailureReason(caught: unknown): NonNullable<RemoteGatewayStatus['error']> {
  return caught instanceof GatewayStartError ? caught.reason : mainMessage('remote.certificate.failed', {})
}

export const PAIRING_STATUS: Record<RemotePairingErrorCode, number> = {
  malformed: 400, 'pairing-invalid': 403, 'pairing-refused': 403, 'reserved-name': 403, 'pairing-used': 409, 'too-many-devices': 409, 'pairing-expired': 410, 'pairing-locked': 429
}

/** What the window is told for each answer the phone gets. A question that timed out is `expired`, said where it happens. */
export const PAIRING_FAILURE_REASON: Record<RemotePairingErrorCode, RemotePairingFailureReason> = {
  malformed: 'invalid', 'pairing-invalid': 'invalid', 'pairing-used': 'invalid', 'pairing-locked': 'invalid', 'pairing-expired': 'expired',
  'pairing-refused': 'refused', 'too-many-devices': 'limit', 'reserved-name': 'reserved-name'
}

export const json = (res: ServerResponse, status: number, body: unknown): void => {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', Connection: 'close'
  })
  res.end(payload)
}

export function closeServer(server: https.Server): Promise<void> {
  return new Promise(resolve => {
    server.close(() => resolve())
    server.closeAllConnections?.()
  })
}

/** The body as text, or null when it is larger than `limit` bytes or does not arrive whole. */
export function readBody(req: IncomingMessage, limit: number): Promise<string | null> {
  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > limit) { req.resume(); return Promise.resolve(null) }
  return new Promise(resolve => {
    const chunks: Buffer[] = []
    let total = 0, done = false
    const finish = (value: string | null) => { if (!done) { done = true; resolve(value) } }
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > limit) { finish(null); req.removeAllListeners('data'); req.resume(); return }
      chunks.push(chunk)
    })
    req.on('end', () => finish(Buffer.concat(chunks).toString('utf8')))
    req.on('error', () => finish(null))
    req.on('aborted', () => finish(null))
  })
}

export type ValidatedPairRequest =
  | { ok: true; code: string; deviceName: string; publicKey: Buffer }
  | { ok: false; code: 'malformed' | 'reserved-name' }

/** Parses and validates a `POST /pair` JSON body, key and device name before spending a pairing code. */
export async function readValidatedPairRequest(req: IncomingMessage): Promise<ValidatedPairRequest> {
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
  if (type !== 'application/json') return { ok: false, code: 'malformed' }
  const body = await readBody(req, REMOTE_LIMITS.maxFrameBytes)
  if (body === null) return { ok: false, code: 'malformed' }
  let parsed: unknown
  try { parsed = JSON.parse(body) } catch { return { ok: false, code: 'malformed' } }
  const read = readPairRequest(parsed)
  if (!read.ok) return { ok: false, code: 'malformed' }
  const publicKey = readDevicePublicKey(Buffer.from(read.request.publicKey, 'base64url'))
  if (!publicKey) return { ok: false, code: 'malformed' }
  // The name the phone chose, without invisible format characters. A name only the app may speak as is refused
  // before the code is spent: the phone hears `reserved-name` (it checks the same lists first), the window the reason.
  const deviceName = cleanDeviceName(read.request.deviceName)
  const named = deviceNameProblem(deviceName)
  if (named === 'invalid') return { ok: false, code: 'malformed' }
  if (named === 'reserved') return { ok: false, code: 'reserved-name' }
  return { ok: true, code: read.request.code, deviceName, publicKey }
}

// ---- Rate-limit & window helpers ----------------------------------------------------------------------------

export interface MinuteWindow { windowStart: number; count: number }

export function takeMinuteQuota(bucket: MinuteWindow, now: number, limit: number): boolean {
  if (now - bucket.windowStart >= 60_000) { bucket.windowStart = now; bucket.count = 0 }
  return ++bucket.count <= limit
}

export function takeCommandSlot(commandTimes: Map<string, number[]>, deviceId: string, now: number, limit = REMOTE_LIMITS.commandsPerMinute): { ok: true } | { ok: false; retryAfterMs: number } {
  const times = (commandTimes.get(deviceId) ?? []).filter(at => at > now - 60_000)
  if (times.length >= limit) {
    commandTimes.set(deviceId, times)
    return { ok: false, retryAfterMs: Math.max(1, times[0] + 60_000 - now) }
  }
  times.push(now)
  commandTimes.set(deviceId, times)
  return { ok: true }
}

export function shouldAuditRateLimit(rateLimitAudited: Map<string, number>, deviceId: string, now: number): boolean {
  const last = rateLimitAudited.get(deviceId)
  if (last !== undefined && now - last < 60_000) return false
  rateLimitAudited.set(deviceId, now)
  return true
}

export function shouldWriteLastSeen(lastSeenWrite: Map<string, number>, deviceId: string, now: number): boolean {
  if (now - (lastSeenWrite.get(deviceId) ?? 0) < SEEN_WRITE_INTERVAL_MS) return false
  lastSeenWrite.set(deviceId, now)
  return true
}

export function checkConnectionLimits<T extends { deviceId: string | null; address: string }>(
  connections: ReadonlySet<T>, address: string, overrides?: { connections?: number; unauthenticatedPerAddress?: number; unauthenticated?: number }
): { ok: true; evict?: T; maxConnections: number } | { ok: false; status: 429 | 503 } {
  const limits = { connections: MAX_CONNECTIONS, unauthenticatedPerAddress: MAX_UNAUTHENTICATED_PER_ADDRESS, unauthenticated: MAX_UNAUTHENTICATED, ...overrides }
  const waiting = [...connections].filter(connection => !connection.deviceId)
  if (waiting.filter(connection => connection.address === address).length >= limits.unauthenticatedPerAddress) return { ok: false, status: 429 }
  // Connections still to sign in share a bounded number of slots across every address, and the oldest makes room for
  // a new one: a few addresses holding sockets open cannot take every slot, and a phone that signs in keeps its own.
  const evict = waiting.length >= limits.unauthenticated ? waiting[0] : undefined
  if (!evict && connections.size >= limits.connections) return { ok: false, status: 503 }
  return evict ? { ok: true, evict, maxConnections: limits.connections } : { ok: true, maxConnections: limits.connections }
}

// ---- Auth, status & device formatters -----------------------------------------------------------------------

/**
 * OXE-179: what a signed-in phone learns of this desktop beyond the token: the OS it runs on and when the phone paired.
 * Only after sign-in; `hello` reaches anyone on the network and stays as it is.
 */
export function signedInDetails(device: { pairedAt: number }): { desktopOs: string; pairedAt: number } {
  return { desktopOs: desktopOsName(), pairedAt: device.pairedAt }
}

/**
 * T96: a revoked device that never signed in was a pairing nobody used (its window ran out, or it was removed before
 * the phone ever connected): the phone is told to pair again rather than "removed". Every sign-in moves last_seen_at
 * past paired_at (`authenticated`), and revoking never touches it, so the row says which case it was.
 */
export function revokedAuthAnswer(device: { deviceId: string; pairedAt: number; lastSeenAt: number | null }): { ok: false; code: 'revoked'; deviceId: string; reason?: RemoteErrorReason } {
  const neverUsed = device.lastSeenAt !== null && device.lastSeenAt <= device.pairedAt
  return { ok: false, code: 'revoked', deviceId: device.deviceId, ...(neverUsed ? { reason: 'pairing-lapsed' as const } : {}) }
}

export function buildRemoteDevices(devices: DeviceRecord[], connections: ReadonlySet<{ deviceId: string | null }>): RemoteDevice[] {
  const connected = new Set([...connections].map(connection => connection.deviceId).filter(Boolean))
  return devices.map(device => ({ deviceId: device.deviceId, name: device.name, pairedAt: device.pairedAt, lastSeenAt: device.lastSeenAt, connected: connected.has(device.deviceId) }))
}

export interface GatewayStatusSnapshot {
  running: { addresses: ListenAddress[]; port: number; fingerprint: string } | null
  desktopName: string
  certificateDer: Buffer | null
  activeDevices: number
  phoneWritePanes: ReadonlySet<string>
  phoneHiddenPanes: ReadonlySet<string>
  allowVpn: boolean
  listenedBefore: boolean
  network: RemoteGatewayStatus['network']
  pendingPairing: RemoteGatewayStatus['pendingPairing']
  error: RemoteGatewayStatus['error']
}

export function buildGatewayStatus(input: GatewayStatusSnapshot): RemoteGatewayStatus {
  const { running, certificateDer } = input
  const der = running ? null : certificateDer
  return {
    enabled: !!running,
    desktopName: input.desktopName,
    listening: running ? { addresses: running.addresses.map(entry => entry.address), port: running.port } : null,
    fingerprint: running?.fingerprint ?? (der ? certificateFingerprint(der) : null),
    devices: input.activeDevices,
    maxDevices: REMOTE_LIMITS.maxDevices,
    phoneWritePanes: [...input.phoneWritePanes].sort(),
    phoneHiddenPanes: [...input.phoneHiddenPanes].sort(),
    allowVpn: input.allowVpn,
    listenedBefore: input.listenedBefore,
    ...(running && input.network ? { network: input.network } : {}),
    ...(input.pendingPairing ? { pendingPairing: input.pendingPairing } : {}),
    ...(input.error ? { error: input.error } : {})
  }
}

// ---- Pane subscribe, hidden input & topic gating ------------------------------------------------------------

/** BE-A46-c5: the ids of `paneConversation` subscribes still unanswered on a connection. */
export function notePaneSubscribe(text: string, ids: Set<string>): void {
  if (text.length > REMOTE_LIMITS.maxFrameBytes || !text.includes('paneConversation')) return
  try {
    const frame = JSON.parse(text) as { type?: unknown; topic?: unknown; id?: unknown } | null
    if (frame?.type === 'subscribe' && frame.topic === 'paneConversation' && typeof frame.id === 'string') {
      ids.add(frame.id)
      while (ids.size > 64) ids.delete(ids.values().next().value!)
    }
  } catch { /* the connection answers it */ }
}

/** The answer to one of those subscribes: a `not-found` (unknown pane, no session) is `no-conversation`. */
export function paneSubscribeAnswer(text: string, ids: Set<string>): string {
  if (!ids.size) return text
  let frame: { type?: unknown; id?: unknown; code?: unknown } | null
  try { frame = JSON.parse(text) } catch { return text }
  if (!frame || typeof frame.id !== 'string' || !ids.has(frame.id)) return text
  ids.delete(frame.id)
  return frame.type === 'error' && frame.code === 'not-found' ? JSON.stringify({ ...frame, code: 'no-conversation' }) : text
}

/** `{ paneId, hidden }`, read like the phone write input: a well-formed pane id and a boolean, nothing else. */
export function parseSetPhoneHiddenInput(value: unknown): { paneId: string; hidden: boolean } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Phone hidden input must be an object')
  const input = value as Record<string, unknown>
  if (Object.keys(input).some(key => key !== 'paneId' && key !== 'hidden')) throw new Error('Phone hidden input has unknown fields')
  if (typeof input.paneId !== 'string') throw new Error('paneId must be a string')
  if (!PHONE_HIDDEN_PANE_ID.test(input.paneId)) throw new MainMessageError(mainMessage('remote.pane.invalid', {}), 'Invalid pane')
  if (typeof input.hidden !== 'boolean') throw new Error('hidden must be a boolean')
  return { paneId: input.paneId, hidden: input.hidden }
}

/**
 * CR-34: a pane topic that refuses a hidden pane (the same `not-found` as an unknown one) and can end its open streams.
 * A terminal stream gets one last event that clears the screen first, so a phone that predates the end frame shows
 * nothing of the pane.
 */
export function gatePaneTopic(source: RemoteTopicSource, clearScreen: boolean, hiddenPanes: ReadonlySet<string>, paneStreams: Map<string, Set<() => void>>): RemoteTopicSource {
  return {
    open: (request, emit, end) => {
      const paneId = request.target
      if (paneId !== undefined && hiddenPanes.has(paneId)) return null
      let seq = 0, schemaVersion = REMOTE_PROTOCOL_VERSION
      const inner = source.open(request, frame => { seq = frame.seq; schemaVersion = frame.schemaVersion; emit(frame) }, end)
      if (!inner || paneId === undefined) return inner
      let closed = false
      const close = (): void => {
        if (closed) return
        closed = true
        const enders = paneStreams.get(paneId)
        enders?.delete(ender)
        if (enders && !enders.size) paneStreams.delete(paneId)
        inner.close()
      }
      const ender = (): void => {
        if (closed) return
        if (clearScreen) emit({ kind: 'event', seq: seq + 1, schemaVersion, data: { data: CLEAR_SCREEN, truncated: false } })
        end?.('not-found', 'pane-hidden')
        close()
      }
      const enders = paneStreams.get(paneId) ?? new Set<() => void>()
      enders.add(ender)
      paneStreams.set(paneId, enders)
      return { close }
    }
  }
}
