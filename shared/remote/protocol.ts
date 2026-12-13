// The one import: the reserved-name lists the phone gets through the Kotlin generator (B10, shared/approval-rules.ts).
// It stays above the header so the header remains the leading comment of REMOTE_PROTOCOL_VERSION, which the generator
// copies as the Kotlin file's preamble.
import { RESERVED_APP_NAMES, RESERVED_EXACT_NAMES, RESERVED_FIRST_WORDS } from '../approval-rules'

/**
 * C5 · Remote protocol between the desktop gateway (B9, off by default, LAN only, TLS only) and the Android companion.
 *
 * Frames are JSON text over WSS, one object per message, each at most `REMOTE_LIMITS.maxFrameBytes`. The version is
 * negotiated in `hello`; a change that removes or renames anything bumps `REMOTE_PROTOCOL_VERSION`. Fields are only
 * added. The Android app's `RemoteProtocol.kt` is generated from this file (a test there keeps it current), so
 * everything here stays plain data. A JSON Schema of it is optional.
 *
 * What the phone can never do is listed in `REMOTE_FORBIDDEN`: approvals of OxeQuery and of MCP `confirm`, sign-in and
 * tokens, secrets, MCP trust, policy edits and `host.exec` stay with the person, at the desktop. A test keeps every
 * command and subscription clear of them.
 */

export const REMOTE_PROTOCOL_VERSION = 1

export const REMOTE_LIMITS = {
  /** Largest frame either side accepts, in UTF-8 bytes. */
  maxFrameBytes: 64 * 1024,
  /** Deepest nesting of objects and arrays a frame may have, so no later recursive step can overflow the stack. */
  maxFrameDepth: 64,
  /** Front D2: most names a phone lists in `auth.features`. */
  maxPhoneFeatures: 16,
  /** Open subscriptions per connection. */
  maxSubscriptions: 32,
  /** Commands per device per minute before `rate-limited`. */
  commandsPerMinute: 60,
  /** Life of an access token; refresh needs proof of the device key. Validity is computed on the desktop. */
  accessTokenTtlMs: 15 * 60_000,
  /** Life of the one-time pairing code in the QR. */
  pairingCodeTtlMs: 2 * 60_000,
  /** Paired devices per desktop. */
  maxDevices: 5,
  /** Time a connection may take to authenticate after `hello`. */
  authTimeoutMs: 10_000,
  /** Characters of message text a command may carry. */
  maxTextLength: 32_000,
  /** Pairing attempts per IP address in `pairingAttemptWindowMs` before `pairing-locked`. */
  pairingAttemptsPerWindow: 5,
  pairingAttemptWindowMs: 2 * 60_000,
  /** Characters of the device name a phone may give when pairing. */
  maxDeviceNameLength: 64,
  /** Bytes a `terminal.write` may carry. */
  terminalWriteBytes: 4 * 1024,
  /** How long the desktop remembers a `clientId` of `thread.send` / `thread.steer`, so a resend is applied once. */
  clientIdDedupeMs: 10 * 60_000
} as const

export const REMOTE_FRAME_TYPES = ['hello', 'auth', 'subscribe', 'unsubscribe', 'event', 'snapshot', 'command', 'ack', 'error'] as const
export type RemoteFrameType = typeof REMOTE_FRAME_TYPES[number]

/**
 * What the phone can watch. Terminal output is read-only slices of the pane's ring buffer, by sequence. Front C/D2:
 * `channels` and `channel` answer only a phone that listed `channels.read` in `auth.features` (`forbidden` otherwise);
 * they are read-only, and while the Channels beta is off the list says `enabled: false`.
 */
export const REMOTE_SUBSCRIPTIONS = ['workspaces', 'threads', 'thread', 'pendingRequests', 'terminal', 'jobs', 'delegations', 'agents', 'paneConversation', 'channels', 'channel'] as const
/** Front C/D2: the phone feature the channel topics need. */
export const REMOTE_CHANNELS_FEATURE = 'channels.read'
export type RemoteSubscription = typeof REMOTE_SUBSCRIPTIONS[number]

/**
 * What the phone can do. `thread.respondRequest` answers a Thread request by id and generation (B1.1) after biometric
 * confirmation on the phone; `terminal.write` works only on a pane the person marked "allow from phone" on the desktop;
 * `thread.history` reads older items of a conversation; `agent.markSeen` records that the person looked at an agent
 * (S7.1). Every command counts toward `REMOTE_LIMITS.commandsPerMinute`
 * and is recorded in the desktop's audit with the device id.
 */
export const REMOTE_COMMANDS = ['thread.send', 'thread.steer', 'thread.interrupt', 'thread.respondRequest', 'terminal.write', 'thread.history', 'agent.markSeen', 'pane.conversation', 'terminal.resize', 'terminal.release'] as const
export type RemoteCommand = typeof REMOTE_COMMANDS[number]

/** Never a command, a subscription or an argument of the remote protocol. */
export const REMOTE_FORBIDDEN = [
  'oxequery.approve',
  'mcp.confirm',
  'mcp.trust',
  'accounts.signIn',
  'accounts.token',
  'secrets.read',
  'secrets.write',
  'policy.edit',
  'thread.access',
  'host.exec'
] as const
export type RemoteForbidden = typeof REMOTE_FORBIDDEN[number]

export const REMOTE_ERROR_CODES = [
  'unsupported-version',
  'unauthenticated',
  'token-expired',
  'revoked',
  'forbidden',
  'rate-limited',
  'frame-too-large',
  'malformed',
  'unknown-command',
  'too-many-subscriptions',
  'not-found',
  'not-pending',
  'stale-generation',
  'pane-not-shared',
  'no-conversation',
  'conversation-changed',
  'internal'
] as const
export type RemoteErrorCode = typeof REMOTE_ERROR_CODES[number]

