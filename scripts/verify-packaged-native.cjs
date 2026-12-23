// electron-builder afterPack hook. Also runnable against an unpacked build:
// npm run verify:packaged-native -- dist/win-unpacked
const { existsSync, lstatSync, readFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

function checkBinary(file, platform, arch, addon) {
  const info = lstatSync(file)
  if (!info.isFile()) throw Error('Expected a regular file at ' + file)
  const data = readFileSync(file)
  if (platform === 'darwin') {
    // Native thin Mach-O only. Rust cdylibs are MH_DYLIB, not MH_BUNDLE.
    const cpu = arch === 'arm64' ? 0x0100000c : 0x01000007
    if (data.length < 32 || data.readUInt32LE(0) !== 0xfeedfacf ||
      data.readUInt32LE(4) !== cpu || data.readUInt32LE(12) !== (addon ? 6 : 2) ||
      !data.readUInt32LE(16) || data.readUInt32LE(20) < 8 || data.readUInt32LE(20) > data.length - 32) {
      throw Error('Expected ' + arch + ' Mach-O at ' + file)
    }
  } else if (platform === 'win32') {
    const offset = data.length >= 64 ? data.readUInt32LE(60) : 0
    if (offset < 64 || offset + 24 + 152 > data.length || data.toString('latin1', 0, 2) !== 'MZ' ||
      data.readUInt32LE(offset) !== 0x4550 || data.readUInt16LE(offset + 4) !== 0x8664 ||
      data.readUInt16LE(offset + 24) !== 0x20b || Boolean(data.readUInt16LE(offset + 22) & 0x2000) !== addon) {
      throw Error('Expected x64 PE at ' + file)
    }
  } else if (data.length < 20 || data.readUInt32BE(0) !== 0x7f454c46 ||
    data[4] !== 2 || data[5] !== 1 || data.readUInt16LE(18) !== (arch === 'arm64' ? 183 : 62) ||
    !(data.readUInt16LE(16) === 3 || (!addon && data.readUInt16LE(16) === 2))) {
    throw Error('Expected ' + arch + ' ELF at ' + file)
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

function verify(project, appOutDir, platform, arch, product = 'OXESpace') {
  if (!['win32', 'linux', 'darwin'].includes(platform) || !['x64', 'arm64'].includes(arch) ||
      (platform === 'win32' && arch !== 'x64')) throw Error('Unsupported native distribution ' + platform + '/' + arch)
  const resources = platform === 'darwin'
    ? join(appOutDir, product + '.app', 'Contents', 'Resources')
    : join(appOutDir, 'resources')
  const windows = platform === 'win32'
  const daemon = windows ? 'oxe-pty-daemon.exe' : 'oxe-pty-daemon'
  const files = [daemon, 'oxe-chat.node']
  if (windows) files.push('conpty/conpty.dll', 'conpty/OpenConsole.exe')
  for (const name of files) {
    const addon = name === 'oxe-chat.node' || name === 'conpty/conpty.dll'
    const source = checkBinary(join(project, 'out', 'native', name), platform, arch, addon)
    const path = join(resources, 'bin', name)
    const copy = checkBinary(path, platform, arch, addon)
    if (!source.equals(copy) && !(windows && name === daemon && signedDaemonCopy(source, copy))) {
      throw Error('Unexpected binary content at ' + path)
    }
    if (!windows && name === daemon && !(lstatSync(path).mode & 0o111)) throw Error('Missing executable bit at ' + path)
  }
  console.log('[native] verified Rust distribution in', appOutDir)
}

module.exports = async ({ appOutDir, packager, electronPlatformName, targets, arch }) => {
  const project = packager.projectDir
  // The manual entry-size comparison intentionally builds renderer-only --dir
  // trees. Never exempt an installer or a partially populated native build.
  if (targets.every(target => target.name === 'dir') && !existsSync(join(project, 'out', 'native'))) {
    console.warn('[native] no native build in this directory-only comparison')
    return
  }
  const targetArch = typeof arch === 'number' ? require('builder-util').Arch[arch] : arch
  verify(project, appOutDir, electronPlatformName, targetArch, packager.appInfo?.productFilename)
}

if (require.main === module) {
  const suffix = process.arch === 'arm64' ? '-arm64' : ''
  const target = process.argv[2] || (process.platform === 'win32' ? 'dist/win-unpacked'
    : process.platform === 'darwin' ? 'dist/mac' + suffix : 'dist/linux' + suffix + '-unpacked')
  verify(process.cwd(), resolve(target), process.platform, process.arch)
}
