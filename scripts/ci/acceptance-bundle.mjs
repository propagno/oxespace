import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export function artifactName({ run, attempt, sha }) {
  if (![run, attempt].every(v => /^[1-9]\d*$/.test(v)) || !/^[a-f0-9]{40}$/.test(sha)) throw Error('Invalid acceptance identity')
  return `acceptance-build-ubuntu24-linux-x64-native-both-v1-${run}-${attempt}-${sha}`
}

// Bind paths as well as bytes. The expected digest travels via needs, outside the archive.
export async function bundleDigest(root, identity) {
  const hash = createHash('sha256').update(artifactName(identity))
  const files = new Set()
  async function walk(dir) {
    for (const entry of (await readdir(join(root, dir), { withFileTypes: true })).sort((a,b) => a.name < b.name ? -1 : 1)) {
      const path = dir + entry.name
      if (entry.isDirectory()) await walk(path + '/')
      else {
        if (!entry.isFile()) throw Error('Unexpected acceptance entry')
        const data = createHash('sha256')
        for await (const block of createReadStream(join(root, path))) data.update(block)
        files.add(path)
        hash.update(JSON.stringify([path, data.digest('hex')]))
      }
    }
  }
  await walk('')
  for (const prefix of ['main/index.js', 'renderer/index.html', 'preload/index.cjs', 'native/oxe-pty-daemon']) {
    if (!files.has(prefix)) throw Error('Incomplete acceptance build: ' + prefix)
  }
  return hash.digest('hex')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_RUN_ID: run, GITHUB_SHA: sha, PRODUCER_ATTEMPT: attempt, EXPECTED_DIGEST } = process.env
  const digest = await bundleDigest('out', { run, sha, attempt })
  if (process.argv[2] === 'verify' && digest !== EXPECTED_DIGEST) throw Error('Acceptance bundle digest mismatch')
  console.log('digest=' + digest)
}
