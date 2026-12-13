import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { platform, release, arch } from 'node:os'

const label = process.argv[2]
if (!['windows-x64', 'linux-x64'].includes(label)) throw new Error('Invalid build platform')
const hash = name => createHash('sha256').update(readFileSync(name)).digest('hex')
const run = (bin, args) => execFileSync(bin, args, { encoding: 'utf8', shell: process.platform === 'win32' }).trim()
const sha = run('git', ['rev-parse', 'HEAD'])
if (sha !== process.env.GITHUB_SHA) throw new Error('Build SHA mismatch')
const info = JSON.parse(readFileSync('package.json', 'utf8'))
const locks = ['package-lock.json', 'native/Cargo.lock', 'native/oxe-chat-node/Cargo.lock', 'mobile/android/gradle/libs.versions.toml']
writeFileSync('dist/build-' + label + '.json', JSON.stringify({
  schema: 1, sha, tag: process.env.GITHUB_REF_NAME, version: info.version,
  run: process.env.GITHUB_RUN_ID, attempt: process.env.GITHUB_RUN_ATTEMPT,
  os: platform(), kernel: release(), arch: arch(), runner: process.env.ImageVersion,
  node: process.version, npm: run('npm', ['--version']), rust: readFileSync('out/native/rustc-version.txt', 'utf8').trim(),
  electron: info.devDependencies.electron, locks: Object.fromEntries(locks.map(file => [file, hash(file)]))
}, null, 2) + '\n')
