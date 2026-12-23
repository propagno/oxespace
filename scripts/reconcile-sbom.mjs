#!/usr/bin/env node
// Extend npm's SPDX output with the compiled worker, Rust workspace and packaged files.
// The Android publication runner only needs Node and unzip, never npm install.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closure } from './bundled-dependencies.mjs'

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const hash = (algorithm, data) => createHash(algorithm).update(data).digest('hex')
const root = 'SPDXRef-DOCUMENT'

function describe(sbom, owner, id, relationshipType = 'CONTAINS') {
  sbom.relationships.push({ spdxElementId: owner, relationshipType, relatedSpdxElement: id })
}

function fileRecord(name, bytes) {
  if (!bytes.length) throw new Error('Empty payload: ' + name)
  return {
    SPDXID: 'SPDXRef-File-' + hash('sha256', name),
    fileName: './' + name,
    checksums: ['SHA1', 'SHA256'].map(algorithm => ({ algorithm, checksumValue: hash(algorithm, bytes) })),
    licenseConcluded: 'NOASSERTION',
    copyrightText: 'NOASSERTION'
  }
}

function component(name, versionInfo, licenseDeclared, purl, comment) {
  return {
    name, versionInfo, licenseDeclared, comment,
    SPDXID: 'SPDXRef-Supply-' + hash('sha256', purl),
    filesAnalyzed: false, downloadLocation: 'NOASSERTION',
    externalRefs: [{ referenceCategory: 'PACKAGE-MANAGER', referenceType: 'purl', referenceLocator: purl }]
  }
}

export function androidSbom(apk, version, unzip = args => execFileSync('unzip', args, { maxBuffer: 128 * 1024 * 1024 })) {
  const name = basename(apk)
  if (name !== 'oxespace-android-v' + version + '.apk') throw new Error('APK filename/version mismatch')
  const archive = resolve(apk)
  const files = unzip(['-Z1', archive]).toString().trim().split(/\r?\n/)
  const required = [
    'AndroidManifest.xml', 'classes.dex', 'assets/licenses/inter-OFL.txt', 'assets/licenses/ibm-plex-OFL.txt'
  ]
  for (const file of required) {
    if (files.filter(item => item === file).length !== 1) throw new Error('APK requires exactly one ' + file)
  }
  const pkg = component('oxespace-android', version, 'MIT', 'pkg:generic/oxespace-android@' + version,
    'APK and selected shipped files only. DEX bytecode is not a resolved Maven dependency graph.')
  const sbom = {
    spdxVersion: 'SPDX-2.3', dataLicense: 'CC0-1.0', SPDXID: root, name,
    documentNamespace: 'https://github.com/propagno/oxespace/releases/download/v' + version + '/' + name + '-' + hash('sha256', readFileSync(archive)),
    creationInfo: { created: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), creators: ['Tool: OXESpace-reconcile-sbom'] },
    packages: [pkg], files: [fileRecord(name, readFileSync(archive))], relationships: []
  }
  describe(sbom, root, pkg.SPDXID, 'DESCRIBES')
  for (const entry of files) {
    if (!required.includes(entry) && !/^(classes\d+\.dex|lib\/[\w-]+\/[\w.-]+\.so|res\/font\/[\w.-]+\.ttf)$/.test(entry)) continue
    const bytes = unzip(['-p', archive, entry])
    if (entry.startsWith('assets/licenses/')) {
      const source = readFileSync(join('mobile/android/app/src/main', entry), 'utf8')
      if (bytes.toString() !== source) throw new Error('APK font license differs: ' + entry)
    }
    sbom.files.push(fileRecord(entry, bytes))
  }
  linkFiles(sbom, pkg)
  return sbom
}

function linkFiles(sbom, pkg) {
  for (const file of sbom.files) describe(sbom, pkg.SPDXID, file.SPDXID)
  pkg.filesAnalyzed = true
  const hashes = sbom.files.map(file => file.checksums.find(sum => sum.algorithm === 'SHA1').checksumValue)
  pkg.packageVerificationCode = { packageVerificationCodeValue: hash('sha1', hashes.sort().join('')) }
}

function packagedFiles(dir, base = dir) {
  const result = []
  for (const child of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, child.name)
    if (child.isDirectory()) result.push(...packagedFiles(file, base))
    else if (child.isFile()) {
      const name = relative(base, file).replaceAll('\\', '/')
      if (/\.(exe|dll|node|asar|wasm|so(?:\.\d+)*)$|^(oxespace|OXESpace|resources\/(THIRD_PARTY_NOTICES\.md|bin\/oxe-pty-daemon))$/.test(name)) {
        result.push(fileRecord(name, readFileSync(file)))
      }
    }
  }
  return result
}

export function validatePayload(files, platform) {
  const names = new Set(files.map(file => file.fileName))
  for (const name of ['resources/app.asar', 'resources/THIRD_PARTY_NOTICES.md',
    'resources/bin/oxe-pty-daemon' + (platform === 'win' ? '.exe' : '')]) {
    if (!names.has('./' + name)) throw new Error('Missing packaged file: ' + name)
  }
  for (const pkg of ['better-sqlite3', 'node-pty']) {
    if (![...names].some(name => name.includes('/node_modules/' + pkg + '/') && name.endsWith('.node'))) {
      throw new Error('Missing native addon: ' + pkg)
    }
  }
}

