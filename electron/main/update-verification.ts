import { createHash, createPublicKey, verify } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { load } from 'js-yaml'
import type { AppUpdateChannel } from '../../shared/types/updater'
import trust from './update-trust.json'

const REPOSITORY = 'propagno/oxespace'
const MAX_AGE = 90 * 24 * 60 * 60 * 1000
export const HEX_DIGEST = /^[0-9a-f]{64}$/
const MAX_METADATA = 128 * 1024
const KEYS: readonly string[] = trust.publicKeys

export interface VerifiedUpdate {
  version: string
  expires: number
  sha256: string
  size: number
}

interface Asset { name: string; sha256: string; size: number }
export interface Offer { version: string; files: unknown; tag?: string }
export interface Options {
  channel: AppUpdateChannel
  platform: NodeJS.Platform
  newer: (version: string, previous: string) => boolean
  current: string
}

export function hasUpdateTrust(): boolean {
  return KEYS.length > 0 && process.arch === 'x64' && ['linux', 'win32'].includes(process.platform)
}

export function allowedUpdateVersion(version: string, channel: AppUpdateChannel): boolean {
  return /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})(?:-beta\.(?:0|[1-9]\d{0,8}))?$/.test(version)
    && (!version.includes('-') || channel === 'beta')
}

export function requireValid(condition: unknown, field: string): asserts condition {
  if (!condition) throw new Error('Update verification failed: ' + field)
}

// Only bundled SPKI keys can establish trust. Never use a key from the feed, a preference or an environment variable.
function verifySignature(bytes: Buffer, signature: Buffer): void {
  const encoded = signature.toString('ascii').trim()
  requireValid(/^[A-Za-z0-9+/]{86}==$/.test(encoded), 'signature format')
  requireValid(KEYS.some(pem => {
    const key = createPublicKey(pem)
    return key.asymmetricKeyType === 'ed25519' && verify(null, bytes, key, Buffer.from(encoded, 'base64'))
  }), 'signature')
}

async function releaseAsset(version: string, name: string): Promise<Buffer> {
  const response = await fetch('https://github.com/' + REPOSITORY + '/releases/download/v' + version + '/' + name, {
    signal: AbortSignal.timeout(15_000)
  })
  requireValid(response.ok && response.body, 'metadata unavailable')
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, total)
      total += value.length
      requireValid(total <= MAX_METADATA, 'metadata size')
      chunks.push(Buffer.from(value))
    }
  } finally {
    await reader.cancel()
  }
}

function signedAsset(assets: Asset[], name: string): Asset {
  const matches = assets.filter(item => item.name === name)
  requireValid(matches.length === 1, 'missing or duplicate asset')
  const asset = matches[0]
  requireValid(Number.isSafeInteger(asset.size) && asset.size > 0 && HEX_DIGEST.test(asset.sha256), 'asset metadata')
  return asset
}

export async function verifySignedOffer(offer: Offer, options: Options): Promise<VerifiedUpdate & { indexDigest: string }> {
  const { version } = offer
  requireValid(allowedUpdateVersion(version, options.channel) && options.newer(version, options.current), 'version or channel')
  requireValid(offer.tag === 'v' + version, 'release tag')
  requireValid(options.platform === 'win32' || options.platform === 'linux', 'platform')
  const [bytes, signature] = await Promise.all([
    releaseAsset(version, 'update-index.json'), releaseAsset(version, 'update-index.json.sig')
  ])
  verifySignature(bytes, signature)
  const index = JSON.parse(bytes.toString('utf8'))
  const beta = version.includes('-')
  requireValid(index.schema === 1 && index.repository === REPOSITORY && index.version === version
    && index.channel === (beta ? 'beta' : 'stable') && /^[a-f0-9]{40}$/.test(index.sha) && Array.isArray(index.assets), 'identity')
  const issued = Date.parse(index.issuedAt), expires = Date.parse(index.expiresAt), now = Date.now()
  requireValid(issued <= now && expires > now && expires - issued <= MAX_AGE, 'validity period')
  const linux = options.platform === 'linux'
  const name = 'OXESpace-' + version + (linux ? '-x64.AppImage' : '-x64.exe')
  const manifestName = (beta ? 'beta' : 'latest') + (linux ? '-linux.yml' : '.yml')
  const installer = signedAsset(index.assets, name)
  const manifest = signedAsset(index.assets, manifestName)
  const raw = await releaseAsset(version, manifestName)
  requireValid(raw.length === manifest.size && createHash('sha256').update(raw).digest('hex') === manifest.sha256, 'manifest digest')
  // Match the exact file list electron-updater already parsed, including the optional Linux deb entry.
  const signed = load(raw.toString('utf8')) as Record<string, unknown>
  const info = offer as unknown as Record<string, unknown>
  requireValid(signed.version === version && signed.path === name && Array.isArray(signed.files)
    && signed.files[0]?.url === name && signed.files[0]?.size === installer.size
    && signed.files[0]?.sha512 === signed.sha512 && typeof signed.sha512 === 'string'
    && !info.packages && !info.isAdminRightsRequired
    && ['files', 'path', 'sha512', 'stagingPercentage', 'minimumSystemVersion'].every(field => isDeepStrictEqual(signed[field], info[field])), 'provider manifest')
  const indexDigest = createHash('sha256').update(bytes).digest('hex')
  return { version, expires, size: installer.size, sha256: installer.sha256, indexDigest }
}