/** Every frame carries its type; frames that expect an answer carry an `id` the answer repeats. */
interface FrameBase<Type extends RemoteFrameType> { type: Type }

/** First frame each side sends. The gateway answers with the version both speak, or `unsupported-version`. */
export interface RemoteHelloFrame extends FrameBase<'hello'> {
  versions: number[]
  /** Set by the gateway: "OXESpace", or the name the person chose in Settings › Devices. Never the host name, an account or a path. */
  desktopName?: string
  /** Set by the gateway: 32 random bytes, base64url, new for every connection; a refresh signs it as its `nonce`. */
  challenge?: string
  /**
   * Set by the gateway (1.5.0 F10): what this desktop supports beyond the version, e.g. "terminal.snapshotOnly" and
   * "pane.conversation". The phone uses a feature only when it is listed; a client hello never carries it.
   */
  features?: string[]
}

/**
 * Access token, or a refresh signed with the device key (proof of possession): ECDSA P-256 with SHA-256 over
 * `refreshSigningInput(fp, deviceId, nonce)`, where `nonce` is this connection's `hello.challenge`. `signature` is the
 * ASN.1 DER ECDSA signature (SEQUENCE of r and s) in base64url without padding; no other encoding is accepted. The `ack`
 * carries a `RemoteAuthResult`; a removed device gets `revoked`.
 */
export interface RemoteAuthFrame extends FrameBase<'auth'> {
  id: string
  accessToken?: string
  refresh?: { deviceId: string; nonce: string; signature: string }
  /**
   * Front D2: what this phone supports beyond the version (`REMOTE_PHONE_FEATURES`). Sent only to a desktop whose hello
   * lists `REMOTE_CLIENT_FEATURES_FEATURE`: an older desktop refuses an unknown key as malformed. A desktop ignores a
   * name it does not know, so a newer phone never breaks it; it uses a feature only when the phone listed it.
   */
  features?: string[]
  /**
   * Front D3 (`auth.pop.v1`): with `accessToken`, the device key's signature over `popSigningInput(fp, deviceId,
   * nonce, accessToken)`, `nonce` being this connection's `hello.challenge`; DER in base64url, as a refresh. Sent only to
   * a desktop whose hello lists `auth.pop.v1`. Once a phone listed `auth.pop.v1`, that desktop refuses its token
   * without a valid proof, so a copied token is useless on another connection.
   */
  proof?: string
}

/** `ack.result` of an `auth`: a fresh access token whose validity the desktop computed. */
export interface RemoteAuthResult {
  accessToken: string
  expiresInMs: number
  /**
   * 1.5.2 (OXE-179): the OS this desktop runs on ("Windows 11", "macOS 15", "Ubuntu 24.04", "Linux"), at most 64
   * characters, never a "·", never the host name or the user. Only after sign-in; `hello` never carries it.
   */
  desktopOs?: string
  /** 1.5.2 (OXE-179): when this phone paired, epoch ms on the desktop's clock (the device record's `pairedAt`). */
  pairedAt?: number
}

export interface RemoteSubscribeFrame extends FrameBase<'subscribe'> {
  id: string
  topic: RemoteSubscription
  /** Thread id, pane id, … when the topic is one item. */
  target?: string
  /** Resume after this sequence; the gateway sends what came after, without gaps or repeats. */
  sinceSeq?: number
  /**
   * Resume after this point exactly: an opaque cursor the gateway built (`epoch:revision` of a conversation, the ring
   * sequence of a terminal). The phone never reads it; an unknown or expired one gets a fresh snapshot.
   */
  cursor?: string
  /**
   * 1.5.0 F10 (BE-A45-flag, #706): a terminal snapshot as its one screen page, without the ring pages. Sent only to a
   * desktop whose hello listed "terminal.snapshotOnly"; an older desktop refuses an unknown key as malformed.
   */
  snapshotOnly?: boolean
}

export interface RemoteUnsubscribeFrame extends FrameBase<'unsubscribe'> {
  id: string
  subscription: string
}

/** A change on a subscription: a notification followed by a read, as in C2 (`readSince`). */
export interface RemoteEventFrame extends FrameBase<'event'> {
  subscription: string
  seq: number
  /** The ThreadEvent `schemaVersion`, or this protocol's version for other topics. */
  schemaVersion: number
  data: unknown
  /** The point this event brings the phone to, to resume from. */
  cursor?: string
}

/**
 * The whole state of a subscription, sent first and whenever resuming is not possible. A snapshot over a frame comes
 * in pages, in order; the phone applies it only when the page marked `last` arrives.
 */
export interface RemoteSnapshotFrame extends FrameBase<'snapshot'> {
  subscription: string
  seq: number
  schemaVersion: number
  data: unknown
  cursor?: string
  page?: { index: number; last: boolean }
}

export interface RemoteCommandFrame extends FrameBase<'command'> {
  id: string
  command: RemoteCommand
  args: Record<string, unknown>
}

/** Success of a frame with an `id`; for `subscribe`, `subscription` names the stream. */
export interface RemoteAckFrame extends FrameBase<'ack'> {
  id: string
  subscription?: string
  result?: unknown
}

export interface RemoteErrorFrame extends FrameBase<'error'> {
  /** The frame it answers, when it had one. */
  id?: string
  /** 1.5.0 F10 (CR-34, #706): the open stream this ends, e.g. a pane hidden from the phone (`reason: 'pane-hidden'`). */
  subscription?: string
  code: RemoteErrorCode
  /**
   * Why, when the code alone would mislead (T96). Added, never required: a phone that does not know it reads the code
   * as before. `pairing-lapsed` goes with `revoked`: the pairing was never used before its window passed, so the phone
   * says to pair again instead of "removed". A literal word, not an enum, so Kotlin reads it as text and a word added
   * later never breaks an older phone (the #531 rule).
   */
  reason?: 'pairing-lapsed' | 'new-session' | 'rewritten' | 'pane-hidden'
  /** Milliseconds before retrying, for `rate-limited`. */
  retryAfterMs?: number
}
export type RemoteErrorReason = NonNullable<RemoteErrorFrame['reason']>

