// @vitest-environment node
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { removeTempDir } from '../helpers/removeTempDir'

const hook = createRequire(import.meta.url)('../../scripts/verify-packaged-native.cjs')
let project: string

beforeEach(() => { project = mkdtempSync(join(tmpdir(), 'oxe-native-pack-')) })
afterEach(() => { removeTempDir(project) })

function check(platform: string, target: string, arch = 1) {
  return hook({
    appOutDir: join(project, 'stage'), packager: { projectDir: project },
    electronPlatformName: platform, targets: [{ name: target }], arch
  })
}

it.each(['linux', 'darwin'])('rejects a mismatched CPU and swapped artifacts on %s', async platform => {
  const mac = platform === 'darwin'
  const stage = join(project, 'stage', mac ? 'OXESpace.app/Contents/Resources' : 'resources', 'bin')
  for (const arch of [1, 3]) {
    const data = Buffer.alloc(64)
    if (mac) {
      data.writeUInt32LE(0xfeedfacf)
      data.writeUInt32LE(arch === 3 ? 0x0100000c : 0x01000007, 4)
      data.writeUInt32LE(2, 12)
      data.writeUInt32LE(1, 16)
      data.writeUInt32LE(8, 20)
    } else {
      data.writeUInt32BE(0x7f454c46)
      data[4] = 2
      data[5] = 1
      data.writeUInt16LE(2, 16)
      data.writeUInt16LE(arch === 3 ? 183 : 62, 18)
    }
    const addon = Buffer.from(data)
    if (mac) addon.writeUInt32LE(6, 12)
    else addon.writeUInt16LE(3, 16)
    for (const directory of [join(project, 'out', 'native'), stage]) {
      mkdirSync(directory, { recursive: true })
      writeFileSync(join(directory, 'oxe-pty-daemon'), data, { mode: 0o755 })
      writeFileSync(join(directory, 'oxe-chat.node'), addon)
    }
    await expect(check(platform, 'dir', arch === 1 ? 3 : 1)).rejects.toThrow(mac ? 'Mach-O' : 'ELF')
    if (process.platform === 'win32') {
      await expect(check(platform, 'dir', arch)).rejects.toThrow('executable bit')
    } else {
      await check(platform, 'dir', arch)
      writeFileSync(join(stage, 'oxe-chat.node'), data)
      await expect(check(platform, 'dir', arch)).rejects.toThrow(mac ? 'Mach-O' : 'ELF')
    }
  }
})

it.each(['linux', 'win32'])('checks both %s artifacts before distribution', async platform => {
  const win = platform === 'win32'
  const payload = Buffer.alloc(512)
  if (win) {
    payload.write('MZ')
    payload.writeUInt32LE(64, 60)
    payload.write('PE', 64)
    payload.writeUInt16LE(0x8664, 68)
    payload.writeUInt16LE(0x20b, 88)
  } else {
    payload.writeUInt32BE(0x7f454c46)
    payload[4] = 2
    payload[5] = 1
    payload.writeUInt16LE(2, 16)
    payload.writeUInt16LE(62, 18)
  }
  const addon = Buffer.from(payload)
  if (win) addon.writeUInt16LE(0x2000, 86)
  else addon.writeUInt16LE(3, 16)
  const daemon = win ? 'oxe-pty-daemon.exe' : 'oxe-pty-daemon'
  const stage = join(project, 'stage', 'resources', 'bin')
  const target = win ? 'nsis' : 'AppImage'
  await expect(check(platform, target)).rejects.toThrow(daemon)
  for (const directory of [join(project, 'out', 'native'), stage]) {
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, daemon), payload, { mode: 0o755 })
    writeFileSync(join(directory, 'oxe-chat.node'), addon)
    if (win) {
      mkdirSync(join(directory, 'conpty'))
      writeFileSync(join(directory, 'conpty', 'conpty.dll'), addon)
      writeFileSync(join(directory, 'conpty', 'OpenConsole.exe'), payload)
    }
  }
  const daemonPath = join(stage, daemon)
  const altered = Buffer.from(payload)
  altered[400] = 1
  writeFileSync(daemonPath, altered)
  await expect(check(platform, target)).rejects.toThrow('Unexpected binary content')
  writeFileSync(daemonPath, payload)
  // Windows cannot represent a POSIX executable bit.
  if (!win && process.platform === 'win32') {
    await expect(check(platform, target)).rejects.toThrow('executable bit')
    return
  }
  await check(platform, target)
  if (win) {
    for (const [file, original] of [['OpenConsole.exe', payload], ['conpty.dll', addon]] as const) {
      const modified = Buffer.from(original)
      modified[400] = 1
      writeFileSync(join(stage, 'conpty', file), modified)
      await expect(check(platform, target)).rejects.toThrow('Unexpected binary content')
      writeFileSync(join(stage, 'conpty', file), original)
    }
    writeFileSync(daemonPath, addon)
    await expect(check(platform, target)).rejects.toThrow('Expected x64 PE')
    const withCertificate = Buffer.concat([payload, Buffer.alloc(32)])
    withCertificate.writeUInt32LE(42, 88 + 64)
    withCertificate.writeUInt32LE(payload.length, 88 + 144)
    withCertificate.writeUInt32LE(32, 88 + 148)
    writeFileSync(daemonPath, withCertificate)
    await check(platform, target)
    withCertificate[400] = 1
    writeFileSync(daemonPath, withCertificate)
    await expect(check(platform, target)).rejects.toThrow('Unexpected binary content')
    writeFileSync(daemonPath, payload)
  } else {
    chmodSync(join(stage, daemon), 0o644)
    await expect(check(platform, target)).rejects.toThrow('executable bit')
    chmodSync(join(stage, daemon), 0o755)
  }
  addon[400] = 1
  writeFileSync(join(stage, 'oxe-chat.node'), addon)
  await expect(check(platform, target)).rejects.toThrow('Unexpected binary content')
  writeFileSync(join(stage, 'oxe-chat.node'), 'broken')
  await expect(check(platform, 'dir')).rejects.toThrow('Expected x64')
})
