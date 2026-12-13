import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { auditFindings, TAR_REVIEW_DEADLINE } from './tool-advisories.mjs'
import { androidSbom, normalizeGraph, validatePayload } from '../reconcile-sbom.mjs'
import { allowed } from '../bundled-dependencies.mjs'

test('keeps the SQLite 13 prebuild install contract in the lockfile', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8')).packages['node_modules/better-sqlite3']
  assert.equal(pkg.gypfile, false, 'npm ci must respect the packaged SQLite Node-API binaries')
  assert.ok(!pkg.hasInstallScript, 'review native installation when upgrading SQLite')
})

const path = 'node_modules/app-builder-lib/node_modules/tar'
const lock = { [path]: { dev: true, version: '7.5.24' } }
const advisory = { url: 'https://github.com/advisories/GHSA-5qxq-cgm8-6j7r', severity: 'high', dependency: 'tar' }
const now = Date.parse(TAR_REVIEW_DEADLINE) - 1
const finding = (item = advisory, props = {}) => ({
  vulnerabilities: { tar: { severity: 'high', nodes: [path], via: [item], ...props } }
})

test('only the reviewed development path, version, advisory and time window qualify', () => {
  const check = (input, packages = lock, shipped = [], date = now) => auditFindings(input, packages, new Set(shipped), date)
  assert.equal(check(finding()).waived.size, 1)
  assert.equal(check(finding()).failures.length, 0)
  assert.equal(check(finding(), lock, [], now + 1).failures.length, 1)
  assert.equal(check(finding(), lock, ['tar']).failures.length, 1)
  for (const change of [{ dev: false }, { version: '7.5.25' }]) {
    assert.equal(check(finding(), { [path]: { ...lock[path], ...change } }).failures.length, 1)
  }
  for (const change of [{ url: advisory.url + '-new' }, { dependency: 'other' }, { severity: 'critical' }]) {
    assert.equal(check(finding({ ...advisory, ...change })).failures.length, 1)
  }
  for (const props of [{ severity: 'critical' }, { nodes: [path, 'node_modules/tar'] }, { via: [] }, { via: ['unresolved'] }]) {
    assert.equal(check(finding(advisory, props)).failures.length, 1)
  }
  assert.throws(() => check({ error: 'offline' }))
})

test('unknown terms in a license cannot be hidden by a permissive term', () => {
  assert.equal(allowed('MIT AND Proprietary'), false)
  assert.equal(allowed('MIT OR Apache-2.0'), true)
  assert.equal(allowed('OFL-1.1'), true)
})

test('SPDX identities coalesce equal npm installs and reject ambiguous or dangling references', () => {
  const pkg = { name: 'example', versionInfo: '1.0.0', SPDXID: 'SPDXRef-example' }
  const edge = { spdxElementId: 'SPDXRef-DOCUMENT', relatedSpdxElement: pkg.SPDXID, relationshipType: 'DESCRIBES' }
  const report = normalizeGraph({ files: [], packages: [pkg, { ...pkg, packageFileName: 'another/path' }], relationships: [edge, edge] })
  assert.equal(report.packages.length, 1)
  assert.equal(report.relationships.length, 1)
  assert.throws(() => normalizeGraph({ ...report, packages: [pkg, { ...pkg, versionInfo: '2.0.0' }] }), /Conflicting/)
  assert.throws(() => normalizeGraph({ ...report, packages: [] }), /Dangling/)
})

test('the desktop payload needs the ASAR, attribution, target daemon and both native addons', () => {
  const entries = ['app.asar', 'THIRD_PARTY_NOTICES.md', 'bin/oxe-pty-daemon', 'app.asar.unpacked/node_modules/node-pty/a.node',
    'app.asar.unpacked/node_modules/better-sqlite3/b.node'].map(name => ({ fileName: './resources/' + name }))
  validatePayload(entries, 'linux')
  assert.throws(() => validatePayload(entries, 'win'))
  for (const file of entries) assert.throws(() => validatePayload(entries.filter(entry => entry !== file), 'linux'))
})

test('APK inventory binds the release name and requires unmodified font licenses', () => {
  const files = ['AndroidManifest.xml', 'classes.dex', 'assets/licenses/inter-OFL.txt', 'assets/licenses/ibm-plex-OFL.txt']
  const filename = 'oxespace-android-v1.0.0.apk'
  assert.throws(() => androidSbom(filename, '2.0.0'), /version mismatch/)
  assert.throws(() => androidSbom(filename, '1.0.0', () => Buffer.from(files.slice(0, 3).join('\n'))), /ibm-plex/)
  for (const file of files.slice(2)) {
    assert.match(readFileSync('mobile/android/app/src/main/' + file, 'utf8'), /OPEN FONT LICENSE/i)
  }
})