export type RemoteFrame =
  | RemoteHelloFrame
  | RemoteAuthFrame
  | RemoteSubscribeFrame
  | RemoteUnsubscribeFrame
  | RemoteEventFrame
  | RemoteSnapshotFrame
  | RemoteCommandFrame
  | RemoteAckFrame
  | RemoteErrorFrame

/** Frames the phone may send; the others only come from the desktop. */
export const REMOTE_CLIENT_FRAMES = ['hello', 'auth', 'subscribe', 'unsubscribe', 'command'] as const satisfies readonly RemoteFrameType[]

export function isRemoteFrameType(value: unknown): value is RemoteFrameType {
  return typeof value === 'string' && (REMOTE_FRAME_TYPES as readonly string[]).includes(value)
}

export function isRemoteCommand(value: unknown): value is RemoteCommand {
  return typeof value === 'string' && (REMOTE_COMMANDS as readonly string[]).includes(value)
}

/**
 * The checks every frame passes before it is looked at: size, JSON object, known type, and for a client frame a type
 * the phone may send and a known command. Field-level validation belongs to each handler.
 */
/** The deepest `{`/`[` nesting in JSON text, read without recursion; brackets inside strings do not count. */
function nestingDepth(text: string): number {
  let depth = 0, deepest = 0, inString = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (inString) {
      if (char === '\\') i++
      else if (char === '"') inString = false
    } else if (char === '"') inString = true
    else if (char === '{' || char === '[') deepest = Math.max(deepest, ++depth)
    else if (char === '}' || char === ']') depth--
  }
  return deepest
}

export function readRemoteFrame(text: string, from: 'client' | 'desktop'): { ok: true; frame: RemoteFrame } | { ok: false; code: RemoteErrorCode } {
  if (new TextEncoder().encode(text).byteLength > REMOTE_LIMITS.maxFrameBytes) return { ok: false, code: 'frame-too-large' }
  if (nestingDepth(text) > REMOTE_LIMITS.maxFrameDepth) return { ok: false, code: 'malformed' }
  let value: unknown
  try { value = JSON.parse(text) } catch { return { ok: false, code: 'malformed' } }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, code: 'malformed' }
  const type = (value as { type?: unknown }).type
  if (!isRemoteFrameType(type)) return { ok: false, code: 'malformed' }
  if (from === 'client' && !(REMOTE_CLIENT_FRAMES as readonly string[]).includes(type)) return { ok: false, code: 'malformed' }
  if (type === 'command' && !isRemoteCommand((value as { command?: unknown }).command)) return { ok: false, code: 'unknown-command' }
  return { ok: true, frame: value as RemoteFrame }
}

// ---- Pairing ------------------------------------------------------------------------------------------------------
//
// The desktop shows a QR with `pairingUri(...)`. The phone pins the certificate fingerprint from it, then POSTs a
// `RemotePairRequest` to `https://host:port/pair` over that pinned TLS. The desktop asks "Pair <deviceName>?" and
// answers only after the person clicks. A code is good for one attempt, whatever its outcome, and attempts are limited
// per IP address (`REMOTE_LIMITS.pairingAttemptsPerWindow`). Failures are 4xx with `{ code }` from
// `REMOTE_PAIRING_ERROR_CODES`; a code that matches no offer on screen is `pairing-invalid`.
//
// The certificate is self-signed and names no host: the phone trusts it only by comparing the SHA-256 of the DER it
// receives with the `fp` it read from the QR, and never by host name. A mismatch closes the connection.

export const REMOTE_PAIRING_SCHEME = 'oxespace'
export const REMOTE_PAIRING_PATH = '/pair'
/** The WebSocket endpoint, on the same pinned TLS port. */
export const REMOTE_WS_PATH = '/v1/ws'
/** Front D2: in the desktop's hello, it reads `auth.features`; a phone sends them only then. */
export const REMOTE_CLIENT_FEATURES_FEATURE = 'client.features'
/**
 * Front D2: what a phone may announce in `auth.features`: proof of possession bound to the connection, an encrypted
 * offline cache, read-only channels. Negotiated both ways, so neither side needs a new protocol version.
 */
export const REMOTE_PHONE_FEATURES = ['auth.pop.v1', 'cache.offline', 'channels.read'] as const

/** What the QR carries. `fp` is the SHA-256 of the certificate's DER, as 64 lowercase hex characters. */
export interface RemotePairingQr {
  v: number
  host: string
  port: number
  fp: string
  /** One-time code: 128 random bits, base64url without padding (22 characters). */
  code: string
  /** The desktop's display name ("OXESpace" or the person's choice), never the host name, an account or a path. */
  name?: string
  /**
   * 1.5.2 (OXE-179): when the one-time code expires, epoch ms on the desktop's clock, a non-negative integer. It only
   * tells the phone; the desktop alone decides whether a code is still valid. An older desktop's QR has none.
   */
  exp?: number
}

export interface RemotePairRequest {
  code: string
  deviceName: string
  /** EC P-256 public key, SubjectPublicKeyInfo DER, base64url without padding. The private key stays in the Keystore. */
  publicKey: string
}

export interface RemotePairResponse {
  deviceId: string
  accessToken: string
  expiresInMs: number
}

/** Why `POST /pair` refused; `reserved-name` is a device name only the app may speak as (the lists below). */
export const REMOTE_PAIRING_ERROR_CODES = ['pairing-expired', 'pairing-used', 'pairing-refused', 'pairing-locked', 'too-many-devices', 'malformed', 'pairing-invalid', 'reserved-name'] as const
export type RemotePairingErrorCode = typeof REMOTE_PAIRING_ERROR_CODES[number]

