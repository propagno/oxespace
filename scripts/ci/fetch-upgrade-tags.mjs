import { execFileSync } from 'node:child_process'

// Both the Node and Electron rehearsals read the two database snapshots by tag.
// A shallow checkout does not need any parent commits or unrelated release tags.
const stable = process.env.STABLE
if (!/^v\d+\.\d+\.\d+$/.test(stable ?? '')) throw Error('Expected a stable release tag')
const refs = [...new Set([stable, 'v1.3.3'])].map(tag => 'refs/tags/' + tag)
execFileSync('git', ['fetch', '--no-tags', '--depth=1', 'origin', ...refs.map(ref => ref + ':' + ref)], { stdio: 'inherit' })
for (const ref of refs) execFileSync('git', ['rev-parse', '--verify', ref + '^{commit}'])
