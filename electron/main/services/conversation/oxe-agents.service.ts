/**
 * OxeAgents Personal Agent Home Service.
 *
 * Stores each user-created personal agent in `~/.oxespace/agents/<slug>/`
 * (or an injected `rootDir` for isolated unit tests):
 *   - `agent.json`: metadata, Sergipe mascot face, provider/account/model/mode bindings
 *   - `BRIEF.md`: daily-routine persona & instructions brief
 *   - `memory/notes.md`: bulleted personal notes remembered across turns
 *   - `memory/about-you.md`: user preferences & recurring context
 *   - `skills/<skill-slug>/SKILL.md`: reusable procedures with YAML frontmatter
 *
 * Security invariants:
 *   - Read operations NEVER create directories on disk.
 *   - Strict slug validation (`/^[a-z0-9][a-z0-9-]{0,59}$/`) + Windows reserved name defense.
 *   - Canonical containment via `checkWorkspacePath` + `realpathSync.native` + `lstatSync`
 *     so symlinks/junctions escaping `rootDir` are rejected on read, write, and delete.
 *   - Bounded file reads & writes (`<= 64 KiB`), bounded agent/note/skill counts,
 *     and bounded prompt context (`<= MAX_CUSTOM_AGENT_INSTRUCTIONS_CHARS`).
 */
import { randomUUID } from 'node:crypto'
import {
  closeSync, constants, copyFileSync, writeFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  renameSync
} from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { load as loadYaml } from 'js-yaml'
import {
  MAX_CUSTOM_AGENT_BYTES,
  MAX_CUSTOM_AGENTS,
  type CustomAgentMode
} from '../../../../shared/types/custom-agents'
import {
  isMascotEyeStyle,
  isSergipeMascotShape,
  resolveAgentWorkspaceScope,
  type AgentFaceConfig,
  type OxeAgentCreateInput,
  type OxeAgentMemoryState,
  type OxeAgentSkillSummary,
  type OxeAgentUpdateInput,
  type OxeAgentWorkspaceScope,
  type OxePersonalAgent
} from '../../../../shared/types/oxe-agents'
import { nextAgentTimestamp, writeAgentFiles, type AgentRevision, type AgentWrite } from './oxe-agents-files'
import { formatAgentPrompt } from './oxe-agents-prompt'
import { checkWorkspacePath } from './path-safety'

export const OXE_AGENT_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,59}$/
export const MAX_PERSONAL_AGENTS = MAX_CUSTOM_AGENTS
const agentFileIO = { constants, copyFileSync, existsSync, renameSync, rmSync, writeFileSync }
export const MAX_OXE_AGENT_FILE_BYTES = MAX_CUSTOM_AGENT_BYTES
export const MAX_OXE_AGENT_MEMORY_NOTES = 200
export const MAX_OXE_AGENT_MEMORY_NOTE_CHARS = 500
export const MAX_OXE_AGENT_MEMORY_TOKENS = 4000
export const MAX_OXE_AGENT_SKILLS = 50

const HEX_COLOR_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i
const WINDOWS_RESERVED_SLUG = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const BULLET_LINE_PATTERN = /^\s*[-*•]\s+(.+)$/
const SKILL_SOURCES = new Set<NonNullable<OxeAgentSkillSummary['source']>>(['builtin', 'project', 'user', 'custom'])
const DEFAULT_AGENT_FACE: AgentFaceConfig = { shape: 'mandacaru', color: '#14B88A', eyeStyle: 'curious' }

export interface OxeAgentsServiceOptions {
  rootDir?: string
}

export interface OxeAgentMemoryDetails extends OxeAgentMemoryState {
  notes: string[]
  aboutYou: string
  rawNotes: string
  estimatedTokens: number
  maxTokens: number
}

export interface OxeAgentSkillDetail extends OxeAgentSkillSummary {
  slug: string
  description: string
  body: string
  relativePath: string
}

export interface OxePersonalAgentRecord extends OxePersonalAgent {
  slug: string
  homePath: string
  accountId?: string
  mode: CustomAgentMode
  workspaceScope: OxeAgentWorkspaceScope
  defaultWorkspaceId?: string
  brief: string
  memoryCount: number
  skillsCount: number
  skills: OxeAgentSkillDetail[]
  memory: OxeAgentMemoryDetails
}

export interface OxeAgentServiceCreateInput extends OxeAgentCreateInput {
  slug?: string
  brief?: string
  accountId?: string
  mode?: CustomAgentMode
  workspaceScope?: OxeAgentWorkspaceScope
  defaultWorkspaceId?: string
  aboutYou?: string
  notes?: string[]
}

export interface OxeAgentServiceUpdateInput extends OxeAgentUpdateInput {
  expectedRevision?: AgentRevision
  brief?: string
  accountId?: string | null
  mode?: CustomAgentMode
  workspaceScope?: OxeAgentWorkspaceScope
  defaultWorkspaceId?: string | null
  lastUsedAt?: string | null
}

export interface OxeAgentMemorySaveInput {
  rawNotes?: string
  aboutYou?: string
}

export interface OxeAgentSkillSaveInput {
  expectedRevision?: AgentRevision
  slug?: string
  name: string
  description: string
  body: string
  enabled?: boolean
}

interface StoredAgentJson {
  id: string
  slug: string
  name: string
  role?: string
  face: AgentFaceConfig
  provider?: string
  accountId?: string
  model?: string
  mode: CustomAgentMode
  workspaceScope: OxeAgentWorkspaceScope
  defaultWorkspaceId?: string
  workspaceIds?: string[]
  pinned?: boolean
  archived?: boolean
  createdAt: string
  updatedAt: string
  lastUsedAt?: string | null
}