/**
 * Names a phone may not give itself, from their one source (B10 `reservedNameIn`, shared/approval-rules.ts): the
 * desktop answers `reserved-name`, and the phone checks the same lists before asking. These are refused wherever they
 * appear in the name ("OXESpace: update"). The desktop compares after folding case, accents, invisible characters and
 * look-alike letters and digits, so a name that passes the phone's plain check may still be refused.
 */
export const REMOTE_RESERVED_NAME_FRAGMENTS: readonly string[] = [...RESERVED_APP_NAMES]
/** Generic words the phone refuses as the whole name ("Chat", "Sistema"); "filesystem" stays allowed. The desktop also refuses the
 * first words ("Sistema", "App") at the start of a longer name (#247); the phone checks them as whole names only. */
export const REMOTE_RESERVED_NAMES: readonly string[] = [...RESERVED_EXACT_NAMES, ...RESERVED_FIRST_WORDS]

const BASE64URL = /^[A-Za-z0-9_-]+$/
/** Base64url without padding of exactly `bytes` bytes. */
const base64urlOf = (value: unknown, bytes: number): value is string =>
  typeof value === 'string' && BASE64URL.test(value) && value.length === Math.ceil(bytes * 4 / 3)

export const isCertificateFingerprint = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
export const isPairingCode = (value: unknown): value is string => base64urlOf(value, 16)
export const isHelloChallenge = (value: unknown): value is string => base64urlOf(value, 32)
/** An uncompressed P-256 SubjectPublicKeyInfo is 91 bytes. */
export const isDevicePublicKey = (value: unknown): value is string => base64urlOf(value, 91)

const isHost = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9.:-]{1,253}$/.test(value)
const isPort = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65_535
/** Control characters, C0, DEL and C1, the set Kotlin's `isISOControl` refuses. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/
const isDisplayName = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= REMOTE_LIMITS.maxDeviceNameLength && !CONTROL.test(value)
const PAIRING_KEYS = ['v', 'host', 'port', 'fp', 'code', 'name', 'exp'] as const
/** `exp`: a non-negative integer in plain decimal digits, within Number's safe range. */
const EXP_TEXT = /^[0-9]{1,15}$/

/** `oxespace://pair?v=…&host=…&port=…&fp=…&code=…[&name=…][&exp=…]` */
export function pairingUri(qr: RemotePairingQr): string {
  const query = new URLSearchParams({ v: String(qr.v), host: qr.host, port: String(qr.port), fp: qr.fp, code: qr.code })
  if (qr.name !== undefined) query.set('name', qr.name)
  if (qr.exp !== undefined) query.set('exp', String(Math.trunc(qr.exp)))
  return `${REMOTE_PAIRING_SCHEME}://pair?${query.toString()}`
}

/**
 * Reads a pairing QR, as strictly as the Android reader: each key at most once (two readers must never see different
 * codes), `v` exactly this protocol's version, the port in plain decimal digits, and no control character in the name.
 * The phone also refuses a host outside the LAN; that rule is the app's, not the contract's.
 */
export function readPairingUri(uri: string): { ok: true; qr: RemotePairingQr } | { ok: false } {
  const prefix = `${REMOTE_PAIRING_SCHEME}://pair?`
  if (typeof uri !== 'string' || !uri.startsWith(prefix) || uri.length > 1024) return { ok: false }
  const query = new URLSearchParams(uri.slice(prefix.length))
  if (PAIRING_KEYS.some(key => query.getAll(key).length > 1)) return { ok: false }
  const portText = query.get('port') ?? '', name = query.get('name') ?? undefined, expText = query.get('exp')
  if (query.get('v') !== String(REMOTE_PROTOCOL_VERSION) || !/^[0-9]{1,5}$/.test(portText)) return { ok: false }
  // A QR without exp (an older desktop) still reads; a malformed one is refused, as the phone does.
  if (expText !== null && !EXP_TEXT.test(expText)) return { ok: false }
  const qr: RemotePairingQr = {
    v: REMOTE_PROTOCOL_VERSION, host: query.get('host') ?? '', port: Number(portText), fp: query.get('fp') ?? '', code: query.get('code') ?? '',
    ...(name !== undefined ? { name } : {}), ...(expText !== null ? { exp: Number(expText) } : {})
  }
  const valid = isHost(qr.host) && isPort(qr.port) && isCertificateFingerprint(qr.fp) && isPairingCode(qr.code) && (name === undefined || isDisplayName(name))
  return valid ? { ok: true, qr } : { ok: false }
}

/** Shape check of a pairing request body; anything else is `malformed`. */
export function readPairRequest(value: unknown): { ok: true; request: RemotePairRequest } | { ok: false; code: 'malformed' } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, code: 'malformed' }
  const input = value as Record<string, unknown>
  if (Object.keys(input).some(key => !['code', 'deviceName', 'publicKey'].includes(key))) return { ok: false, code: 'malformed' }
  if (!isPairingCode(input.code) || !isDisplayName(input.deviceName) || !isDevicePublicKey(input.publicKey)) return { ok: false, code: 'malformed' }
  return { ok: true, request: { code: input.code, deviceName: input.deviceName, publicKey: input.publicKey } }
}

/**
 * Shape check of a refresh signature: base64url of an ASN.1 DER ECDSA signature (SEQUENCE of two INTEGERs, 8 to 72
 * bytes for P-256). The signature itself is verified by the desktop's crypto; anything else is refused before that.
 */
export function isDerSignature(value: unknown): value is string {
  if (typeof value !== 'string' || !BASE64URL.test(value) || value.length < 11 || value.length > 96) return false
  let binary: string
  try { binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4)) } catch { return false }
  return binary.length >= 8 && binary.length <= 72 && binary.charCodeAt(0) === 0x30 && binary.charCodeAt(1) === binary.length - 2 && binary.charCodeAt(2) === 0x02
}

