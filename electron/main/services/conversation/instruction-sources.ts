/**
 * Which instruction files the provider CLI will load for a conversation.
 *
 * Claude Code and Codex read these files themselves; OXESpace only lists them
 * so a person can see why the agent behaves as it does. The lookup mirrors the
 * documented order (user scope, then each directory from the repository root
 * down to the working directory). It reads nothing but the first few KiB of a rule file, to
 * learn which files the rule is limited to (`paths:` in its header).
 */
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { load as loadYaml } from 'js-yaml'
import type { ThreadProvider } from '../../../../shared/types/thread'

export interface InstructionSource {
  path: string
  scope: 'user' | 'project' | 'directory' | 'local' | 'rules'
  bytes: number
  /** A rule that applies only when the agent works with files matching these globs. */
  paths?: string[]
}

const MAX_RULES = 50
const RULE_DEPTH = 3
const HEADER_BYTES = 4096

/** The `paths:` globs of a rule file's YAML header; empty for a rule that always applies. */
function ruleScope(path: string): string[] {
  let text: string
  try {
    const fd = openSync(path, 'r')
    try {
      const buffer = Buffer.alloc(HEADER_BYTES)
      text = buffer.subarray(0, readSync(fd, buffer, 0, HEADER_BYTES, 0)).toString('utf8')
    } finally { closeSync(fd) }
  } catch { return [] }
  const header = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!header) return []
  try {
    const value = (loadYaml(header[1]) as { paths?: unknown } | null)?.paths
    const list = typeof value === 'string' ? value.split(',') : Array.isArray(value) ? value : []
    return list.filter((item): item is string => typeof item === 'string').map(item => item.trim()).filter(Boolean).slice(0, 20)
  } catch { return [] }
}

// Walk lazily so a brief never visits sibling folders beyond its last label.
function* ruleFiles(dir: string, depth = 0): Generator<string> {
  let names: import('node:fs').Dirent[]
  try { names = readdirSync(dir, { withFileTypes: true }) } catch { return }
  names.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of names) {
    if (entry.isFile() && entry.name.endsWith('.md')) yield join(dir, entry.name)
    else if (entry.isDirectory() && depth < RULE_DEPTH) yield* ruleFiles(join(dir, entry.name), depth + 1)
  }
}

function fileSize(path: string): number | null {
  try {
    const stat = statSync(path)
    return stat.isFile() ? stat.size : null
  } catch { return null }
}

/** Directories from the repository root (nearest `.git`) down to `cwd`, root first. */
function chainFromRepoRoot(cwd: string): string[] {
  const dirs: string[] = []
  let current = resolve(cwd)
  for (let depth = 0; depth < 64; depth += 1) {
    dirs.unshift(current)
    if (existsSync(join(current, '.git'))) return dirs
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  // No repository: only the working directory itself counts.
  return [resolve(cwd)]
}

export function instructionSources(provider: ThreadProvider, cwd: string, home: string = homedir()): InstructionSource[] {
  return collectSources(provider, cwd, home, false)
}

/** The first-turn brief needs only eight names. Never read rule bodies for labels. */
export function briefInstructionLabels(provider: ThreadProvider, cwd: string, home: string = homedir()): string[] {
  return collectSources(provider, cwd, home, true).map(source => instructionLabel(source, cwd, home))
}

function collectSources(provider: ThreadProvider, cwd: string, home: string, brief: boolean): InstructionSource[] {
  const found: InstructionSource[] = []
  const full = () => brief && found.length >= 8
  const add = (path: string, scope: InstructionSource['scope']): void => {
    if (full()) return
    const bytes = fileSize(path)
    if (bytes === null || found.some(item => item.path === path)) return
    const paths = !brief && scope === 'rules' ? ruleScope(path) : []
    found.push({ path, scope, bytes, ...(paths.length ? { paths } : {}) })
  }
  const addRules = (dir: string): void => {
    if (full()) return
    let scanned = 0
    for (const file of ruleFiles(dir)) {
      add(file, 'rules')
      if (++scanned === MAX_RULES || full()) break
    }
  }
  const chain = chainFromRepoRoot(cwd)
  const root = chain[0]
  if (provider === 'claude') {
    const claudeHome = process.env.CLAUDE_CONFIG_DIR || join(home, '.claude')
    add(join(claudeHome, 'CLAUDE.md'), 'user')
    addRules(join(claudeHome, 'rules'))
    for (const dir of chain) {
      if (full()) break
      const scope = dir === root ? 'project' : 'directory'
      add(join(dir, 'CLAUDE.md'), scope)
      add(join(dir, '.claude', 'CLAUDE.md'), scope)
    }
    add(join(resolve(cwd), 'CLAUDE.local.md'), 'local')
    addRules(join(root, '.claude', 'rules'))
  } else if (provider === 'antigravity') {
    // Antigravity shares Gemini's files: the user's GEMINI.md, then GEMINI.md and AGENTS.md down the tree, then its rules.
    add(join(home, '.gemini', 'GEMINI.md'), 'user')
    for (const dir of chain) {
      if (full()) break
      const scope = dir === root ? 'project' : 'directory'
      add(join(dir, 'GEMINI.md'), scope)
      add(join(dir, '.gemini', 'GEMINI.md'), scope)
      add(join(dir, 'AGENTS.md'), scope)
    }
    addRules(join(root, '.agent', 'rules'))
  } else {
    const codexHome = process.env.CODEX_HOME || join(home, '.codex')
    add(join(codexHome, 'AGENTS.override.md'), 'user')
    add(join(codexHome, 'AGENTS.md'), 'user')
    for (const dir of chain) {
      if (full()) break
      const scope = dir === root ? 'project' : 'directory'
      add(join(dir, 'AGENTS.override.md'), scope)
      add(join(dir, 'AGENTS.md'), scope)
    }
  }
  return found
}

/** A short label for a source relative to the project, or the home-relative user path. */
export function instructionLabel(source: InstructionSource, cwd: string, home: string = homedir()): string {
  const fromProject = relative(resolve(cwd), source.path)
  if (!fromProject.startsWith('..') && !fromProject.includes(`..${sep}`)) return fromProject.split(sep).join('/')
  const fromHome = relative(home, source.path)
  return fromHome.startsWith('..') ? source.path : `~/${fromHome.split(sep).join('/')}`
}