function safeRealpath(targetPath: string): string {
  try { return realpathSync.native(targetPath) } catch {
    try { return realpathSync(targetPath) } catch { return targetPath }
  }
}

export function isValidOxeAgentSlug(value: unknown): value is string {
  return typeof value === 'string' && OXE_AGENT_SLUG_PATTERN.test(value) && !WINDOWS_RESERVED_SLUG.test(value)
}

export function slugifyOxeAgentName(raw: string, fallback = 'agent'): string {
  const ascii = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '')

  if (!ascii || !OXE_AGENT_SLUG_PATTERN.test(ascii) || WINDOWS_RESERVED_SLUG.test(ascii)) {
    const prefixed = ascii ? `${fallback}-${ascii}`.slice(0, 60).replace(/-+$/g, '') : fallback
    return isValidOxeAgentSlug(prefixed) ? prefixed : fallback
  }
  return ascii
}

function normalizeMode(value: unknown): CustomAgentMode {
  if (typeof value !== 'string') return 'agent'
  const lower = value.trim().toLowerCase()
  return lower === 'plan' || lower === 'ask' ? lower : 'agent'
}

function normalizeFace(face?: Partial<AgentFaceConfig> | null, base: AgentFaceConfig = DEFAULT_AGENT_FACE): AgentFaceConfig {
  const shape = face && isSergipeMascotShape(face.shape) ? face.shape : base.shape
  const colorRaw = typeof face?.color === 'string' ? face.color.trim() : ''
  const color = HEX_COLOR_PATTERN.test(colorRaw) ? colorRaw : base.color
  const eyeStyle = face && isMascotEyeStyle(face.eyeStyle) ? face.eyeStyle : base.eyeStyle
  return { shape, color, eyeStyle }
}

function normalizeOptionalString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, maxLen) : undefined
}

function patchOptionalString(patchValue: string | null | undefined, current: string | undefined, maxLen: number): string | undefined {
  if (patchValue === null) return undefined
  return patchValue !== undefined ? normalizeOptionalString(patchValue, maxLen) : current
}

function normalizeWorkspaceIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    if (result.length >= 20) break
    const cleaned = normalizeOptionalString(item, 120)
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned)
      result.push(cleaned)
    }
  }
  return result
}

function normalizeIsoTimestamp(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  return trimmed && !Number.isNaN(Date.parse(trimmed)) ? trimmed : fallback
}

function isSafeRelativeSegment(segment: string): boolean {
  return Boolean(segment) && segment !== '.' && segment !== '..' && !/[\\/\0]/.test(segment)
}

function buildStoredAgentJson(fields: StoredAgentJson): StoredAgentJson {
  return {
    id: fields.id,
    slug: fields.slug,
    name: fields.name,
    ...(fields.role ? { role: fields.role } : {}),
    face: fields.face,
    ...(fields.provider ? { provider: fields.provider } : {}),
    ...(fields.accountId ? { accountId: fields.accountId } : {}),
    ...(fields.model ? { model: fields.model } : {}),
    mode: fields.mode,
    workspaceScope: fields.workspaceScope,
    ...(fields.defaultWorkspaceId ? { defaultWorkspaceId: fields.defaultWorkspaceId } : {}),
    ...(fields.workspaceIds ? { workspaceIds: fields.workspaceIds } : {}),
    ...(fields.pinned !== undefined ? { pinned: fields.pinned } : {}),
    ...(fields.archived !== undefined ? { archived: fields.archived } : {}),
    createdAt: fields.createdAt,
    updatedAt: fields.updatedAt,
    ...(fields.lastUsedAt !== undefined ? { lastUsedAt: fields.lastUsedAt } : {})
  }
}

interface CachedSlugEntry { record: OxePersonalAgentRecord; stamp: string }
interface RootAgentCache { bySlug: Map<string, CachedSlugEntry>; idToSlug: Map<string, string> }
const MAX_CACHED_AGENT_ROOTS = 16
const rootAgentCache = new Map<string, RootAgentCache>()

function lstatStamp(targetPath: string): string {
  try {
    const st = lstatSync(targetPath)
    return st.isSymbolicLink() ? 'L' : `${st.mode}:${st.size}:${st.ino}:${st.mtimeMs}:${st.ctimeMs}`
  } catch { return '0' }
}

function computeAgentStamp(agentDir: string, skillSlugs: string[]): string {
  const parts = [
    lstatStamp(agentDir), lstatStamp(join(agentDir, 'agent.json')), lstatStamp(join(agentDir, 'BRIEF.md')),
    lstatStamp(join(agentDir, 'memory', 'notes.md')), lstatStamp(join(agentDir, 'memory', 'about-you.md')), lstatStamp(join(agentDir, 'skills'))
  ]
  for (const s of skillSlugs) parts.push(`${s}=${lstatStamp(join(agentDir, 'skills', s, 'SKILL.md'))}`)
  return parts.join('|')
}

/** Resolves an existing path strictly inside `boundary`, rejecting any symlink segment or escape. */
function resolveContainedExistingPath(boundary: string, relativeSegments: string[], canonicalBoundaryOverride?: string): string | null {
  let canonicalBoundary = canonicalBoundaryOverride
  if (!canonicalBoundary) {
    if (!existsSync(boundary)) return null
    canonicalBoundary = safeRealpath(resolve(boundary))
  }
  // The boundary was canonicalized above (or once for this catalog scan).
  // Keep the symlink and realpath checks on every child without resolving
  // the same parent again for each segment.
  const realpath = (path: string) => path === canonicalBoundary ? path : safeRealpath(path)
  let current = canonicalBoundary

  for (const segment of relativeSegments) {
    if (!isSafeRelativeSegment(segment)) return null
    const nextPath = join(current, segment)
    try {
      if (lstatSync(nextPath).isSymbolicLink()) return null
    } catch {
      return null
    }
    const rel = relative(canonicalBoundary, nextPath)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
    const verdict = checkWorkspacePath(canonicalBoundary, rel, { realpath })
    if (!verdict.safe) return null
    current = verdict.resolved
  }
  return current
}