/** The exact text a refresh signs (UTF-8): binds the signature to this desktop's certificate, the device and the connection. */
export function refreshSigningInput(fp: string, deviceId: string, nonce: string): string {
  return `oxespace-refresh:1:${fp}:${deviceId}:${nonce}`
}

/**
 * Front D3: the exact text an access token's proof signs (UTF-8). Bound to this desktop's certificate, the device, this
 * connection's challenge and the token itself; the token never leaves the TLS connection, only the signature does.
 */
export function popSigningInput(fp: string, deviceId: string, nonce: string, accessToken: string): string {
  return `oxespace-pop:1:${fp}:${deviceId}:${nonce}:${accessToken}`
}

/** Crockford base32: no I, L, O or U, so the code reads aloud without confusion. */
const VERIFICATION_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/**
 * The 6 characters both screens show while pairing ("Check the code <verification> on the phone"): the first 30 bits
 * of SHA-256 over the device public key's SPKI DER bytes, in Crockford base32. Each side hashes with its own crypto
 * and passes the 32-byte digest here.
 */
export function pairingVerification(spkiSha256: Uint8Array): string {
  if (spkiSha256.length !== 32) throw new Error('Expected a SHA-256 digest')
  let bits = 0
  for (let index = 0; index < 4; index += 1) bits = bits * 256 + spkiSha256[index]
  bits = Math.floor(bits / 4)
  let text = ''
  for (let index = 0; index < 6; index += 1) { text = VERIFICATION_ALPHABET[bits % 32] + text; bits = Math.floor(bits / 32) }
  return text
}

// ---- Payloads (M4, M5) --------------------------------------------------------------------------------------------
//
// What `event.data`, `snapshot.data`, command `args` and `ack.result` carry, per topic and command. Everything is
// derived from data the desktop already has. No absolute path, secret, native session id or provider token is sent,
// and text is cut to fit a frame. Before anything leaves the desktop, the app's redactor removes secrets from
// terminal output, tool output and detail, request commands and warnings; `redacted` says how many values it replaced.

export const REMOTE_TEXT_LIMITS = {
  /** Characters of one timeline item's text (message, reasoning, tool output) sent to the phone. */
  itemText: 8_000,
  /** Characters of a tool's detail line or a request's command as shown. */
  detail: 2_000,
  /** Characters of terminal output per event frame. */
  terminalChunk: 32_000,
  /** Items per page of a conversation snapshot. */
  threadPage: 50,
  /** Characters of a delegation's objective. */
  objective: 500,
  /** Front C: characters of one channel message sent to the phone. */
  channelText: 4_000,
  /** Front C: channel events in a snapshot. */
  channelPage: 50
} as const

// ---- workspaces: snapshot and every event carry the whole list (it is small) ---------------------------------------
export interface RemotePane {
  id: string
  /** Display name, else the agent's or the shell's; never a path. */
  title: string
  kind: 'terminal' | 'agent' | 'other'
  /** Manifest id (claude, codex…) when an agent runs in it. */
  agent?: string
  agentState?: 'working' | 'blocked' | 'done' | 'idle' | 'unknown'
  /**
   * The person turned "allow from phone" on for this pane on the desktop; `terminal.write` works only here. Off by default,
   * off again when the app restarts, and never changed by the phone or an MCP tool.
   */
  phoneWrite: boolean
  /** 1.5.0 F10 (BE-A46-c5, #658/#706): the pane's agent has a conversation the phone can read with `pane.conversation`. */
  conversation?: boolean
}
export interface RemoteWorkspace {
  id: string; name: string; active: boolean; panes: RemotePane[]
  /** 1.5.0 A67 (#693): the colour slot the desktop shows (1–8), chosen or derived (shared/workspace-color.ts). */
  color?: number
}
export interface RemoteWorkspacesData { workspaces: RemoteWorkspace[] }

// ---- threads: the list -------------------------------------------------------------------------------------------
export interface RemoteThreadSummary {
  id: string
  workspaceId: string
  title: string
  provider: 'claude' | 'codex' | 'antigravity'
  status: 'idle' | 'running' | 'approval' | 'interrupted' | 'failed'
  lastTurnStatus?: 'running' | 'completed' | 'failed' | 'interrupted'
  /** Background tasks still running after the turn ended. */
  backgroundRunning?: number
  /** Requests waiting for a person in this conversation. */
  pendingRequests: number
  updatedAt: number
}
/** Snapshot: every conversation not archived, newest first, in pages if needed. */
export interface RemoteThreadsSnapshot { threads: RemoteThreadSummary[] }
/** Event: what changed. */
export interface RemoteThreadsEvent { upsert?: RemoteThreadSummary[]; removed?: string[] }

// ---- thread: one conversation (target = thread id) ----------------------------------------------------------------
/**
 * What a tool step changed (CCR #509 §3): paths relative to the project (any outside it is dropped), at most
 * `REMOTE_DIFF_LIMITS.files` files, and a unified `patch` of at most `REMOTE_DIFF_LIMITS.patchBytes`, cut at a hunk
 * boundary and redacted like tool output. A binary file is listed with zero counts and no patch.
 */
export interface RemoteToolDiff { files: RemoteToolDiffFile[]; patch?: string; truncated?: boolean }
export interface RemoteToolDiffFile { path: string; additions: number; deletions: number }
/** A message waiting in the conversation's queue (CCR #509 §4), in send order. */
export interface RemoteQueuedPreview { id: string; text: string; truncated?: boolean }
export const REMOTE_DIFF_LIMITS = { files: 20, patchBytes: 8_192 } as const
export const REMOTE_QUEUE_PREVIEW = { items: 5, text: 200 } as const
/**
 * The timeline items the phone shows. Left out on purpose: location and cwd, session ids, context usage, turn cost,
 * CLI commands, model pickers, configuration, absolute file paths, message context paths and attachment names.
 * Turn-diff file paths come only inside a tool step's `diff`, project-relative, with a bounded, redacted patch.
 * `delta` events are folded into the message they extend, so the phone gets the whole text.
 */
