import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, verify, createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { completeDraft, versionPlan, assertIdentity, signedIndex, payload, reconcile } from './release-guard.mjs'
import { health } from './health.mjs'

const sha = 'a'.repeat(40)
const origin = { actor: 'propagno', initiator: 'propagno', ownerRepo: 'propagno/oxespace', sha, tagSha: sha, ancestor: true, created: true }
test('owner, ancestry, immutability and protected release identity apply to every channel', () => {
  assertIdentity(origin)
  assertIdentity({ ...origin, prior: [sha] })
  for (const invalid of [{ actor: 'other' }, { initiator: 'other' }, { ownerRepo: 'fork/oxespace' },
    { ancestor: false }, { tagSha: 'b'.repeat(40) }, { prior: ['b'.repeat(40)] }, { created: false }, { published: true }])
    assert.throws(() => assertIdentity({ ...origin, ...invalid }))
})

test('monotonic Android-safe versions and explicit channels', () => {
  const plan = tag => versionPlan(tag, 'v1.6.18')
  assert.deepEqual(plan('v1.6.19'), { version: '1.6.19', code: 10619, channel: 'stable' })
  assert.equal(plan('v1.7.0-beta.1').channel, 'beta')
  for (const tag of ['v1.6.18', 'v1.6.17', 'v1.6.100', 'v1.100.0', 'v1.7.0-1', 'v1.7.0-rc.1', 'v01.7.0', 'v1.7.0-beta.01'])
    assert.throws(() => plan(tag))
})

test('retries upload missing files only and reject overwritten, incomplete or unknown objects', () => {
  const local = [{ name:'one', size:1, sha256:sha }, { name:'two', size:5, sha256:sha }]
  const remote = local.map(a => ({ ...a, digest:'sha256:' + sha, state:'uploaded' }))
  assert.deepEqual(reconcile(local, remote.slice(0,1)), [local[1]])
  assert.deepEqual(reconcile(local, remote), [])
  for (const bad of [{digest:'wrong'}, {size:4}, {name:'extra'}, {state:'starter'}])
    assert.throws(() => reconcile(local, [{ ...remote[0], ...bad }]))
  assert.throws(() => reconcile(local, [remote[0], remote[0]]))
})

test('release index is deterministic for one run, authenticates all payloads and rotates trust', () => {
  const pair = generateKeyPairSync('ed25519')
  const old = generateKeyPairSync('ed25519').publicKey
  const sign = keys => signedIndex(versionPlan('v1.6.19','v1.6.18'), [{ name:'test' }], sha,
    pair.privateKey.export({ format:'pem', type:'pkcs8' }), keys, 1700000000000)
  const index = sign([old, pair.publicKey])
  assert.deepEqual(index, sign([pair.publicKey]))
  const signature = Buffer.from(index.signature,'base64')
  assert.ok(verify(null,index.bytes,pair.publicKey,signature))
  assert.ok(!verify(null,Buffer.concat([index.bytes,Buffer.from('x')]),pair.publicKey,signature))
  assert.throws(() => sign([old]))
  assert.throws(() => sign([]))
})

test('one stable release requires every desktop and Android file and exact APK hash', t => {
  const dir = mkdtempSync(join(tmpdir(),'oxe-guard-'))
  t.after(() => rmSync(dir, {recursive:true,force:true}))
  const apk = 'oxespace-android-v1.6.19.apk'
  const run = () => payload(dir,'1.6.19','stable')
  for (const file of ['OXESpace-1.6.19-x64.exe','OXESpace-1.6.19-x64.exe.blockmap','OXESpace-1.6.19-x64.AppImage',
    'OXESpace-1.6.19-amd64.deb','latest.yml','latest-linux.yml','SHA256SUMS.txt','sbom-android.spdx.json',
    'sbom-windows-x64.spdx.json','sbom-linux-x64.spdx.json','build-linux-x64.json','build-windows-x64.json',apk])
    writeFileSync(join(dir,file),'data')
  assert.throws(run)
  writeFileSync(join(dir,apk+'.sha256'), createHash('sha256').update('data').digest('hex')+'  '+apk)
  assert.equal(run().length,14)
  writeFileSync(join(dir,apk),'changed')
  assert.throws(run)
})

test('health reports count cancellations and retries separately, including green p95', () => {
  const run = { status:'completed', path:'.github/workflows/ci.yml', event:'pull_request', created_at:'2026-01-01T01:00:00Z',
    updated_at:'2026-01-01T01:26:00Z', conclusion:'success' }
  const [row] = health([...Array(5).fill(run), {...run, conclusion:'cancelled'}, {...run, conclusion:'failure',run_attempt:2}])
  assert.deepEqual([row.total,row.failed,row.cancelled,row.repeated,row.over],[7,1,1,1,true])
})

test('upload timeout resumes by digest and a corrupt download never reaches promotion', () => {
  const local = ['app','apk'].map(name => ({name, size:4, sha256:'abcd'}))
  const stored = []
  let promotions = 0
  const operations = {
    inspect: () => stored,
    upload(name) {
      stored.push({name, size:4, state:'uploaded', digest:'sha256:abcd'})
      if (stored.length === 1) throw new Error('timeout after upload')
    },
    download: () => {},
    downloadedHash: () => 'bad',
    publish: () => { promotions++ }
  }
  assert.throws(() => completeDraft(local, operations), /timeout/)
  assert.equal(stored.length, 1)
  assert.throws(() => completeDraft(local, operations), /Download mismatch/)
  assert.equal(promotions, 0)
  assert.equal(stored.length, 2)
  operations.downloadedHash = () => 'abcd'
  completeDraft(local, operations)
  assert.equal(promotions, 1)
  assert.equal(stored.length, 2)
})
