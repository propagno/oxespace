// Run from the repository root with Node 22+. Compares the brief and instruction
// discovery modules with 1.6.23. All other dependencies come from this checkout.
// The caller has already supplied an equivalent Git summary, as in a clean turn.
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, homedir, release, totalmem } from 'node:os'
import { join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const base = 'bf38152bed44a88099371c1d7464ee934201e88d'
const warmups = 5, pairs = 40
const dir = 'electron/main/services/conversation'
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trimEnd()
const head = git('rev-parse', 'HEAD')
mkdirSync('dist', { recursive: true })
const scratch = mkdtempSync(join(process.cwd(), 'dist', 'bench-brief-'))

async function load(variant) {
  const outfile = join(scratch, variant + '.cjs')
  await build({
    entryPoints: [join(dir, 'project-brief.ts')], platform: 'node', target: 'node22',
    bundle: true, minify: true, outfile,
    plugins: [{
      name: 'brief-comparison',
      setup(api) {
        api.onLoad({ filter: /safe-git\.ts$/ }, () => ({
          contents: 'export function runGit(){throw Error("Unexpected Git lookup")} export const execGit = runGit'
        }))
        if (variant === 'base') api.onLoad({ filter: /(?:instruction-sources|project-brief)\.ts$/ }, ({ path }) => ({
          loader: 'ts', contents: git('show', base + ':' + relative(process.cwd(), path).split(sep).join('/'))
        }))
      }
    }]
  })
  return (await import(pathToFileURL(outfile).href)).default.projectBrief
}

function fixture(rules) {
  const root = join(scratch, 'repo-' + rules)
  mkdirSync(join(root, '.git'), { recursive: true })
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }))
  for (const file of ['AGENTS.md', 'GEMINI.md', 'CLAUDE.md', 'tsconfig.json']) writeFileSync(join(root, file), '{}')
  for (const folder of ['.claude', '.agent']) {
    for (let i = 0; i < rules; i++) {
      const target = join(root, folder, 'rules', 'group-' + Math.floor(i / 5))
      mkdirSync(target, { recursive: true })
      writeFileSync(join(target, i + '.md'), '---\npaths: ["src/**/*.ts"]\n---\nAção 🚀')
    }
  }
  return root
}

function summary(ms) {
  const sorted = [...ms].sort((a, b) => a - b)
  const q = p => sorted[Math.ceil(sorted.length * p) - 1]
  return { p50: q(.5), p95: q(.95), p99: q(.99), ms }
}

try {
  const home = join(scratch, 'home')
  mkdirSync(home)
  process.env.USERPROFILE = process.env.HOME = home
  process.env.CLAUDE_CONFIG_DIR = join(home, '.claude')
  process.env.CODEX_HOME = join(home, '.codex')
  assert.equal(homedir(), home)
  const variants = { base: await load('base'), current: await load('current') }
  const results = []
  for (const rules of [0, 60]) {
    const root = fixture(rules)
    const status = Promise.resolve({ summary: { root, branch: 'main', changes: 0 } })
    for (const provider of ['claude', 'antigravity', 'codex']) {
      const times = { base: [], current: [] }
      const expected = await variants.base(root, provider, status)
      assert.match(expected, /Instruction files you already loaded:/)
      for (let i = -warmups; i < pairs; i++) {
        for (const name of i % 2 ? ['base', 'current'] : ['current', 'base']) {
          const start = performance.now()
          const actual = await variants[name](root, provider, status)
          const elapsed = performance.now() - start
          assert.equal(actual, expected)
          if (i >= 0) times[name].push(elapsed)
        }
      }
      results.push({ provider, rules, base: summary(times.base), current: summary(times.current) })
    }
  }
  console.log(JSON.stringify({ base, head, warmups, pairs, os: process.platform, release: release(), arch: process.arch,
    cpu: cpus()[0]?.model, memory: totalmem(), node: process.version, results }))
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