/** Ensures a nested directory exists strictly inside `boundary`, refusing symlink traversal. */
function ensureContainedDir(boundary: string, relativeSegments: string[]): string {
  const resolvedBoundary = resolve(boundary)
  mkdirSync(resolvedBoundary, { recursive: true })
  const canonicalBoundary = safeRealpath(resolvedBoundary)
  let current = canonicalBoundary

  for (const segment of relativeSegments) {
    if (!isSafeRelativeSegment(segment)) throw new Error(`Invalid path segment: ${segment}`)
    const nextPath = join(current, segment)
    const rel = relative(canonicalBoundary, nextPath)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error(`Path escapes agents root: ${segment}`)

    const alreadyExists = existsSync(nextPath)
    if (alreadyExists) {
      const linkStat = lstatSync(nextPath)
      if (linkStat.isSymbolicLink() || !linkStat.isDirectory()) {
        throw new Error(`Refusing unsafe directory path: ${segment}`)
      }
    }
    const verdict = checkWorkspacePath(canonicalBoundary, rel, { realpath: safeRealpath })
    if (!verdict.safe) throw new Error(`Directory escapes agents root: ${segment}`)
    if (!alreadyExists) mkdirSync(nextPath)
    current = safeRealpath(nextPath)
  }
  return current
}

/** Reads a regular file safely inside `boundary`, rejecting symlinks and files > 64 KiB. */
function readBoundedFile(boundary: string, relativeSegments: string[], canonicalBoundaryOverride?: string): { content: string; mtimeIso: string } | null {
  const resolved = resolveContainedExistingPath(boundary, relativeSegments, canonicalBoundaryOverride)
  if (!resolved) return null

  let fd: number | null = null
  try {
    const stats = statSync(resolved)
    if (!stats.isFile() || stats.size > MAX_OXE_AGENT_FILE_BYTES) return null
    fd = openSync(resolved, 'r')
    // Include a sentinel byte to reject concurrent growth rather than truncate.
    const buffer = Buffer.alloc(stats.size + 1)
    let total = 0
    while (total < buffer.length) {
      const read = readSync(fd, buffer, total, buffer.length - total, total)
      if (read <= 0) break
      total += read
    }
    if (total !== stats.size) return null
    return { content: buffer.subarray(0, total).toString('utf8'), mtimeIso: stats.mtime.toISOString() }
  } catch {
    return null
  } finally {
    if (fd !== null) {
      try { closeSync(fd) } catch { /* ignore */ }
    }
  }
}

function boundedTarget(boundary: string, relativeSegments: string[]): string {
  const filename = relativeSegments[relativeSegments.length - 1]
  if (!filename || !isSafeRelativeSegment(filename)) {
    throw new Error(`Invalid file name: ${filename ?? ''}`)
  }

  const parentDir = ensureContainedDir(boundary, relativeSegments.slice(0, -1))
  const canonicalBoundary = safeRealpath(resolve(boundary))
  const targetPath = join(parentDir, filename)
  const rel = relative(canonicalBoundary, targetPath)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`File path escapes agents root: ${filename}`)
  }

  try {
    const existing = lstatSync(targetPath)
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error(`Refusing to overwrite non-regular file: ${filename}`)
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
  }

  const verdict = checkWorkspacePath(canonicalBoundary, rel, { realpath: safeRealpath })
  if (!verdict.safe) throw new Error(`File path escapes agents root: ${filename}`)
  return targetPath
}

function parseMemoryNotes(rawNotes: string): string[] {
  const notes: string[] = []
  for (const line of rawNotes.split(/\r?\n/)) {
    if (notes.length >= MAX_OXE_AGENT_MEMORY_NOTES) break
    const match = line.match(BULLET_LINE_PATTERN)
    const text = match?.[1]?.trim()
    if (text) notes.push(text)
  }
  return notes
}

function formatMemoryNotes(notes: string[]): string {
  const cleaned = notes
    .map(note => note.replace(/\r?\n+/g, ' ').trim().slice(0, MAX_OXE_AGENT_MEMORY_NOTE_CHARS))
    .filter(Boolean)
    .slice(0, MAX_OXE_AGENT_MEMORY_NOTES)
  return cleaned.length > 0 ? `${cleaned.map(note => `- ${note}`).join('\n')}\n` : ''
}

function parseSkillMarkdown(slug: string, raw: string): OxeAgentSkillDetail | null {
  const relativePath = `skills/${slug}/SKILL.md`
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*))?$/)
  if (!match) {
    if (raw.trimStart().startsWith('---')) return null
    return { id: slug, slug, name: slug, description: '', enabled: true, source: 'custom', body: raw.trim(), relativePath }
  }

  let parsed: unknown
  try { parsed = loadYaml(match[1]) } catch { return null }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null

  const data = parsed as Record<string, unknown>
  const rawSource = typeof data.source === 'string' ? data.source.trim().toLowerCase() : ''
  const source: NonNullable<OxeAgentSkillSummary['source']> = SKILL_SOURCES.has(rawSource as NonNullable<OxeAgentSkillSummary['source']>)
    ? rawSource as NonNullable<OxeAgentSkillSummary['source']>
    : 'custom'

  return {
    id: slug,
    slug,
    name: normalizeOptionalString(data.name, 100) ?? slug,
    description: normalizeOptionalString(data.description, 300) ?? '',
    enabled: data.enabled !== false,
    source,
    body: (match[2] ?? '').trim(),
    relativePath
  }
}

