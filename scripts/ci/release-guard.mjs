import { createHash, createPrivateKey, sign, verify } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'

const repository = 'propagno/oxespace'
const json = path => JSON.parse(readFileSync(path, 'utf8'))
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

export function versionPlan(tag, previous) {
  const pattern = /^v(0|[1-9]\d*)\.(0|[1-9]\d?)\.(0|[1-9]\d?)(-beta\.(0|[1-9]\d*))?$/
  function parse(value) {
    const parts = pattern.exec(value)
    if (!parts) throw new Error('Expected stable or beta.N tag with Android-safe minor and patch')
    const code = Number(parts[1]) * 10000 + Number(parts[2]) * 100 + Number(parts[3])
    if (!code || code > 2100000000) throw new Error('Invalid Android version code')
    return { version: value.slice(1), channel: parts[4] ? 'beta' : 'stable', code }
  }
  const plan = parse(tag)
  const base = parse(previous)
  if (base.channel !== 'stable' || plan.code <= base.code) throw new Error('Candidate must advance the latest stable')
  return plan
}

export function assertIdentity({ actor, initiator, ownerRepo, sha, tagSha, ancestor, created, published, prior = [] }) {
  if (actor !== 'propagno' || initiator !== 'propagno' || ownerRepo !== repository) throw new Error('Unauthorized release')
  if (!/^[a-f0-9]{40}$/.test(sha) || sha !== tagSha || !ancestor || !created || prior.some(v => v !== sha))
    throw new Error('Untrusted or reassigned tag')
  if (published) throw new Error('Release already published')
}

export function payload(dir, version, channel) {
  const files = readdirSync(dir).sort()
  const deb = files.filter(f => /^OXESpace-[\w.-]+-amd64\.deb$/i.test(f))
  const feed = channel === 'stable' ? 'latest' : 'beta'
  const prefix = 'OXESpace-' + version + '-x64'
  const apk = 'oxespace-android-v' + version + '.apk'
  const expected = [prefix + '.exe', prefix + '.exe.blockmap', prefix + '.AppImage', deb[0],
    feed + '.yml', feed + '-linux.yml', 'sbom-linux-x64.spdx.json', 'sbom-windows-x64.spdx.json',
    'SHA256SUMS.txt', 'build-linux-x64.json', 'build-windows-x64.json']
  if (channel === 'stable') expected.push(apk, apk + '.sha256', 'sbom-android.spdx.json')
  if (deb.length !== 1 || !deb[0].includes('-' + version + '-') ||
      files.length !== expected.length || !expected.every(name => files.includes(name))) {
    throw new Error('Unexpected or missing release asset: ' + JSON.stringify({ files, expected }))
  }
  const assets = files.map(name => {
    const bytes = readFileSync(join(dir, name))
    if (!bytes.length) throw new Error('Empty asset ' + name)
    return { name, size: bytes.length, sha256: digest(bytes) }
  })
  if (channel === 'stable' && readFileSync(join(dir, apk + '.sha256'), 'utf8').trim() !== assets.find(a => a.name === apk).sha256 + '  ' + apk)
    throw new Error('Invalid APK checksum')
  return assets
}

export function signedIndex(plan, assets, sha, privatePem, publicKeys, time) {
  const key = createPrivateKey(privatePem)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected Ed25519 signing key')
  const bytes = Buffer.from(JSON.stringify({
    schema: 1, repository, version: plan.version, channel: plan.channel, sha,
    issuedAt: new Date(time).toISOString(), expiresAt: new Date(time + 60 * 86400000).toISOString(), assets
  }) + '\n')
  const signature = sign(null, bytes, key)
  if (!publicKeys.some(k => verify(null, bytes, k, signature))) throw new Error('Untrusted signing key')
  return { bytes, signature: signature.toString('base64') }
}

export function reconcile(local, remote) {
  if (new Set(remote.map(a => a.name)).size !== remote.length) throw new Error('Duplicate asset')
  for (const asset of remote) {
    const item = local.find(a => a.name === asset.name)
    if (!item || asset.state !== 'uploaded' || asset.size !== item.size || asset.digest !== 'sha256:' + item.sha256)
      throw new Error('Unexpected or conflicting remote asset ' + asset.name)
  }
  return local.filter(item => !remote.some(a => a.name === item.name))
}