function rustComponents(platform, manifest, crate) {
  const target = platform === 'win' ? 'x86_64-pc-windows-msvc' : 'x86_64-unknown-linux-gnu'
  const cargo = JSON.parse(execFileSync('cargo', ['metadata', '--locked', '--format-version', '1',
    '--manifest-path', manifest, '--filter-platform', target], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }))
  const pkgById = new Map(cargo.packages.map(pkg => [pkg.id, pkg]))
  const deps = new Map(cargo.resolve.nodes.map(node => [node.id, node.deps]))
  const entry = cargo.packages.find(pkg => pkg.name === crate && !pkg.source)
  if (!entry) throw new Error('Missing Rust metadata: ' + crate)
  const reachable = new Set([entry.id])
  for (const id of reachable) {
    for (const dep of deps.get(id)) {
      if (dep.dep_kinds.some(kind => kind.kind === null)) reachable.add(dep.pkg)
    }
  }
  return [...reachable].map(id => {
    const pkg = pkgById.get(id)
    if (!pkg.license) throw new Error('Missing Cargo license: ' + pkg.name)
    const license = pkg.license.replace(/\s*\/\s*/g, ' OR ')
    const purl = (pkg.source ? 'pkg:cargo/' : 'pkg:generic/propagno/') + pkg.name + '@' + pkg.version
    return component(pkg.name, pkg.version, license, purl, 'Cargo normal dependency graph: ' + target)
  })
}

// npm can emit a separate entry for each installation path with the same SPDXID.
// Existing edges address the shared identity, so only identical packages can merge.
export function normalizeGraph(sbom) {
  const packages = new Map()
  for (const pkg of sbom.packages) {
    const existing = packages.get(pkg.SPDXID)
    if (!existing) {
      packages.set(pkg.SPDXID, pkg)
      continue
    }
    for (const key of ['name', 'versionInfo', 'downloadLocation', 'checksums', 'licenseDeclared']) {
      if (JSON.stringify(existing[key]) !== JSON.stringify(pkg[key])) throw new Error('Conflicting SPDX identity: ' + pkg.SPDXID)
    }
  }
  sbom.packages = [...packages.values()]
  sbom.relationships = [...new Map(sbom.relationships.map(edge => [JSON.stringify(edge), edge])).values()]
  const ids = new Set([root, ...packages.keys()])
  for (const file of sbom.files) {
    if (ids.has(file.SPDXID)) throw new Error('Duplicate file: ' + file.fileName)
    ids.add(file.SPDXID)
  }
  for (const edge of sbom.relationships) {
    if (!ids.has(edge.spdxElementId) || !ids.has(edge.relatedSpdxElement)) throw new Error('Dangling SPDX relationship')
  }
  return sbom
}

export function reconcileDesktop(sbom, platform, dir = join('dist', platform + '-unpacked')) {
  if (!['win', 'linux'].includes(platform)) throw new Error('Expected win or linux')
  const manifest = readJson('package.json')
  const main = sbom.packages.find(pkg => pkg.name === manifest.name && pkg.versionInfo === manifest.version)
  if (!main || sbom.spdxVersion !== 'SPDX-2.3') throw new Error('Invalid npm SPDX root')
  const lock = readJson('package-lock.json').packages
  const bundled = closure()
  if (bundled.missing.length || !bundled.roots.length) throw new Error('Incomplete bundled dependency closure')
  const packages = [...bundled.packages]
  for (const name of ['electron', 'better-sqlite3', 'node-pty']) {
    const directory = join('node_modules', name)
    const { version, license } = readJson(join(directory, 'package.json'))
    packages.push({ name, version, license, directory })
  }
  for (const { name, version, license, directory } of packages) {
    const item = lock[relative(process.cwd(), directory).replaceAll('\\', '/')]
    if (!item?.integrity || item.version !== version || !license || license === 'UNKNOWN') {
      throw new Error('Missing license or lock identity: ' + name + '@' + version)
    }
    if (sbom.packages.some(pkg => pkg.name === name && pkg.versionInfo === version)) continue
    const pkg = component(name, version, license, 'pkg:npm/' + name.replace('@', '%40') + '@' + version,
      'Electron runtime or OxeQuery compiled dependency')
    pkg.downloadLocation = item.resolved
    sbom.packages.push(pkg)
    describe(sbom, main.SPDXID, pkg.SPDXID, 'DEPENDS_ON')
  }
  // The Node-API addon has its own workspace and lockfile. normalizeGraph merges shared crates.
  for (const pkg of [
    ...rustComponents(platform, 'native/Cargo.toml', 'oxe-pty-daemon'),
    ...rustComponents(platform, 'native/oxe-chat-node/Cargo.toml', 'oxe-chat-node')
  ]) {
    sbom.packages.push(pkg)
    describe(sbom, main.SPDXID, pkg.SPDXID, 'DEPENDS_ON')
  }
  if (!readFileSync(join(dir, 'resources', 'THIRD_PARTY_NOTICES.md')).equals(readFileSync('THIRD_PARTY_NOTICES.md'))) {
    throw new Error('Packaged notices differ from the checked source')
  }
  sbom.files = packagedFiles(dir).sort((a, b) => a.fileName.localeCompare(b.fileName))
  validatePayload(sbom.files, platform)
  if (!sbom.files.some(file => file.fileName === './resources/bin/oxe-chat.node')) {
    throw new Error('Missing packaged file: resources/bin/oxe-chat.node')
  }
  linkFiles(sbom, main)
  main.comment = 'npm declared runtime plus worker closure and target-specific Rust dependencies. File hashes cover ASAR, notices and unpacked native components.'
  return normalizeGraph(sbom)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [platform, input, output] = process.argv.slice(2)
  const android = platform === 'android'
  const result = android ? androidSbom(input, readJson('package.json').version) : reconcileDesktop(readJson(input), platform)
  writeFileSync(android ? output : input, JSON.stringify(result, null, 2) + '\n')
  console.log('[sbom]', platform, result.packages.length, 'packages,', result.files.length, 'payload hashes')
}