function serializeSkillMarkdown(input: { name: string; description: string; body: string; enabled: boolean }): string {
  // JSON string literals are valid YAML 1.2 scalars, preventing quote/newline/colon injection.
  const yaml = [
    `name: ${JSON.stringify(input.name)}`,
    `description: ${JSON.stringify(input.description)}`,
    `enabled: ${input.enabled ? 'true' : 'false'}`
  ].join('\n')
  const body = input.body.trim()
  return body ? `---\n${yaml}\n---\n\n${body}\n` : `---\n${yaml}\n---\n`
}

// Instances used by IPC, MCP and turn preparation share the same on-disk catalog.
let catalogRevision = 0
const revisions = new Map<string, number>()
export function personalCatalogRevision(root: string): number { return revisions.get(resolve(root)) ?? 0 }

export class OxeAgentsService {
  readonly rootDir: string
  get catalogGeneration(): number { return personalCatalogRevision(this.rootDir) }

  constructor(options: OxeAgentsServiceOptions = {}) {
    this.rootDir = resolve(options.rootDir ?? join(homedir(), '.oxespace', 'agents'))
  }

  /** Invalidates cached agent records for one slug or the entire `rootDir`. */
  invalidateCache(slug?: string): void {
    if (!revisions.has(this.rootDir) && revisions.size >= MAX_CACHED_AGENT_ROOTS) {
      const oldest = revisions.keys().next().value
      if (oldest !== undefined) revisions.delete(oldest)
    }
    revisions.set(this.rootDir, ++catalogRevision)
    if (!slug) { rootAgentCache.delete(this.rootDir); return }
    const cache = rootAgentCache.get(this.rootDir)
    if (!cache) return
    const prev = cache.bySlug.get(slug)
    if (prev) cache.idToSlug.delete(prev.record.id)
    cache.bySlug.delete(slug)
    for (const [id, mapped] of cache.idToSlug) if (mapped === slug) cache.idToSlug.delete(id)
  }

  private getCache(): RootAgentCache {
    let cache = rootAgentCache.get(this.rootDir)
    if (!cache) {
      if (rootAgentCache.size >= MAX_CACHED_AGENT_ROOTS) {
        const oldest = rootAgentCache.keys().next().value
        if (oldest !== undefined) rootAgentCache.delete(oldest)
      }
      cache = { bySlug: new Map(), idToSlug: new Map() }
      rootAgentCache.set(this.rootDir, cache)
    }
    return cache
  }

  /** Lists all valid personal agents sorted by `updatedAt` desc. Starts empty when none exist. */
  list(): OxePersonalAgentRecord[] {
    const scan = this.catalogSteps()
    let step = scan.next()
    while (!step.done) step = scan.next()
    return step.value
  }

  *catalogSteps(): Generator<void, OxePersonalAgentRecord[]> {
    let entries: string[]
    try { entries = readdirSync(this.rootDir).sort((a, b) => a.localeCompare(b)) } catch { rootAgentCache.delete(this.rootDir); return [] }
    const cache = this.getCache()
    const entrySet = new Set(entries)
    for (const cachedSlug of [...cache.bySlug.keys()]) if (!entrySet.has(cachedSlug)) this.invalidateCache(cachedSlug)
    let canonicalRoot: string | null | undefined
    const getCanonicalRoot = (): string | null => (canonicalRoot === undefined ? (canonicalRoot = existsSync(this.rootDir) ? safeRealpath(resolve(this.rootDir)) : null) : canonicalRoot)
    const agents: OxePersonalAgentRecord[] = []
    for (const entry of entries) {
      if (agents.length >= MAX_PERSONAL_AGENTS) break
      if (!isValidOxeAgentSlug(entry)) continue
      const loaded = this.loadBySlug(entry, getCanonicalRoot)
      if (loaded) agents.push(loaded)
      yield
    }
    return agents.sort((a, b) => (Date.parse(b.updatedAt) - Date.parse(a.updatedAt)) || a.slug.localeCompare(b.slug))
  }

  /** Resolve a selected persona without scanning all agents on a missing slug. */
  getBySlug(slug: string): OxePersonalAgentRecord | null {
    return isValidOxeAgentSlug(slug) ? this.loadBySlug(slug) : null
  }

  /** Gets one personal agent by exact `id` or `slug`, returning null if missing or invalid. */
  get(idOrSlug: string): OxePersonalAgentRecord | null {
    if (typeof idOrSlug !== 'string') return null
    const query = idOrSlug.trim()
    if (!query) return null
    if (isValidOxeAgentSlug(query)) { const direct = this.loadBySlug(query); if (direct) return direct }
    const mappedSlug = rootAgentCache.get(this.rootDir)?.idToSlug.get(query)
    if (mappedSlug) { const byMapped = this.loadBySlug(mappedSlug); if (byMapped?.id === query) return byMapped }
    return this.list().find(agent => agent.id === query || agent.slug === query) ?? null
  }