const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim()
const api = path => JSON.parse(gh('api', 'repos/' + repository + '/' + path))
const indexNames = ['update-index.json', 'update-index.json.sig']
function setup() {
  const { GITHUB_REF_NAME: tag, GITHUB_SHA: sha, GITHUB_EVENT_PATH: eventPath } = process.env
  const event = json(eventPath)
  const previous = api('releases/latest').tag_name
  const plan = versionPlan(tag, previous)
  const versions = json('package-lock.json')
  for (const pkg of [json('package.json'), versions, versions.packages['']])
    if (pkg.version !== plan.version) throw new Error('Version drift in source or lock')
  for (const suffix of ['.md', '.pt-BR.md']) {
    const notes = readFileSync('docs/releases/' + plan.version + suffix, 'utf8')
    if (!notes.trim() || notes.includes('TODO')) throw new Error('Incomplete release notes')
  }
  const ref = api('git/ref/tags/' + tag).object
  const tagSha = ref.type === 'tag' ? api('git/tags/' + ref.sha).object.sha : ref.sha
  const relation = api('compare/' + sha + '...main')
  const prior = JSON.parse(gh('api', '--paginate', '--slurp', 'repos/' + repository +
    '/actions/workflows/release.yml/runs?branch=' + encodeURIComponent(tag) + '&per_page=100')).flatMap(page => page.workflow_runs.map(run => run.head_sha))
  const releases = JSON.parse(gh('api', '--paginate', '--slurp', 'repos/' + repository + '/releases?per_page=100')).flat()
  const same = releases.filter(r => r.tag_name === tag)
  if (same.length > 1) throw new Error('Duplicate version')
  assertIdentity({
    actor: process.env.GITHUB_ACTOR, initiator: process.env.GITHUB_TRIGGERING_ACTOR,
    ownerRepo: process.env.GITHUB_REPOSITORY, sha, tagSha, prior,
    ancestor: ['ahead', 'identical'].includes(relation.status) && relation.merge_base_commit.sha === sha,
    created: process.env.GITHUB_EVENT_NAME === 'workflow_dispatch' ||
      (event.created === true && !event.forced && !event.deleted),
    published: same.some(r => !r.draft)
  })
  if (same.length && (same[0].target_commitish !== sha || same[0].prerelease !== (plan.channel === 'beta')))
    throw new Error('Draft identity mismatch')
  return { plan, previous, sha, tag, draft: same[0] }
}

export function completeDraft(local, remote) {
  const missing = reconcile(local, remote.inspect())
  for (const { name } of missing) remote.upload(name)
  if (reconcile(local, remote.inspect()).length) throw new Error('Incomplete draft')
  remote.download()
  for (const asset of local) {
    if (remote.downloadedHash(asset.name) !== asset.sha256) throw new Error('Download mismatch: ' + asset.name)
  }
  if (reconcile(local, remote.inspect()).length) throw new Error('Draft changed during verification')
  remote.publish()
  if (reconcile(local, remote.inspect(true)).length) throw new Error('Live release verification failed')
}

function promote() {
  const { plan, tag, sha, draft } = setup()
  const beta = plan.channel === 'beta'
  const local = payload('dist', plan.version, plan.channel)
  const index = readFileSync('index/update-index.json')
  const signature = readFileSync('index/update-index.json.sig', 'utf8')
  const decoded = JSON.parse(index)
  const trusted = json('electron/main/update-trust.json').publicKeys
  if (!trusted.some(key => verify(null, index, key, Buffer.from(signature, 'base64'))) ||
      decoded.version !== plan.version || decoded.channel !== plan.channel || decoded.sha !== sha ||
      decoded.repository !== repository || decoded.schema !== 1 || !(Date.parse(decoded.expiresAt) > Date.now()) ||
      JSON.stringify(decoded.assets) !== JSON.stringify(local)) throw new Error('Signed index no longer matches the payload')
  for (const name of indexNames) {
    const bytes = readFileSync(join('index', name))
    local.push({ name, sha256: digest(bytes), size: bytes.length })
  }
  const args = ['release', 'create', tag, '--verify-tag', '--draft', '--target', sha, '--title', 'OXESpace ' + tag,
    '--notes-file', 'docs/releases/' + plan.version + '.md']
  if (beta) args.push('--prerelease')
  if (!draft) gh(...args)
  const current = setup().draft
  if (!current || (draft && draft.id !== current.id)) throw new Error('Draft changed')
  const path = 'releases/' + current.id
  completeDraft(local, {
    inspect(live = false) {
      const snapshot = api(path)
      if (snapshot.draft !== !live || snapshot.tag_name !== tag || snapshot.target_commitish !== sha || snapshot.prerelease !== beta)
        throw new Error('Unexpected release identity or visibility')
      return snapshot.assets
    },
    upload(name) {
      this.inspect()
      gh('release', 'upload', tag, join(indexNames.includes(name) ? 'index' : 'dist', name))
    },
    download: () => gh('release', 'download', tag, '--dir', 'verified'),
    downloadedHash: name => digest(readFileSync(join('verified', name))),
    publish() {
      if (setup().draft?.id !== current.id || reconcile(local, this.inspect()).length) throw new Error('Draft changed')
      gh('api', '--method', 'PATCH', 'repos/' + repository + '/' + path, '-F', 'draft=false')
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const mode = process.argv[2]
  if (mode === 'plan') {
    const { plan, previous, sha, tag } = setup()
    const stable = plan.channel === 'stable'
    const channel = stable ? 'latest' : 'beta'
    const outputs = { sha, tag, previous, version: plan.version, channel, prerelease: !stable, is_stable: stable,
      manifest: channel + '.yml', manifest_linux: channel + '-linux.yml', run_desktop: true, run_android: stable }
    writeFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([k,v]) => k + '=' + v).join('\n') + '\n', { flag: 'a' })
  } else if (mode === 'sign') {
    const plan = versionPlan(process.env.GITHUB_REF_NAME, process.env.PREVIOUS_STABLE)
    const issued = Date.parse(process.env.ISSUED_AT)
    if (!Number.isFinite(issued) || issued > Date.now() || Date.now() - issued > 86400000) throw new Error('Stale release run')
    const { bytes, signature } = signedIndex(plan, payload('dist', plan.version, plan.channel),
      process.env.GITHUB_SHA, process.env.UPDATE_SIGNING_KEY, json('electron/main/update-trust.json').publicKeys, issued)
    writeFileSync('index/update-index.json', bytes)
    writeFileSync('index/update-index.json.sig', signature)
  } else if (mode === 'publish') promote()
  else throw new Error('Expected plan, sign or publish')
}
