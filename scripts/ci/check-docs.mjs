import { existsSync, readFileSync } from 'node:fs'
import { resolve, dirname, relative } from 'node:path'

const text = p => readFileSync(p, 'utf8')
const scripts = JSON.parse(text('package.json')).scripts
const pages = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'AGENTS.md', 'docs/ci-cd.md',
  'docs/RELEASE_PIPELINE.md', 'docs/DEVELOPMENT_GUIDE.md', 'docs/GOVERNANCE.md', 'mobile/android/RELEASING.md']
for (const page of pages) {
  const md = text(page)
  for (const [, link] of md.matchAll(/(?:\]\(|(?:src|srcset|href)=")([^\s)"]+)/g)) {
    if (/^(?:https?:|mailto:|#)/.test(link)) continue
    const target = resolve(dirname(page), decodeURIComponent(link.split('#')[0]))
    if (relative('.', target).startsWith('..') || !existsSync(target)) throw new Error(page + ': broken link ' + link)
  }
  for (const [, cmd] of md.matchAll(/npm run ([\w:-]+)/g)) {
    if (!Object.hasOwn(scripts, cmd)) throw new Error(page + ': unknown script ' + cmd)
  }
}
console.log('Checked links and npm commands in ' + pages.length + ' contributor and release guides')