  /** Creates a new personal agent folder (`agent.json`, `BRIEF.md`, `memory/`, `skills/`). */
  create(input: OxeAgentServiceCreateInput): OxePersonalAgentRecord {
    const name = normalizeOptionalString(input.name, 80)
    if (!name) throw new Error('Personal agent name is required')
    if (this.list().length >= MAX_PERSONAL_AGENTS) {
      throw new Error(`Maximum personal agents limit reached (${MAX_PERSONAL_AGENTS})`)
    }

    const slug = this.allocateSlug(name, input.slug)
    const now = new Date().toISOString()
    const workspaceIds = normalizeWorkspaceIds(input.workspaceIds)
    const rawDefaultWs = normalizeOptionalString(input.defaultWorkspaceId, 120) ?? workspaceIds?.[0]
    const workspaceScope = resolveAgentWorkspaceScope(input.workspaceScope, rawDefaultWs)
    if (workspaceScope === 'fixed' && !rawDefaultWs) throw new Error('A fixed agent requires a workspace')
    const defaultWorkspaceId = workspaceScope === 'fixed' ? rawDefaultWs : undefined
    const stored = buildStoredAgentJson({
      id: randomUUID(),
      slug,
      name,
      role: normalizeOptionalString(input.role, 160),
      face: normalizeFace(input.face, DEFAULT_AGENT_FACE),
      provider: normalizeOptionalString(input.provider, 64),
      accountId: normalizeOptionalString(input.accountId, 120),
      model: normalizeOptionalString(input.model, 200),
      mode: normalizeMode(input.mode),
      workspaceScope,
      defaultWorkspaceId,
      workspaceIds: workspaceIds ?? (defaultWorkspaceId ? [defaultWorkspaceId] : undefined),
      pinned: input.pinned === true ? true : undefined,
      createdAt: now,
      updatedAt: now
    })

    const writes: AgentWrite[] = []
    const queue = (path: string[], value: string) => writes.push([path, value])
    const brief = (input.brief ?? input.instructions ?? '').trim()
    const rawNotes = Array.isArray(input.notes) ? formatMemoryNotes(input.notes) : ''
    const aboutYou = (input.aboutYou ?? '').trim()

    queue([slug, 'agent.json'], `${JSON.stringify(stored, null, 2)}\n`)
    queue([slug, 'BRIEF.md'], brief ? `${brief}\n` : '')
    queue([slug, 'memory', 'notes.md'], rawNotes)
    queue([slug, 'memory', 'about-you.md'], aboutYou ? `${aboutYou}\n` : '')

    if (Array.isArray(input.skills)) {
      for (const skill of input.skills.slice(0, MAX_OXE_AGENT_SKILLS)) {
        const skillName = normalizeOptionalString(skill.name, 100)
        if (!skillName) continue
        const skillSlug = isValidOxeAgentSlug(skill.id) ? skill.id : slugifyOxeAgentName(skillName, 'skill')
        queue(
          [slug, 'skills', skillSlug, 'SKILL.md'],
          serializeSkillMarkdown({
            name: skillName,
            description: normalizeOptionalString(skill.description, 300) ?? '',
            body: '',
            enabled: skill.enabled !== false
          })
        )
      }
    }

    // An incomplete creation never appears under its final slug.
    const root = ensureContainedDir(this.rootDir, [])
    const stage = '.creating-' + randomUUID()
    const stagingDir = join(root, stage)
    mkdirSync(stagingDir)
    try {
      ensureContainedDir(root, [stage, 'skills'])
      writeAgentFiles(agentFileIO, writes, segments => boundedTarget(root, [stage, ...segments.slice(1)]))
      renameSync(stagingDir, join(root, slug))
    } catch (error) {
      rmSync(stagingDir, { recursive: true, force: true })
      throw error
    }
    this.invalidateCache(slug)
    const created = this.loadBySlug(slug)
    if (!created) throw new Error(`Failed to read newly created personal agent: ${slug}`)
    return created
  }

  /** Updates metadata, brief, and optional memory fields for an existing personal agent. */
  update(id: string, patch: OxeAgentServiceUpdateInput): OxePersonalAgentRecord {
    const existing = this.requireAgent(id)
    if (patch.skills !== undefined) throw new Error('Use saveSkill or deleteSkill to change personal agent skills')
    const rawStored = this.readStoredAgentJson(existing.slug)
    if (!rawStored) throw new Error(`Personal agent metadata is unreadable: ${id}`)
    const updatedAt = nextAgentTimestamp(rawStored, patch.expectedRevision)

    const writes: AgentWrite[] = []
    const queue = (path: string[], value: string) => writes.push([path, value])
    const nextName = patch.name !== undefined ? normalizeOptionalString(patch.name, 80) : rawStored.name
    if (!nextName) throw new Error('Personal agent name cannot be empty')

    if (patch.brief !== undefined || patch.instructions !== undefined) {
      const nextBrief = (patch.brief ?? patch.instructions ?? '').trim()
      queue([existing.slug, 'BRIEF.md'], nextBrief ? `${nextBrief}\n` : '')
    }
    if (patch.memory !== undefined) {
      if (patch.memory.summary !== undefined) {
        const about = patch.memory.summary.trim()
        queue([existing.slug, 'memory', 'about-you.md'], about ? `${about}\n` : '')
      }
      if (patch.memory.facts !== undefined) {
        queue([existing.slug, 'memory', 'notes.md'], formatMemoryNotes(patch.memory.facts))
      }
    }

    const patchedDefaultWs = patchOptionalString(patch.defaultWorkspaceId, rawStored.defaultWorkspaceId, 120)
    const nextWorkspaceScope = patch.workspaceScope !== undefined
      ? resolveAgentWorkspaceScope(patch.workspaceScope, patchedDefaultWs)
      : resolveAgentWorkspaceScope(rawStored.workspaceScope, patchedDefaultWs)
    if (nextWorkspaceScope === 'fixed' && !patchedDefaultWs) throw new Error('A fixed agent requires a workspace')
    const nextDefaultWorkspaceId = nextWorkspaceScope === 'fixed' ? patchedDefaultWs : undefined
    const updated = buildStoredAgentJson({
      id: rawStored.id,
      slug: rawStored.slug,
      name: nextName,
      role: patch.role !== undefined ? normalizeOptionalString(patch.role, 160) : rawStored.role,
      face: patch.face !== undefined ? normalizeFace(patch.face, rawStored.face) : rawStored.face,
      provider: patchOptionalString(patch.provider, rawStored.provider, 64),
      accountId: patchOptionalString(patch.accountId, rawStored.accountId, 120),
      model: patchOptionalString(patch.model, rawStored.model, 200),
      mode: patch.mode !== undefined ? normalizeMode(patch.mode) : rawStored.mode,
      workspaceScope: nextWorkspaceScope,
      defaultWorkspaceId: nextDefaultWorkspaceId,
      workspaceIds: patch.workspaceIds !== undefined ? normalizeWorkspaceIds(patch.workspaceIds) : rawStored.workspaceIds,
      pinned: patch.pinned !== undefined ? Boolean(patch.pinned) : rawStored.pinned,
      archived: patch.archived !== undefined ? Boolean(patch.archived) : rawStored.archived,
      createdAt: rawStored.createdAt,
      updatedAt,
      lastUsedAt: patch.lastUsedAt === null
        ? null
        : patch.lastUsedAt !== undefined
          ? normalizeIsoTimestamp(patch.lastUsedAt, new Date().toISOString())
          : rawStored.lastUsedAt
    })

    queue([existing.slug, 'agent.json'], `${JSON.stringify(updated, null, 2)}\n`)
    writeAgentFiles(agentFileIO, writes, segments => boundedTarget(this.rootDir, segments))
    this.invalidateCache(existing.slug)
    const reloaded = this.loadBySlug(existing.slug)
    if (!reloaded) throw new Error(`Failed to reload updated personal agent: ${existing.slug}`)
    return reloaded
  }