export type RemoteThreadItem =
  | { type: 'message'; id: string; role: 'user' | 'assistant'; text: string; truncated?: boolean; attachments?: number }
  | { type: 'reasoning'; id: string; text: string; truncated?: boolean; completed: boolean }
  | { type: 'tool'; id: string; name: string; state: 'running' | 'completed' | 'failed' | 'unknown' | 'cancelled'; detail: string; output?: string; outputTruncated?: boolean; exitCode?: number; filesChanged?: number; interrupted?: boolean; redacted?: number; diff?: RemoteToolDiff }
  | { type: 'plan'; id: string; steps: { label: string; status: 'pending' | 'inProgress' | 'completed' | 'blocked' | 'skipped' | 'failed' }[] }
  | { type: 'request'; id: string; requestId: string; kind: 'approval' | 'question' | 'permissions' | 'elicitation' | 'tool'; title: string; state: 'pending' | 'resolved' | 'cancelled' | 'expired' }
  | { type: 'subagent'; id: string; state: 'running' | 'completed' | 'failed' | 'interrupted' | 'unknown'; agents: number }
  | { type: 'completed'; id: string; status: 'completed' | 'interrupted' | 'failed'; errorCode?: string }

export interface RemoteThreadHeader extends RemoteThreadSummary {
  model?: string
  queued: number
  /** Whether the provider can take a message while a turn runs. */
  canSteer: boolean
  /** While `status` is running or approval: how long the current turn has run, measured when this was built (CCR #509 §1). */
  turnElapsedMs?: number
  /** While a turn runs: time since the provider last sent anything (CCR #509 §2). */
  quietMs?: number
  /** The first `REMOTE_QUEUE_PREVIEW.items` queued messages, each cut to `REMOTE_QUEUE_PREVIEW.text` characters (CCR #509 §4). */
  queuedPreview?: RemoteQueuedPreview[]
}
/** Snapshot: the newest page; `thread.history` asks for older ones. */
export interface RemoteThreadSnapshot { thread: RemoteThreadHeader; items: { seq: number; item: RemoteThreadItem }[]; hasMore: boolean }
/**
 * Event: one read of what changed since the last cursor, filtered. An item with a known id replaces the previous one
 * (messages grow). When the desktop cannot resume from the cursor, the gateway sends a fresh snapshot instead.
 */
export interface RemoteThreadEvent { thread: RemoteThreadHeader; items: { seq: number; item: RemoteThreadItem }[] }

// ---- pendingRequests: snapshot and every event carry the whole list ------------------------------------------------
/** A request as the desktop shows it, with what the phone needs to decide, nothing more. */
export interface RemotePendingRequest {
  threadId: string
  workspaceId: string
  threadTitle: string
  requestId: string
  generation: number
  kind: 'approval' | 'question' | 'permissions' | 'elicitation' | 'tool'
  title: string
  detail?: string
  /** The command line as the desktop's prompt shows it, redacted and cut to `REMOTE_TEXT_LIMITS.detail`. */
  command?: string
  /** Working directory relative to the project root, `.` for the root; left out when outside it. */
  cwd?: string
  reason?: string
  toolName?: string
  /** Files it would write, relative to the project root. */
  paths?: string[]
  /**
   * The desktop's risk for this request, in the same four words the desktop's approval modal shows (CCR #364). Main
   * fills it from riskFromShell / riskFromSql / the tool's declaration. A phone that reads an unknown value treats it
   * as `critical` (Deny leading), as REMOTE_UNKNOWN_VALUES says (#354), so a later level needs no protocol bump.
   */
  risk?: 'low' | 'medium' | 'high' | 'critical'
  /**
   * Short action/impact summary authored exclusively by the desktop's local classifier (never the agent's `title`,
   * `detail`, or `reason`), so the phone can label critical requests without trusting agent-written text (OXE-164).
   * Absent on older desktops or when the desktop has no local impact classification: the phone falls back to its catalog.
   */
  desktopImpactSummary?: string
  warnings?: string[]
  /** Values the redactor replaced in `command` and `warnings`. */
  redacted?: number
  /** Questions without `secret` only, with options as on the desktop. */
  questions?: { id: string; header?: string; question: string; options?: { label: string; description?: string }[]; multiple?: boolean; required?: boolean }[]
  /**
   * True when the phone is not shown all of it: the command, detail, a warning, a question or an option was cut to
   * `REMOTE_TEXT_LIMITS.detail`, or files, the working directory, warnings past 20, questions past 20 or options past 50
   * were left out. An approval is then offered no `accept` (deny only, as in B10) and says the full text is on the
   * desktop; an `accept` sent anyway is `forbidden`. A question is then `answerable: false` with no decisions: it is
   * answered on the desktop only, and any `thread.respondRequest` for it is `forbidden`.
   */
  truncated?: true
  /** Offered by the provider; "accept for the session" is never offered on the phone, nor `accept` when `truncated`. */
  decisions: ('accept' | 'decline' | 'cancel')[]
  /**
   * False when only the desktop can answer: guarded requests, permissions, elicitation, tool and secret questions.
   * `thread.respondRequest` on one of these is `forbidden`.
   */
  answerable: boolean
  createdAt: number
  expiresAt?: number
}
export interface RemotePendingRequestsData { requests: RemotePendingRequest[] }

/**
 * The four risk words of the desktop's approval modal (`APPROVAL_RISKS`), the one list the phone's risk fields use
 * (pending requests here, agent rows in S7.1). A test keeps it equal to the desktop's list and to the field above.
 */
export const REMOTE_APPROVAL_RISKS = ['low', 'medium', 'high', 'critical'] as const
export type RemoteApprovalRisk = typeof REMOTE_APPROVAL_RISKS[number]

