import { auditFindings, TAR_REVIEW_DEADLINE } from './ci/tool-advisories.mjs'
import { closure } from './bundled-dependencies.mjs'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const pkgJson = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const SHIPPED_PACKAGES = new Set([
  ...Object.keys(pkgJson.dependencies ?? {}),
  ...Object.keys(pkgJson.optionalDependencies ?? {}),
  ...closure().packages.map(pkg => pkg.name)
])

let raw
try {
  raw = execFileSync('npm', ['audit', '--package-lock-only', '--audit-level=high', '--json'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
    maxBuffer: 32 * 1024 * 1024
  })
} catch (error) {
  raw = error.stdout?.toString() ?? ''
}

let report
try {
  report = JSON.parse(raw)
} catch {
  console.error('[security:audit:tools] Failed to parse npm audit JSON output.')
  process.exit(1)
}

const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'))
const { failures, waived } = auditFindings(report, lock.packages, SHIPPED_PACKAGES)
if (waived.size) console.warn(`[security:audit:tools] ${waived.size} scoped tar findings expire ${TAR_REVIEW_DEADLINE}. See docs/validation/cicd-supply.md`)
for (const finding of failures) console.error('[security:audit:tools]', finding)
if (failures.length) process.exitCode = 1
else console.log('[security:audit:tools] No unreviewed high or critical findings')