  /** Safely deletes a validated personal agent directory strictly inside `rootDir`. */
  delete(id: string): boolean {
    const existing = this.get(id)
    if (!existing || !isValidOxeAgentSlug(existing.slug)) return false

    const canonicalRoot = safeRealpath(resolve(this.rootDir))
    const agentDir = resolveContainedExistingPath(this.rootDir, [existing.slug])
    if (!agentDir || agentDir === canonicalRoot || resolve(agentDir, '..') !== canonicalRoot) return false

    try {
      const linkStat = lstatSync(agentDir)
      if (linkStat.isSymbolicLink() || !linkStat.isDirectory()) return false
      rmSync(agentDir, { recursive: true, force: true })
      this.invalidateCache(existing.slug)
      return true
    } catch {
      return false
    }
  }

  /** Reads `memory/notes.md` and `memory/about-you.md` with parsed notes and token estimate. */
  getMemory(id: string): OxeAgentMemoryDetails {
    return this.readMemoryForSlug(this.requireAgent(id).slug)
  }

  /** Appends one sanitized bullet note to `memory/notes.md`. */
  addMemoryNote(id: string, note: string): OxeAgentMemoryDetails {
    const existing = this.requireAgent(id)
    const cleaned = note.replace(/\r?\n+/g, ' ').trim().slice(0, MAX_OXE_AGENT_MEMORY_NOTE_CHARS)
    if (!cleaned) throw new Error('Memory note cannot be empty')

    const current = this.readMemoryForSlug(existing.slug)
    if (current.notes.length >= MAX_OXE_AGENT_MEMORY_NOTES) {
      throw new Error(`Maximum memory notes limit reached (${MAX_OXE_AGENT_MEMORY_NOTES})`)
    }

    const prefix = current.rawNotes.length > 0 && !current.rawNotes.endsWith('\n') ? `${current.rawNotes}\n` : current.rawNotes
    this.touchUpdatedAt(existing.slug, [[[existing.slug, 'memory', 'notes.md'], `${prefix}- ${cleaned}\n`]])
    return this.readMemoryForSlug(existing.slug)
  }

  /** Removes the bullet note at `index` from `memory/notes.md`, preserving non-bullet lines. */
  removeMemoryNote(id: string, index: number): OxeAgentMemoryDetails {
    const existing = this.requireAgent(id)
    const current = this.readMemoryForSlug(existing.slug)
    if (!Number.isInteger(index) || index < 0 || index >= current.notes.length) return current

    let bulletIndex = 0
    let removed = false
    const kept = current.rawNotes.split(/\r?\n/).filter(line => {
      if (!removed && BULLET_LINE_PATTERN.test(line)) {
        const isTarget = bulletIndex === index
        bulletIndex += 1
        if (isTarget) {
          removed = true
          return false
        }
      }
      return true
    })

    const nextRaw = kept.join('\n').replace(/\n+$/, '')
    this.touchUpdatedAt(existing.slug, [[[existing.slug, 'memory', 'notes.md'], nextRaw ? `${nextRaw}\n` : '']])
    return this.readMemoryForSlug(existing.slug)
  }

  /** Replaces `memory/notes.md` and/or `memory/about-you.md` within the 64 KiB file bound. */
  saveMemory(id: string, input: OxeAgentMemorySaveInput): OxeAgentMemoryDetails {
    const existing = this.requireAgent(id)
    const writes: AgentWrite[] = []
    if (input.rawNotes !== undefined) writes.push([[existing.slug, 'memory', 'notes.md'], input.rawNotes])
    if (input.aboutYou !== undefined) writes.push([[existing.slug, 'memory', 'about-you.md'], input.aboutYou])
    if (writes.length) this.touchUpdatedAt(existing.slug, writes)
    return this.readMemoryForSlug(existing.slug)
  }

  /** Lists all valid skills stored under `skills/<skill-slug>/SKILL.md` for this agent. */
  listSkills(id: string): OxeAgentSkillDetail[] {
    return this.readSkillsForSlug(this.requireAgent(id).slug)
  }

