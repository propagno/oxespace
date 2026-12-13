// Reviewed build-time findings only. The lock paths, version, severity, IDs and
// deadline are all intentional. A new finding requires another review by @propagno.
const TAR_PATHS = new Set([
  'node_modules/@electron/rebuild/node_modules/tar',
  'node_modules/app-builder-lib/node_modules/tar'
])

export const TAR_REVIEW_DEADLINE = '2027-01-11T00:00:00.000Z'
const TAR_ADVISORIES = new Set([
  'GHSA-25mm-r35j-6hgm', 'GHSA-mhqm-9wj8-w7r4', 'GHSA-jmj2-9c5q-vw73',
  'GHSA-hqgx-p3r3-2cfg', 'GHSA-gvrf-jx37-rjv5', 'GHSA-6wwr-g865-f46r',
  'GHSA-4pf9-5fpx-xmr6', 'GHSA-3wwj-8j6r-q339', 'GHSA-98v3-7xjr-fg83',
  'GHSA-wpwg-r92p-fjjh', 'GHSA-rgjp-p5j7-w36x', 'GHSA-qv2w-fc3h-pm27',
  'GHSA-mpg7-vg3p-wc3m', 'GHSA-ffhw-4r4q-5cwv', 'GHSA-7c32-79xj-j3jp',
  'GHSA-72fp-85cc-g945', 'GHSA-xm6h-2993-3ch9', 'GHSA-9hmx-4f52-v64x',
  'GHSA-9239-v992-p74f', 'GHSA-5qxq-cgm8-6j7r', 'GHSA-343g-5v7x-x325'
])

function reviewedTar(entry, advisory, packages, shipped, now) {
  const url = /^https:\/\/github\.com\/advisories\/(GHSA-[\w-]+)$/.exec(advisory.url ?? '')
  return now < Date.parse(TAR_REVIEW_DEADLINE) && url && TAR_ADVISORIES.has(url[1]) &&
    advisory.severity === 'high' && advisory.dependency === 'tar' && !shipped.has('tar') &&
    Array.isArray(entry.nodes) && entry.nodes.length > 0 && entry.nodes.every(node =>
      TAR_PATHS.has(node) && packages[node]?.dev === true && packages[node].version === '7.5.24')
}

export function auditFindings(report, packages, shipped, now = Date.now()) {
  const entries = report?.vulnerabilities
  if (report?.error || !entries || typeof entries !== 'object' || Array.isArray(entries)) {
    throw new Error('Invalid npm audit report')
  }
  const failures = []
  const waived = new Set()
  for (const [name, entry] of Object.entries(entries)) {
    if (!['info', 'low', 'moderate', 'high', 'critical'].includes(entry?.severity)) {
      failures.push(name + ': unknown severity')
      continue
    }
    if (entry.severity === 'critical') {
      failures.push(name + ': critical')
      continue
    }
    if (entry.severity !== 'high') continue
    if (!Array.isArray(entry.via) || !entry.via.length) {
      failures.push(name + ': unknown advisory')
      continue
    }
    for (const advisory of entry.via) {
      if (typeof advisory === 'string') {
        // npm also flags the parent packages. Evaluate the actual dependency once.
        if (!Object.hasOwn(entries, advisory)) failures.push(name + ': unresolved dependency ' + advisory)
        continue
      }
      if (['low', 'moderate', 'info'].includes(advisory?.severity)) continue
      if (name === 'tar' && advisory && reviewedTar(entry, advisory, packages, shipped, now)) {
        waived.add(advisory.url)
      } else {
        failures.push(name + ': ' + (advisory?.url ?? 'unknown advisory'))
      }
    }
  }
  return { failures, waived }
}