// ---- terminal: read-only (target = pane id) -----------------------------------------------------------------------
/** Snapshot: what the ring keeps, in pages of `terminalChunk`. Event: what came after. ANSI escapes as is. */
export interface RemoteTerminalData {
  data: string
  /** The phone was away longer than the ring is deep: clear the view before this. */
  truncated: boolean
  redacted?: number
  /**
   * 1.4.3 P4: the pane's screen, on the FIRST page of a snapshot only (a page of its own: its `data` is empty), never on
   * an event. A phone that reads it resets
   * its view to `cols` × `rows`, feeds `ansi` once and skips that snapshot's `data` pages (the same ring); then it applies
   * events as before. Absent (an older desktop, or over the frame budget): behave as without it.
   */
  snapshot?: RemoteTerminalSnapshot
}
/**
 * xterm's own serialization of the pane's screen: up to 200 rows of scrollback, then the screen, the modes (the
 * alternate screen when a full-screen app holds it) and the cursor. Built only from text already redacted.
 */
export interface RemoteTerminalSnapshot { ansi: string; cols: number; rows: number }

// ---- jobs and delegations: snapshot and every event carry the whole list -------------------------------------------
/** No command line or cwd: arguments can carry secrets. The label is what the person named it. */
export interface RemoteJob { id: string; workspaceId: string; label: string; status: 'pending' | 'running' | 'exited' | 'failed' | 'killed'; exitCode: number | null; startedAt: number; finishedAt: number | null }
export interface RemoteJobsData { jobs: RemoteJob[] }
/** No path, cwd, base commit, evidence, context or handoff; the objective cut to `REMOTE_TEXT_LIMITS.objective`. */
export interface RemoteDelegation { id: string; workspaceId: string; objective: string; state: string; error?: string; branch?: string; destinationThreadId?: string; updatedAt: number }
export interface RemoteDelegationsData { delegations: RemoteDelegation[] }

// ---- agents: every agent in the seven states (S7.1, CCR #513 §6) ----------------------------------------------------
/** The desktop's seven states, in precedence order (shared/types/agents.ts AGENT_STATES; a test keeps them equal). */
export const REMOTE_AGENT_STATES = ['needs-you', 'failed', 'working', 'finished', 'idle', 'stopped', 'unknown'] as const
export type RemoteAgentState = typeof REMOTE_AGENT_STATES[number]
/** `thread` is a conversation; the phone says "Conversation". */
export const REMOTE_AGENT_KINDS = ['pane', 'thread', 'delegation', 'work'] as const
export type RemoteAgentKind = typeof REMOTE_AGENT_KINDS[number]
/** Each source answers on its own; one listed here could not be read, and the others still show. */
export const REMOTE_AGENT_SOURCES = ['panes', 'threads', 'delegations', 'work'] as const
export type RemoteAgentSource = typeof REMOTE_AGENT_SOURCES[number]
/*
 * On the wire, kind, state and source are written out as words, not as the lists above: the phone reads them as text
 * (like `RemoteThreadSummary.status`), so a value a newer desktop adds still reads. An unknown state shows as
 * `unknown`, a row of an unknown kind is skipped, an unknown source ignored (MOBILE review of #531). A test keeps these
 * words equal to the lists.
 */

/** The oldest pending request of an agent: main-built, never the agent's own text. */
export interface RemoteAgentRequest {
  requestId: string
  /** Main's words in English: the fallback when the phone has no words for `titleCode`. */
  title: string
  /** The same title as a C3 code and its parameters, for the phone to word in its own language (DESIGN H1). */
  titleCode: string
  titleParams: Record<string, unknown>
  /** The four risk words, never colours (DESIGN FINDING M); null when nothing assessed it (a pane's own prompt). */
  risk: RemoteApprovalRisk | null
  /** False when only the desktop can answer it (a pane's own prompt): the phone says "Answer on the computer". */
  answerable: boolean
}

/**
 * One agent, already mapped to the seven states: the phone never re-implements the mapping. Never carries a path, a
 * worktree, a session id or a cost.
 */
export interface RemoteAgentRow {
  kind: 'pane' | 'thread' | 'delegation' | 'work'
  /** The source's own id; for a conversation, the thread id the phone opens it with. */
  id: string
  /**
   * Higher on every change of this row. One counter for all rows, seeded from the clock at start; a restart always
   * begins with a snapshot. The phone keeps the highest `rev` per key, removed keys included, and applies an upsert or
   * a removal only when its `rev` is higher; a snapshot replaces everything it holds.
   */
  rev: number
  state: 'needs-you' | 'failed' | 'working' | 'finished' | 'idle' | 'stopped' | 'unknown'
  provider: 'claude' | 'codex' | 'antigravity' | 'other'
  title: string
  since: number
  request?: RemoteAgentRequest
  /** While `needs-you`: when the phone may nudge (the desktop's needs-you timer, S7.2). Not sent before S7.2. */
  nudgeAfterMs?: number
}
export interface RemoteAgentKey { kind: 'pane' | 'thread' | 'delegation' | 'work'; id: string; rev: number }
/** Snapshot: every row, in pages if needed. */
export interface RemoteAgentsSnapshot { rows: RemoteAgentRow[]; unavailable: ('panes' | 'threads' | 'delegations' | 'work')[] }
/** Event: what changed, and what left (with the `rev` at which it left). */
export interface RemoteAgentsEvent { upsert?: RemoteAgentRow[]; removed?: RemoteAgentKey[]; unavailable: ('panes' | 'threads' | 'delegations' | 'work')[] }

// ---- commands: args, and ack.result -------------------------------------------------------------------------------
/**
 * `clientId` is made by the phone once per message and repeated on a resend after reconnecting; the desktop applies a
 * given clientId once within `REMOTE_LIMITS.clientIdDedupeMs`, so nothing is sent twice. `text` ≤ `maxTextLength`.
 */