  /** Creates or updates `skills/<skill-slug>/SKILL.md` for this agent. */
  saveSkill(id: string, input: OxeAgentSkillSaveInput): OxeAgentSkillDetail {
    const existing = this.requireAgent(id)
    const name = normalizeOptionalString(input.name, 100)
    if (!name) throw new Error('Skill name is required')

    let skillSlug: string
    if (input.slug !== undefined && input.slug.trim() !== '') {
      const candidate = input.slug.trim()
      if (!isValidOxeAgentSlug(candidate)) throw new Error(`Invalid skill slug: ${input.slug}`)
      skillSlug = candidate
    } else {
      skillSlug = slugifyOxeAgentName(name, 'skill')
      if (existsSync(join(existing.homePath, 'skills', skillSlug))) throw new Error('Skill already exists. Edit it by slug.')
    }

    const currentSkills = this.readSkillsForSlug(existing.slug)
    if (!currentSkills.some(skill => skill.slug === skillSlug) && currentSkills.length >= MAX_OXE_AGENT_SKILLS) {
      throw new Error(`Maximum skills limit reached (${MAX_OXE_AGENT_SKILLS})`)
    }

    const description = normalizeOptionalString(input.description, 300) ?? ''
    const body = typeof input.body === 'string' ? input.body.trim() : ''
    const enabled = input.enabled !== false

    this.touchUpdatedAt(existing.slug, [[
      [existing.slug, 'skills', skillSlug, 'SKILL.md'],
      serializeSkillMarkdown({ name, description, body, enabled })
    ]], input.expectedRevision)

    return { id: skillSlug, slug: skillSlug, name, description, enabled, source: 'custom', body, relativePath: `skills/${skillSlug}/SKILL.md` }
  }

  /** Safely deletes `skills/<skill-slug>/` strictly inside this agent's skills directory. */
  deleteSkill(id: string, slug: string): boolean {
    const existing = this.get(id)
    if (!existing || !isValidOxeAgentSlug(slug)) return false

    const skillsDir = resolveContainedExistingPath(this.rootDir, [existing.slug, 'skills'])
    const skillDir = resolveContainedExistingPath(this.rootDir, [existing.slug, 'skills', slug])
    if (!skillsDir || !skillDir || skillDir === skillsDir || resolve(skillDir, '..') !== skillsDir) return false

    try {
      const linkStat = lstatSync(skillDir)
      if (linkStat.isSymbolicLink() || !linkStat.isDirectory()) return false
      const staged = join(skillsDir, '.deleting-' + randomUUID())
      renameSync(skillDir, staged)
      try {
        this.touchUpdatedAt(existing.slug)
      } catch (error) {
        renameSync(staged, skillDir)
        throw error
      }
      try { rmSync(staged, { recursive: true, force: true }) } catch { /* Already removed from the catalog. */ }
      return true
    } catch {
      return false
    }
  }

  /**
   * Builds bounded prompt context combining `BRIEF.md`, `memory/about-you.md`,
   * `memory/notes.md`, and active `skills/<slug>/SKILL.md` entries within
   * `MAX_CUSTOM_AGENT_INSTRUCTIONS_CHARS`.
   */
  buildAgentPromptContext(id: string): string {
    const agent = this.get(id)
    return agent ? formatAgentPrompt(agent) : ''
  }

  private requireAgent(idOrSlug: string): OxePersonalAgentRecord {
    const found = this.get(idOrSlug)
    if (!found) throw new Error(`Personal agent not found: ${idOrSlug}`)
    return found
  }

  private allocateSlug(name: string, explicitSlug?: string): string {
    if (explicitSlug !== undefined) {
      const candidate = explicitSlug.trim()
      if (!isValidOxeAgentSlug(candidate)) throw new Error(`Invalid personal agent slug: ${explicitSlug}`)
      if (existsSync(join(this.rootDir, candidate))) throw new Error(`Personal agent slug already exists: ${candidate}`)
      return candidate
    }

    const base = slugifyOxeAgentName(name, 'agent')
    if (!existsSync(join(this.rootDir, base))) return base
    for (let suffix = 2; suffix <= MAX_PERSONAL_AGENTS + 50; suffix += 1) {
      const tail = `-${suffix}`
      const stem = base.slice(0, 60 - tail.length).replace(/-+$/g, '') || 'agent'
      const candidate = `${stem}${tail}`
      if (isValidOxeAgentSlug(candidate) && !existsSync(join(this.rootDir, candidate))) return candidate
    }
    throw new Error(`Unable to allocate unique slug for personal agent: ${name}`)
  }

  private readStoredAgentJson(slug: string, canonicalRoot?: string): StoredAgentJson | null {
    const file = readBoundedFile(this.rootDir, [slug, 'agent.json'], canonicalRoot)
    if (!file) return null

    let parsed: unknown
    try { parsed = JSON.parse(file.content) } catch { return null }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null

    const data = parsed as Record<string, unknown>
    if (typeof data.slug === 'string' && data.slug.trim() !== slug) return null

    const createdAt = normalizeIsoTimestamp(data.createdAt, file.mtimeIso)
    const updatedAt = normalizeIsoTimestamp(data.updatedAt, createdAt)
    const workspaceIds = normalizeWorkspaceIds(data.workspaceIds)

    const defaultWorkspaceId = normalizeOptionalString(data.defaultWorkspaceId, 120) ?? workspaceIds?.[0]
    const workspaceScope = resolveAgentWorkspaceScope(
      typeof data.workspaceScope === 'string' ? data.workspaceScope : undefined,
      defaultWorkspaceId
    )
    return buildStoredAgentJson({
      id: normalizeOptionalString(data.id, 120) ?? slug,
      slug,
      name: normalizeOptionalString(data.name, 80) ?? slug,
      role: normalizeOptionalString(data.role, 160),
      face: normalizeFace(data.face && typeof data.face === 'object' ? (data.face as Partial<AgentFaceConfig>) : undefined),
      provider: normalizeOptionalString(data.provider, 64),
      accountId: normalizeOptionalString(data.accountId, 120),
      model: normalizeOptionalString(data.model, 200),
      mode: normalizeMode(data.mode),
      workspaceScope,
      defaultWorkspaceId: workspaceScope === 'fixed' ? defaultWorkspaceId : undefined,
      workspaceIds,
      pinned: typeof data.pinned === 'boolean' ? data.pinned : undefined,
      archived: typeof data.archived === 'boolean' ? data.archived : undefined,
      createdAt,
      updatedAt,
      lastUsedAt: data.lastUsedAt === null
        ? null
        : typeof data.lastUsedAt === 'string'
          ? normalizeIsoTimestamp(data.lastUsedAt, updatedAt)
          : undefined
    })
  }

