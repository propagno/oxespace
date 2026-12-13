// Local preparation only. Never creates tags, makes commits or publishes.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { versionPlan } from './release-guard.mjs'

const [tag, previous, option] = process.argv.slice(2)
if (!tag || !previous || (option && option !== '--write')) throw new Error('Usage: node scripts/ci/prepare-release.mjs vX.Y.Z vPREVIOUS [--write]')
const plan = versionPlan(tag, previous)
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
if (git('tag', '--list', tag)) throw new Error('Tag exists locally')
if (git('status', '--porcelain', '--', 'package.json','package-lock.json','docs/releases')) throw new Error('Commit or isolate existing release edits first')
const changes = git('log', '--first-parent', '--format=- %s (%h)', previous + '..HEAD')
if (!changes) throw new Error('No changes since previous release')
const files = new Map()
for (const file of ['package.json','package-lock.json']) {
  const src = readFileSync(file,'utf8')
  const doc = JSON.parse(src)
  doc.version = plan.version
  if (file === 'package-lock.json') doc.packages[''].version = plan.version
  files.set(file,(JSON.stringify(doc,null,2)+'\n').replaceAll('\n',src.includes('\r\n')?'\r\n':'\n'))
}
for (const [suffix,prompt] of [['','Changes, compatibility and recovery'],['.pt-BR','Mudanças, compatibilidade e recuperação']]) {
  const file = 'docs/releases/' + plan.version + suffix + '.md'
  if (existsSync(file)) throw new Error('Preserve existing notes: ' + file)
  files.set(file,'# OXESpace ' + plan.version + '\n\nTODO — ' + prompt + '\n\n' + changes + '\n')
}
console.log(JSON.stringify({ ...plan, previous, files:[...files.keys()], write:option === '--write' }))
if (option === '--write') for (const [path,content] of files) writeFileSync(path,content)