export interface RemoteThreadSendArgs { threadId: string; text: string; clientId: string }
export interface RemoteThreadSteerArgs { threadId: string; text: string; clientId: string }
export interface RemoteThreadInterruptArgs { threadId: string }
/**
 * After biometric confirmation on the phone. Only accept, decline or cancel, and answers to questions that are not
 * secret. Refusals are `not-pending`, `stale-generation`, and `forbidden` for a request that is not answerable.
 */
export interface RemoteRespondRequestArgs {
  threadId: string
  requestId: string
  generation: number
  response: { decision?: 'accept' | 'decline' | 'cancel'; answers?: Record<string, string[]>; reason?: string }
}
export interface RemoteRespondRequestResult { resolution: string }
/** Only on a pane with `phoneWrite`, else `pane-not-shared`; `data` ≤ `REMOTE_LIMITS.terminalWriteBytes`. */
export interface RemoteTerminalWriteArgs { paneId: string; data: string }
/**
 * 1.5.0 · The phone has this terminal open and asks for the grid that fits its own screen, so a full-screen CLI draws
 * for the phone (before, the phone only panned over the desktop's grid). Used only when the desktop's hello lists
 * `terminal.resize`. On any pane the phone can see (a hidden one is `pane-not-shared`); `cols` and `rows` inside
 * `REMOTE_TERMINAL_GRID`. The hold lasts while the phone renews it (send it again at least once a minute) and ends with
 * `terminal.release`, a disconnect, or the person taking the size back on the desktop; the desktop's own size returns.
 * After a take-back the answer is `forbidden` until the phone sends `terminal.release` (it left the terminal).
 */
export interface RemoteTerminalResizeArgs { paneId: string; cols: number; rows: number }
/** Lets go of a size taken with `terminal.resize`. Idempotent: without a hold it is still `ok`. */
export interface RemoteTerminalReleaseArgs { paneId: string }
/** The grid a phone may ask for: the same bounds as the snapshot a phone is sent. */
export const REMOTE_TERMINAL_GRID = { minCols: 20, maxCols: 500, minRows: 5, maxRows: 200 } as const
/** Older items of a conversation, for scrolling back. `ack.result` is a `RemoteThreadSnapshot` page. */
export interface RemoteThreadHistoryArgs { threadId: string; beforeSeq: number }
/**
 * The person looked at this agent on the phone. Idempotent; an unknown key is `ok`, so it never tells whether a key
 * exists.
 */
export interface RemoteAgentMarkSeenArgs { kind: RemoteAgentKind; id: string }
/** 1.5.0 F10 (BE-A46-c5, #706): a page of a pane's agent conversation, newest first; `cursor` for "Load earlier". */
export interface RemotePaneConversationArgs { paneId: string; cursor?: string }
/**
 * 1.5.0 F10 (BE-A46-c5, #706): what `pane.conversation` gives (`ack.result`) and the `paneConversation` snapshot. `items`
 * go oldest to newest within the page, each id stable; `cursor` asks for the page before it, null at the oldest; `epoch`
 * grows when the pane's agent starts a new session. `agent` is the manifest id (claude, codex…), text, never an enum.
 */
export interface RemotePaneConversationPage {
  agent: string
  title?: string
  items: { seq: number; item: RemoteThreadItem }[]
  cursor: string | null
  epoch: number
}

/**
 * 1.5.0 F10 (BE-A46-c5, #706): a `paneConversation` event. It says only that the conversation changed, never what: the
 * phone reads the newest page again with `pane.conversation`. At most one per two seconds. With `conversation-changed`,
 * `RemoteErrorFrame.reason` may say `new-session` (another session) or `rewritten` (the session file was rewritten or cut).
 */
export interface RemotePaneConversationEvent { changed: true }

/** The args each command takes. */
export interface RemoteCommandArgs {
  'thread.send': RemoteThreadSendArgs
  'thread.steer': RemoteThreadSteerArgs
  'thread.interrupt': RemoteThreadInterruptArgs
  'thread.respondRequest': RemoteRespondRequestArgs
  'terminal.write': RemoteTerminalWriteArgs
  'thread.history': RemoteThreadHistoryArgs
  'agent.markSeen': RemoteAgentMarkSeenArgs
  'pane.conversation': RemotePaneConversationArgs
  'terminal.resize': RemoteTerminalResizeArgs
  'terminal.release': RemoteTerminalReleaseArgs
}

// ---- channels (front C, read-only; only with `channels.read`) ----------------------------------------------------
/** A member as the phone shows it: its name, provider and whether it leads or is working now. No model, account or thread. */
export interface RemoteChannelMember { label: string; provider: string; lead: boolean; busy: boolean }
/** One channel of a workspace; the purpose and names redacted like any free text. */
export interface RemoteChannel { id: string; workspaceId: string; name: string; purpose: string; members: RemoteChannelMember[]; openTasks: number; lastSeq: number; updatedAt: number }
/** Snapshot and every event of `channels`: the whole list. `enabled` is false while the beta is off on the desktop. */
export interface RemoteChannelsData { enabled: boolean; channels: RemoteChannel[] }
/** One line of a channel: who wrote it (`label` for a member or an agent), redacted and cut to `channelText`. */
export interface RemoteChannelEvent {
  seq: number
  kind: 'message' | 'assigned' | 'result' | 'failed' | 'interrupted' | 'cancelled' | 'transferred' | 'note'
  from: 'person' | 'member' | 'agent' | 'system'
  label?: string
  text: string
  truncated?: boolean
  /** A note's reason, a code the phone words itself. */
  code?: string
  createdAt: number
}
/** Snapshot of `channel` (target: the channel id): the newest events, oldest first. */
export interface RemoteChannelSnapshot { channel: { id: string; name: string; purpose: string }; events: RemoteChannelEvent[]; hasMore: boolean }
/** Event of `channel`: what was appended since the cursor, oldest first. */
export interface RemoteChannelEvents { events: RemoteChannelEvent[] }