  private readMemoryForSlug(slug: string, canonicalRoot?: string): OxeAgentMemoryDetails {
    const notesFile = readBoundedFile(this.rootDir, [slug, 'memory', 'notes.md'], canonicalRoot)
    const aboutFile = readBoundedFile(this.rootDir, [slug, 'memory', 'about-you.md'], canonicalRoot)
    const rawNotes = notesFile?.content ?? ''
    const aboutYou = aboutFile?.content ?? ''
    const notes = parseMemoryNotes(rawNotes)
    const estimatedTokens = Math.ceil((rawNotes.length + aboutYou.length) / 4)

    let updatedAt: string | null = notesFile && rawNotes.trim() ? notesFile.mtimeIso : null
    if (aboutFile && aboutYou.trim() && (!updatedAt || Date.parse(aboutFile.mtimeIso) > Date.parse(updatedAt))) {
      updatedAt = aboutFile.mtimeIso
    }

    return {
      summary: aboutYou.trim(),
      facts: notes,
      updatedAt,
      entryCount: notes.length,
      notes,
      aboutYou,
      rawNotes,
      estimatedTokens,
      maxTokens: MAX_OXE_AGENT_MEMORY_TOKENS
    }
  }

  private readSkillsForSlug(slug: string, canonicalRoot?: string): OxeAgentSkillDetail[] {
    const skillsDir = resolveContainedExistingPath(this.rootDir, [slug, 'skills'], canonicalRoot)
    if (!skillsDir) return []

    let entries: string[]
    try { entries = readdirSync(skillsDir).sort((a, b) => a.localeCompare(b)) } catch { return [] }

    const skills: OxeAgentSkillDetail[] = []
    for (const entry of entries) {
      if (skills.length >= MAX_OXE_AGENT_SKILLS) break
      if (!isValidOxeAgentSlug(entry)) continue
      const skillDir = resolveContainedExistingPath(this.rootDir, [slug, 'skills', entry], canonicalRoot)
      if (!skillDir) continue
      try { if (!statSync(skillDir).isDirectory()) continue } catch { continue }
      const skillFile = readBoundedFile(this.rootDir, [slug, 'skills', entry, 'SKILL.md'], canonicalRoot)
      const parsed = skillFile ? parseSkillMarkdown(entry, skillFile.content) : null
      if (parsed) skills.push(parsed)
    }
    return skills
  }

  private loadBySlug(slug: string, getCanonicalRoot?: () => string | null): OxePersonalAgentRecord | null {
    const cache = this.getCache()
    const cached = cache.bySlug.get(slug)
    if (cached && computeAgentStamp(cached.record.homePath, cached.record.skills.map(s => s.slug)) === cached.stamp) {
      return structuredClone(cached.record)
    }
    const canonicalRoot = getCanonicalRoot ? getCanonicalRoot() : (existsSync(this.rootDir) ? safeRealpath(resolve(this.rootDir)) : null)
    const agentDir = canonicalRoot ? resolveContainedExistingPath(this.rootDir, [slug], canonicalRoot) : null
    const missing = (): null => {
      if (cached) this.invalidateCache(slug)
      return null
    }
    if (!canonicalRoot || !agentDir) return missing()
    try { if (!statSync(agentDir).isDirectory()) return missing() } catch { return missing() }
    const stored = this.readStoredAgentJson(slug, canonicalRoot)
    if (!stored) return missing()

    const brief = readBoundedFile(this.rootDir, [slug, 'BRIEF.md'], canonicalRoot)?.content.trim() ?? ''
    const memory = this.readMemoryForSlug(slug, canonicalRoot)
    const skills = this.readSkillsForSlug(slug, canonicalRoot)
    const record: OxePersonalAgentRecord = {
      ...stored, homePath: agentDir, role: stored.role ?? '', instructions: brief, brief, skills, memory,
      memoryCount: memory.notes.length, skillsCount: skills.length
    }
    cache.bySlug.set(slug, { record, stamp: computeAgentStamp(agentDir, skills.map(s => s.slug)) })
    cache.idToSlug.set(record.id, slug)
    return structuredClone(record)
  }

  private touchUpdatedAt(slug: string, writes: AgentWrite[] = [], expected?: AgentRevision): void {
    const stored = this.readStoredAgentJson(slug)
    if (!stored) throw new Error('Personal agent metadata is unreadable')
    stored.updatedAt = nextAgentTimestamp(stored, expected)
    writes.push([[slug, 'agent.json'], `${JSON.stringify(stored, null, 2)}\n`])
    writeAgentFiles(agentFileIO, writes, segments => boundedTarget(this.rootDir, segments))
    this.invalidateCache(slug)
  }
}
