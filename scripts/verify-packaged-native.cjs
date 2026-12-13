// electron-builder afterPack hook. Also runnable against an unpacked build:
// npm run verify:packaged-native -- dist/win-unpacked
const { existsSync, lstatSync, readFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

function checkBinary(file, windows, addon) {
  const info = lstatSync(file)
  if (!info.isFile()) throw Error('Expected a regular file at ' + file)
  const data = readFileSync(file)
  // The two release targets in electron-builder.yml are both x64.
  if (windows) {
    const offset = data.length >= 64 ? data.readUInt32LE(60) : 0
    if (offset < 64 || offset + 24 + 152 > data.length || data.toString('latin1', 0, 2) !== 'MZ' ||
      data.readUInt32LE(offset) !== 0x4550 || data.readUInt16LE(offset + 4) !== 0x8664 ||
      data.readUInt16LE(offset + 24) !== 0x20b || Boolean(data.readUInt16LE(offset + 22) & 0x2000) !== addon) {
      throw Error('Expected x64 PE at ' + file)
    }
  } else if (data.length < 20 || data.readUInt32BE(0) !== 0x7f454c46 ||
    data[4] !== 2 || data[5] !== 1 || data.readUInt16LE(18) !== 62 ||
    !(data.readUInt16LE(16) === 3 || (!addon && data.readUInt16LE(16) === 2))) {
    throw Error('Expected x64 ELF at ' + file)
  }
  return data
}

// electron-builder signs .exe extraResources during copy. For our PE32+ daemon,
// compare the original bytes except for the checksum and certificate directory.
// This copy check does not establish certificate trust.
function signedDaemonCopy(source, copy) {
  const optional = source.readUInt32LE(60) + 24
  const checksum = optional + 64
  const certificate = optional + 144
  if (copy.length <= source.length) return false
  const start = copy.readUInt32LE(certificate)
  const size = copy.readUInt32LE(certificate + 4)
  return start === Math.ceil(source.length / 8) * 8 && size >= 8 && start + size === copy.length &&
    source.subarray(0, checksum).equals(copy.subarray(0, checksum)) &&
    source.subarray(checksum + 4, certificate).equals(copy.subarray(checksum + 4, certificate)) &&
    source.subarray(certificate + 8).equals(copy.subarray(certificate + 8, source.length))
}

function verify(project, appOutDir, platform) {
  if (!['win32', 'linux'].includes(platform)) throw Error('Unsupported native distribution ' + platform)
  const windows = platform === 'win32'
  const daemon = windows ? 'oxe-pty-daemon.exe' : 'oxe-pty-daemon'
  for (const name of [daemon, 'oxe-chat.node']) {
    const addon = name === 'oxe-chat.node'
    const source = checkBinary(join(project, 'out', 'native', name), windows, addon)
    const path = join(appOutDir, 'resources', 'bin', name)
    const copy = checkBinary(path, windows, addon)
    if (!source.equals(copy) && !(windows && !addon && signedDaemonCopy(source, copy))) {
      throw Error('Unexpected binary content at ' + path)
    }
    if (!windows && name === daemon && !(lstatSync(path).mode & 0o111)) throw Error('Missing executable bit at ' + path)
  }
  console.log('[native] verified Rust distribution in', appOutDir)
}

module.exports = async ({ appOutDir, packager, electronPlatformName, targets }) => {
  const project = packager.projectDir
  // The manual entry-size comparison intentionally builds renderer-only --dir
  // trees. Never exempt an installer or a partially populated native build.
  if (targets.every(target => target.name === 'dir') && !existsSync(join(project, 'out', 'native'))) {
    console.warn('[native] no native build in this directory-only comparison')
    return
  }
  verify(project, appOutDir, electronPlatformName)
}

if (require.main === module) {
  const target = process.argv[2] || (process.platform === 'win32' ? 'dist/win-unpacked' : 'dist/linux-unpacked')
  verify(process.cwd(), resolve(target), process.platform)
}
