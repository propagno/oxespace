// @vitest-environment node
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { type BigIntStats, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { allowedUpdateVersion } from '../../electron/main/update-verification'
import { verifyInstaller, verifyOffer } from '../../electron/main/updater'
// @ts-expect-error -- plain ESM script without declaration file
import { signedIndex } from '../../scripts/ci/release-guard.mjs'

vi.mock('electron', () => ({ app: { isPackaged: false, getVersion: () => '1.6.18' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('electron-log/main.js', () => ({ default: { info: vi.fn(), warn: vi.fn() } }))

const changeIdentity = vi.hoisted(() => vi.fn<(stat: BigIntStats) => void>())
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return {
    ...fs,
    fstatSync(fd: number, options: { bigint: true }) {
      const stat = fs.fstatSync(fd, options)
      changeIdentity(stat)
      return stat
    }
  }
})

const keys = vi.hoisted(() => [] as string[])
vi.mock('../../electron/main/update-trust.json', () => ({ default: { publicKeys: keys } }))

const pair = generateKeyPairSync('ed25519')
const publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
const channel = 'stable' as const
const now = Date.now()
const installer = Buffer.from('test payload')
const asset = (name: string, data: Buffer) => ({ name, size: data.length, sha256: createHash('sha256').update(data).digest('hex') })
let userData: string

function release(version = '1.7.1', platform: NodeJS.Platform = 'win32') {
  const linux = platform === 'linux'
  const beta = version.includes('-beta.')
  const name = 'OXESpace-' + version + (linux ? '-x64.AppImage' : '-x64.exe')
  const manifestName = (beta ? 'beta' : 'latest') + (linux ? '-linux.yml' : '.yml')
  const sha512 = createHash('sha512').update(installer).digest('base64')
  const files = [{ url: name, size: installer.length, sha512 }]
  if (linux) files.push({ url: 'OXESpace-' + version + '-amd64.deb', size: 3, sha512 })
  const manifest = { version, path: name, sha512, files }
  const offer = { ...manifest, tag: 'v' + version }
  const raw = Buffer.from(JSON.stringify(manifest))
  const index = {
    schema: 1, repository: 'propagno/oxespace', version, channel: beta ? 'beta' : 'stable',
    sha: 'a'.repeat(40), issuedAt: new Date(now - 5000).toISOString(), expiresAt: new Date(now + 3600000).toISOString(),
    assets: [asset(name, installer), asset(manifestName, raw)]
  }
  const options = { platform, userData, channel, current: '1.6.0', newer: (x: string, y: string) => x > y }
  function publish(changes?: Partial<typeof index>, yaml = raw) {
    // Valid releases come from the actual publisher. Sign invalid fixtures independently.
    const fixture = Buffer.from(JSON.stringify({ ...index, ...changes }))
    const { bytes, signature } = changes
      ? { bytes: fixture, signature: sign(null, fixture, pair.privateKey).toString('base64') }
      : signedIndex(index, index.assets, index.sha, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), [publicKey], now)
    const base = 'https://github.com/propagno/oxespace/releases/download/v' + version + '/'
    const request = vi.fn(async (url: string) => {
      if (url === base + 'update-index.json') return new Response(bytes.toString())
      if (url === base + 'update-index.json.sig') return new Response(signature + '\n')
      if (url === base + manifestName) return new Response(yaml.toString())
      throw Error('unexpected URL')
    })
    vi.stubGlobal('fetch', request)
    return request
  }
  return { publish, offer, index, options }
}

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'oxespace-update-verification-'))
  keys.splice(0, keys.length, publicKey)
})
afterEach(() => {
  changeIdentity.mockReset()
  vi.unstubAllGlobals()
  rmSync(userData, { recursive: true, force: true })
})

describe('signed release verification', () => {
  it.each(['linux', 'win32'] as const)('binds %s offer, signed manifest and exact installer bytes', async platform => {
    const { publish, offer, options } = release('1.7.1', platform)
    publish()
    const update = await verifyOffer(offer, options)
    const path = join(userData, 'installer')
    writeFileSync(path, installer)
    verifyInstaller(path, update)
    expect(() => verifyInstaller(path, { ...update, expires: now - 1000 })).toThrow('expired')
    writeFileSync(path, Buffer.alloc(installer.length))
    expect(() => verifyInstaller(path, update)).toThrow('digest')
    writeFileSync(path, 'partial')
    expect(() => verifyInstaller(path, update)).toThrow('size')
  })

  it.each(['dev', 'ino'] as const)('rejects a changed %s at open even with identical size and digest', async field => {
    const { publish, offer, options } = release()
    publish()
    const update = await verifyOffer(offer, options)
    const path = join(userData, 'installer')
    writeFileSync(path, installer)
    changeIdentity.mockImplementationOnce(stat => { stat[field] += BigInt(1) })
    expect(() => verifyInstaller(path, update)).toThrow('identity')
    verifyInstaller(path, update)
  })

  it('fails closed with no pinned key or an unknown key, and supports an explicit key overlap', async () => {
    const { publish, offer, options } = release()
    const request = publish()
    keys.length = 0
    await expect(verifyOffer(offer, options)).rejects.toThrow('signature')
    keys.push(generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString())
    await expect(verifyOffer(offer, options)).rejects.toThrow('signature')
    expect(request.mock.calls).toHaveLength(4)
    keys.push(publicKey)
    await expect(verifyOffer(offer, options)).resolves.toMatchObject({ version: offer.version })
  })

  it('blocks an expired or future index, foreign provenance, duplicate assets and modified metadata', async () => {
    const { publish, offer, options, index } = release()
    for (const changes of [
      { expiresAt: new Date(now - 1000).toISOString() },
      { issuedAt: new Date(now + 600000).toISOString() },
      { expiresAt: new Date(now + 91 * 86400000).toISOString() },
      { repository: 'untrusted/repo' }, { version: '1.7.2' }, { channel: 'beta' },
      { assets: [...index.assets, index.assets[0]] }
    ]) {
      publish(changes)
      await expect(verifyOffer(offer, options)).rejects.toThrow('verification failed')
    }
    publish({}, Buffer.from('changed'))
    await expect(verifyOffer(offer, options)).rejects.toThrow('manifest digest')
    publish()
    offer.files[0].url = 'other.exe'
    await expect(verifyOffer(offer, options)).rejects.toThrow('provider manifest')
  })

  it('permits only supported channels and rejects a lower or replaced version even before installation', async () => {
    for (const version of ['1.2.3-rc.1', '1.2.3-1', '1.2.3+foo', '01.2.3', '1.2.3-beta.01']) {
      expect(allowedUpdateVersion(version, 'beta')).toBe(false)
    }
    const beta = release('1.8.0-beta.1')
    const request = beta.publish()
    await expect(verifyOffer(beta.offer, beta.options)).rejects.toThrow('channel')
    expect(request).not.toHaveBeenCalled()
    await verifyOffer(beta.offer, { ...beta.options, channel: 'beta' })
    const stable = release('1.7.2')
    stable.publish()
    await verifyOffer(stable.offer, stable.options)
    await verifyOffer(stable.offer, stable.options)
    stable.publish({ sha: 'b'.repeat(40) })
    await expect(verifyOffer(stable.offer, stable.options)).rejects.toThrow('index changed')
    const older = release('1.7.1')
    older.publish()
    await expect(verifyOffer(older.offer, older.options)).rejects.toThrow('replayed release')
    await expect(verifyOffer(older.offer, { ...older.options, current: '1.7.1' })).rejects.toThrow('version')
  })
})
