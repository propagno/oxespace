/**
 * B7.4 · Policy files apply only in a version the person accepted.
 *
 * What is gated is a security projection of each file, never its text: a policy layer's rules in order (`policy.json`),
 * and the tool group modes of the project's `oxe.yaml`; `absent` and `invalid` are projections too, so deleting or
 * breaking a file is a change like any other. The accepted projection of each (subject, file) is kept in the database
 * (`accepted_project_config`, keyed like RepoHookTrust: `trustKey` of the repository folder). Readers get it through
 * `PolicyStore.load` and `effectiveToolConfig`; a file that differs is not applied until it is accepted:
 * - the app's own writes (Settings › Tools) record what they wrote, with an intent before the rename, so they apply directly;
 * - a change that only tightens applies at once (the syntactic rule in policy-change.ts), with a notice;
 * - a mixed policy change that splits exactly applies its stricter part at once and asks about the rest;
 * - anything else becomes a `policyChange` request in the approval center; the person's Deny marks that content rejected.
 *
 * This module is on the hot path (every `tools/call` reads the policy): a read costs a `stat` and map lookups. The
 * comparison, the classifier and the request are in policy-change.ts, loaded only when a file differs. There is no
 * watcher: a rule takes effect only when it is read, and every read checks.
 */
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { closeSync, lstatSync, openSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import type { AppDatabase } from '../../db'
import type { MainMessage } from '../../../../shared/messages'
import type { PolicyChangeFile, PolicyChangeStatus, PolicyLayer, PolicyRule } from '../../../../shared/policy'
import type { ApprovalRequest } from '../../../../shared/types/approvals'
import { CONFIGURABLE_MCP_TOOL_GROUPS, type ConfigurableMcpToolGroup, type McpToolGroupMode } from '../../../../shared/types/mcp-tools'
import type { ApprovalDraft, ApprovalOutcome } from '../approvals/approval-center'
import { recordIncident } from '../diagnostics/incident-sink'
import { canonicalPath, checkoutOf, gitCommonDir } from '../git-common-dir'
import { MainRefusal } from '../main-refusal'
import { execGit, execGitSync } from '../../utils/safe-git'
import { getActivePtyDaemonClient } from '../terminal/daemon-pty-module'
import { trustKey } from '../repo-config/trust'
import { MAX_POLICY_BYTES, parsePolicyProjection } from './projections'
import { parseModesProjection } from './tool-config'

/** `invalid` may say why (`tooLarge`, the parser's `problem`); neither is part of its hash. */
export type Projection<T> = { state: 'absent' } | { state: 'invalid'; tooLarge?: boolean; problem?: string } | { state: 'value'; value: T }
export type PolicyValue = { rules: PolicyRule[]; organization?: string }
export type ModesValue = Record<ConfigurableMcpToolGroup, { mode: McpToolGroupMode; source: 'default' | 'project' }>
export type PolicyProjection = Projection<PolicyValue>
export type ModesProjection = Projection<ModesValue>
export type AnyProjection = PolicyProjection | ModesProjection

export interface Subject {
  /** `<key>\0<file>`: one accepted version, one pending change and one open request at most per id. */
  id: string
  /** `project:<trustKey>`, `user` or `managed`. */
  key: string
  file: PolicyChangeFile
  layer: PolicyLayer
  root: string | null
  path: string
}

export type AcceptedVia = 'app-write' | 'person-confirmed' | 'narrowed' | 'baseline-default' | 'inherited'

interface Row { hash: string; json: string; intent: string | null; rejected: string | null; via: AcceptedVia }

/** What the classifier found (policy-change.ts). */
export interface ChangeVerdict { applies: boolean; widen: number; tighten: number }

/** How a change is shown: what already applies of it, and where its baseline came from. */
export interface ChangeContext {
  /** The accepted version before this change's stricter part applied (a partial change); else the base itself. */
  shownBase: AnyProjection
  /** Rule keys of the stricter part put in force at once (`policy-change.ts` `ruleKey`). */
  applied: string[]
  /** A mixed change that cannot be split exactly: nothing of it applies early. */
  notSplit: boolean
  /** The baseline is the primary checkout's accepted version (this worktree has none of its own). */
  inheritedFrom: string | null
  liveSessions: number
  /** First sight: OXESpace reads this file for the first time. */
  firstSight: boolean
  /** First sight: restrictions a reference holds and the file does not. */
  missing: string[]
}

interface Pending {
  subject: Subject
  baseHash: string
  baseJson: string
  newHash: string
  newJson: string
  /** No accepted row and nothing inherited: the baseline is the app's defaults. */
  firstSight: boolean
  /** First sight: restrictions a reference (HEAD, the primary) holds and the file does not (see firstSightFloor). */
  missing: string[]
  inheritedFrom: string | null
  rejected: boolean
  /** A request ended without the person (expired, cancelled, refused): asked again at the next review point only. */
  deferred: boolean
  /** "Review again": asked even when rejected or deferred. */
  forced: boolean
  verdict?: ChangeVerdict
  shownBaseJson?: string
  applied: string[]
  notSplit: boolean
  timer?: ReturnType<typeof setTimeout>
  checking?: Promise<void>
}

/** The one request per (subject, file); a newer change re-issues it rather than stacking another. */
interface OpenRequest { controller: AbortController; requestId?: string; baseHash: string; newHash: string; newJson: string }

export interface AcceptedConfigDeps {
  db: AppDatabase
  /** The approval center's `ask`; without it a change stays pending (the accepted rules apply). */
  ask?: (draft: ApprovalDraft, signal: AbortSignal, onAsked: (request: ApprovalRequest) => void) => Promise<ApprovalOutcome>
  /** The approval center's `reissue`: the same request, the next generation. */
  reissue?: (requestId: string, draft: ApprovalDraft) => ApprovalRequest | null
  /** Live agent executions whose folder is inside this root, for the request's note. */
  liveSessions?: (root: string) => number
  /** A notice for the window (the tightening that applied, the result of an answer). */
  notify?: (subject: Subject, message: MainMessage) => void
  /** Reads a gated file's text for the request (bounded); null when it is gone. */
  readText?: (path: string, max: number) => string | null
  /** Whether the managed file is out of the user's reach (only then it is not gated). A promise is awaited off the read path. */
  managedProtected?: (path: string) => boolean | Promise<boolean>
  /** Quiet period before a change is compared and asked (coalesces a file rewritten in a loop). */
  quietMs?: number
  /** At most one new request or re-issue per (subject, file) in this long. */
  reissueMs?: number
  now?: () => number
}

/** JSON with object keys sorted; arrays keep their order, which is semantic for rules. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/**
 * The hash of the power a projection grants: for a policy, its rules (resources compared without case, as they match),
 * not `organization`, which only names the policy; for oxe.yaml, each group's mode, not whether the file named it, so the
 * list form and the map form are the same projection. Why a file is invalid is not part of it.
 */
export function projectionHash(file: PolicyChangeFile, projection: AnyProjection): string {
  // Too large is its own projection (HML L): a Deny of an invalid file does not hide a too large one, and back.
  let power: unknown = projection.state === 'invalid' && projection.tooLarge ? { state: 'invalid', tooLarge: true } : { state: projection.state }
  if (projection.state === 'value' && file === 'policy') {
    power = { state: 'value', rules: (projection.value as PolicyValue).rules.map(rule => ({ ...rule, resource: rule.resource.toLowerCase() })) }
  } else if (projection.state === 'value') {
    power = { state: 'value', modes: Object.fromEntries(Object.entries(projection.value as ModesValue).map(([group, entry]) => [group, entry.mode])) }
  }
  return createHash('sha256').update(canonicalJson(power)).digest('hex')
}

export function defaultModes(): ModesValue {
  return Object.fromEntries(CONFIGURABLE_MCP_TOOL_GROUPS.map(group => [group, { mode: 'on-demand', source: 'default' }])) as ModesValue
}

/** Stored snapshots can predate a group (e.g. Factory in 1.6.32). Use the same
 * on-demand floor as policy comparison until review, never the unaccepted file.
 * Keep the original JSON and hash intact for pending decisions and CAS. */
function readAcceptedProjection(file: PolicyChangeFile, json: string): AnyProjection {
  const stored = JSON.parse(json) as AnyProjection
  if (file !== 'oxe.yaml' || stored.state !== 'value') return stored
  const modes = stored.value as ModesValue
  if (CONFIGURABLE_MCP_TOOL_GROUPS.every(group => Object.hasOwn(modes, group))) return stored
  return { state: 'value', value: { ...defaultModes(), ...modes } }
}

/** The app's defaults, the baseline of a file never accepted: no policy rules; every group on demand. */
export function defaultProjection(file: PolicyChangeFile): AnyProjection {
  return file === 'policy' ? { state: 'absent' } : { state: 'value', value: defaultModes() }
}

const RANK: Record<McpToolGroupMode, number> = { off: 0, 'on-demand': 1, always: 2 }

/** A rule as policy-change.ts keys it (resources without case). */
const ruleKey = (rule: PolicyRule): string => `${rule.effect}\0${rule.action}\0${rule.resource.toLowerCase()}`

/**
 * What applies while a first-seen file is compared with the defaults (milliseconds, until policy-change.ts loads): never
 * more than either side. A policy keeps only its denies; each group takes the lower of its mode and on demand.
 */
function firstSightInterim(file: PolicyChangeFile, current: AnyProjection): AnyProjection {
  if (file === 'policy') {
    if (current.state !== 'value') return { state: 'absent' }
    const value = current.value as PolicyValue
    return { state: 'value', value: { ...value, rules: value.rules.filter(rule => rule.effect === 'deny') } }
  }
  const modes = defaultModes()
  if (current.state === 'value') {
    for (const group of CONFIGURABLE_MCP_TOOL_GROUPS) {
      const entry = (current.value as ModesValue)[group]
      if (entry && RANK[entry.mode] < RANK[modes[group].mode]) modes[group] = entry
    }
  }
  return { state: 'value', value: modes }
}

/** The file as the request and notices name it, relative to the project. */
export const fileLabel = (subject: Pick<Subject, 'file' | 'layer' | 'path'>): string =>
  subject.file === 'oxe.yaml' ? 'oxe.yaml' : subject.layer === 'project' ? '.oxespace/policy.json' : basename(subject.path)

/** Owners a managed policy may have on Windows: SYSTEM, Administrators, TrustedInstaller (SIDs, so any display language works). */
const TRUSTED_OWNER_SIDS = new Set(['S-1-5-18', 'S-1-5-32-544', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'])

/** Windows PowerShell by its full path: never one found on PATH or in the project. */
const powershell = (): string => join(process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

/**
 * Reads the owner SIDs of the paths in OXESPACE_ACL_PATHS (file|folder) through .NET, not Get-Acl, which would load a
 * module from the user's own module path. The paths are never part of the command text (review N1).
 */
export const OWNER_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$p = $env:OXESPACE_ACL_PATHS.Split('|')",
  '$t = [System.Security.Principal.SecurityIdentifier]',
  '[System.IO.File]::GetAccessControl($p[0]).GetOwner($t).Value',
  '[System.IO.Directory]::GetAccessControl($p[1]).GetOwner($t).Value'
].join('; ')

export type RunFile = (file: string, args: string[], options: { env: NodeJS.ProcessEnv; timeout: number; windowsHide: boolean }) => Promise<{ stdout: string }>

/** The owner SIDs of the managed file and its folder on Windows, in one process; null where they cannot be read. */
export async function windowsOwnerSids(file: string, folder: string, run: RunFile = promisify(execFile) as unknown as RunFile): Promise<[string | null, string | null]> {
  // `|` separates the two paths; Windows paths cannot hold it, so one that does is not read at all.
  if (file.includes('|') || folder.includes('|')) return [null, null]
  try {
    const { stdout } = await run(powershell(), ['-NoProfile', '-NonInteractive', '-Command', OWNER_SCRIPT],
      { env: { ...process.env, OXESPACE_ACL_PATHS: `${file}|${folder}` }, timeout: 5_000, windowsHide: true })
    const [owner, folderOwner] = String(stdout).split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    return [owner ?? null, folderOwner ?? null]
  } catch {
    return [null, null]
  }
}

/** What the managed probe reads; tests pass stand-ins. */
export interface ManagedProbeIo {
  /** Whether this user can open the file to write, or create a file beside it. */
  writable(path: string): boolean
  owners(file: string, folder: string): Promise<[string | null, string | null]>
}

const denied = (error: unknown) => ['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException)?.code ?? '')

/** Opening the file `r+` or creating a probe file (`wx`, removed at once) in its folder; any doubt counts as writable. */
function probeWritable(path: string): boolean {
  try { closeSync(openSync(path, 'r+')); return true } catch (error) { if (!denied(error)) return true }
  const probe = join(dirname(path), `.oxespace-probe-${randomUUID()}`)
  try {
    closeSync(openSync(probe, 'wx'))
    try { unlinkSync(probe) } catch { /* left behind: an empty file of ours */ }
    return true
  } catch (error) { return !denied(error) }
}

/**
 * Whether the managed policy file is out of the user's reach, so an agent running as the user cannot have written it.
 * Linux/macOS: file and folder owned by root with no group or other write bit. Windows: this user cannot write the file
 * or create one in its folder, AND both are owned by SYSTEM, Administrators or TrustedInstaller (a folder a user created
 * is theirs, and its owner can take write back, review M3). Anything else, or any doubt, is not protected.
 */
export async function managedIsProtected(path: string, platform: NodeJS.Platform = process.platform, io: ManagedProbeIo = { writable: probeWritable, owners: windowsOwnerSids }): Promise<boolean> {
  try {
    if (platform !== 'win32') {
      const file = statSync(path)
      const folder = statSync(dirname(path))
      return file.uid === 0 && folder.uid === 0 && (file.mode & 0o022) === 0 && (folder.mode & 0o022) === 0
    }
    if (io.writable(path)) return false
    const owners = await io.owners(path, dirname(path))
    return owners.every(owner => TRUSTED_OWNER_SIDS.has(owner ?? ''))
  } catch {
    return false
  }
}

/**
 * Whether a linked worktree is the one its repository knows (review N3): the same check the file system channels use
 * (git-common-dir `checkoutOf`, SECURITY #510): its .git file names a folder under `<common>/worktrees/`, that folder's
 * `gitdir` names this worktree's .git back, a `.git` that is a link is refused, and no pointer reaches a network share.
 * Anything else is an unknown primary (the strict rule).
 */
function backLinked(root: string, common: string): boolean {
  return checkoutOf(root, common)
}

/**
 * git's arguments to read a committed blob without running anything the repository configures: `cat-file blob` (no
 * textconv, no filters) and the path relative to the subject's own folder (`HEAD:./<rel>`), so a nested project root,
 * used as git's working directory, reads its own file. safe-git adds the rest: no pager, fsmonitor, hooks or transport,
 * no lazy fetch from a promisor remote (SECURITY S4-1), no prompt, and the repository's command keys emptied.
 */
export function committedBlobArgs(rel: string, ref = 'HEAD'): string[] {
  return ['cat-file', 'blob', `${ref}:./${rel}`]
}

const MAX_COMMITTED_CACHE = 128
const committedTextCache = new Map<string, string | null>()

function setCommittedCache(key: string, value: string | null): void {
  if (committedTextCache.size >= MAX_COMMITTED_CACHE) {
    const oldest = committedTextCache.keys().next().value
    if (oldest !== undefined) committedTextCache.delete(oldest)
  }
  committedTextCache.set(key, value)
}

function statKeyOf(path: string): string {
  try {
    const st = lstatSync(path)
    return st.isFile() ? `${st.mtimeMs}:${st.size}:${st.ctimeMs}` : '0'
  } catch { return '0' }
}

/** Walks up from `root` using lstat only to find an enclosing `.git` entry; null when not in a git repo. */
function findGitDirUpward(root: string): { gitTop: string; dotGit: string; isDir: boolean; isLink: boolean } | null {
  if (!root || /^[\\/]{2}/.test(root)) return null
  let dir = resolve(root)
  for (let depth = 0; depth < 64; depth++) {
    const dotGit = join(dir, '.git')
    try {
      const st = lstatSync(dotGit)
      return { gitTop: dir, dotGit, isDir: st.isDirectory(), isLink: st.isSymbolicLink() }
    } catch { /* not at this level */ }
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
  return null
}

/** Lightweight HEAD stamp for caching `committedText`; null when `.git` is a link or unreadable. */
function committedHeadStamp(found: { gitTop: string; dotGit: string; isDir: boolean; isLink: boolean }): string | null {
  if (found.isLink) return null
  try {
    let gitDir = found.dotGit
    if (!found.isDir) {
      const st = lstatSync(found.dotGit)
      if (!st.isFile() || st.size > 4096) return null
      const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(found.dotGit, 'utf8'))
      const target = match?.[1]?.trim()
      if (!target || /^[\\/]{2}/.test(target)) return null
      gitDir = resolve(found.gitTop, target)
    }
    let commonDir = gitDir
    try {
      const cm = lstatSync(join(gitDir, 'commondir'))
      if (cm.isFile() && cm.size <= 4096) {
        const named = readFileSync(join(gitDir, 'commondir'), 'utf8').trim()
        if (named && !/^[\\/]{2}/.test(named)) commonDir = resolve(gitDir, named)
      }
    } catch { /* not a linked worktree */ }
    const headPath = join(gitDir, 'HEAD')
    const headStat = lstatSync(headPath)
    if (!headStat.isFile() || headStat.size > 512) return null
    const head = readFileSync(headPath, 'utf8').trim()
    if (!head) return null
    if (head.startsWith('ref:')) {
      const refRel = head.slice(4).trim()
      if (!refRel || refRel.includes('..') || refRel.includes('\\') || refRel.startsWith('/')) return null
      return `${head}|${statKeyOf(join(gitDir, refRel))}|${statKeyOf(join(commonDir, refRel))}|${statKeyOf(join(commonDir, 'packed-refs'))}`
    }
    return head
  } catch { return null }
}

/**
 * The text of `rel` committed at HEAD under `root`, or null (no repository, no HEAD, not committed, or any failure).
 * Strictly synchronous because B7.4 first-sight enforcement (PolicyStore.load / effectiveToolConfig) must apply
 * committed denies on Read 0; uses a non-git fast-path and a HEAD-aware cache to avoid redundant sync git spawns.
 */
export function committedText(root: string, rel: string): string | null {
  const found = findGitDirUpward(root)
  if (!found) return null
  const stamp = committedHeadStamp(found)
  const cacheKey = stamp ? `${resolve(root)}\0${rel}\0${stamp}` : null
  if (cacheKey && committedTextCache.has(cacheKey)) return committedTextCache.get(cacheKey) ?? null
  let result: string | null
  try {
    result = execGitSync(root, committedBlobArgs(rel), { timeout: 3_000, maxBuffer: MAX_POLICY_BYTES + 1 })
  } catch {
    result = null
  }
  if (cacheKey) setCommittedCache(cacheKey, result)
  return result
}

/**
 * Async warm-up for `committedText`: reads the HEAD blob via the Rust daemon's `gitShowBlob()` (with async `execGit`
 * fallback) and populates the HEAD-aware cache so subsequent synchronous policy reads do zero sync git spawns.
 */
export async function prefetchCommittedText(root: string, rel: string): Promise<string | null> {
  const found = findGitDirUpward(root)
  if (!found) return null
  const stamp = committedHeadStamp(found)
  const cacheKey = stamp ? `${resolve(root)}\0${rel}\0${stamp}` : null
  if (cacheKey && committedTextCache.has(cacheKey)) return committedTextCache.get(cacheKey) ?? null
  let result: string | null = null
  let resolvedViaDaemon = false
  if (resolve(root) === found.gitTop) {
    const daemon = getActivePtyDaemonClient()
    if (daemon) {
      try {
        const shown = await daemon.gitShowBlob(root, 'HEAD', rel)
        if (shown.missing) { result = null; resolvedViaDaemon = true }
        else if (!shown.binary && !shown.truncated && shown.size <= MAX_POLICY_BYTES) { result = shown.content; resolvedViaDaemon = true }
      } catch { /* fall back to async safe-git */ }
    }
  }
  if (!resolvedViaDaemon) {
    try {
      result = (await execGit(root, committedBlobArgs(rel), { timeout: 3_000, maxBuffer: MAX_POLICY_BYTES + 1 })).stdout
    } catch {
      // A failed speculative read must not suppress the authoritative synchronous check.
      return null
    }
  }
  if (cacheKey && result !== null && committedHeadStamp(found) === stamp) setCommittedCache(cacheKey, result)
  return result
}

/**
 * R1 + R2: the restrictive part of a first-seen file and its references (HEAD, the primary). Policy: the union of the
 * denies (order does not matter in a deny-only list). oxe.yaml: each group at the lowest of its modes, never above on
 * demand. `missing` keys the restrictions a reference holds and the file does not (`deny\0action\0resource`, `off\0group`).
 */
export function firstSightFloorOf(file: PolicyChangeFile, current: AnyProjection, others: AnyProjection[]): { floor: AnyProjection; missing: string[] } {
  const references = [current, ...others]
  if (file === 'policy') {
    const denies = new Map<string, PolicyRule>()
    const own = new Set<string>()
    references.forEach((reference, index) => {
      if (reference.state !== 'value') return
      for (const rule of (reference.value as PolicyValue).rules) {
        if (rule.effect !== 'deny') continue
        const key = ruleKey(rule)
        if (index === 0) own.add(key)
        if (!denies.has(key)) denies.set(key, rule)
      }
    })
    const organization = current.state === 'value' ? (current.value as PolicyValue).organization : undefined
    const floor: AnyProjection = denies.size ? { state: 'value', value: { rules: [...denies.values()], ...(organization ? { organization } : {}) } } : { state: 'absent' }
    return { floor, missing: [...denies.keys()].filter(key => !own.has(key)) }
  }
  const modes = defaultModes()
  const missing: string[] = []
  for (const group of CONFIGURABLE_MCP_TOOL_GROUPS) {
    references.forEach((reference, index) => {
      const entry = reference.state === 'value' ? (reference.value as ModesValue)[group] : undefined
      if (entry && RANK[entry.mode] < RANK[modes[group].mode]) modes[group] = entry
      if (index > 0 && entry?.mode === 'off' && !(current.state === 'value' && (current.value as ModesValue)[group]?.mode === 'off')) missing.push(`off\0${group}`)
    })
  }
  return { floor: { state: 'value', value: modes }, missing: [...new Set(missing)] }
}

export class AcceptedConfig {
  /** Moves whenever an accepted version changes, so readers' caches are dropped. */
  version = 0
  private rows: Map<string, Row> | null = null
  private readonly staleIntents = new Set<string>()
  private readonly pending = new Map<string, Pending>()
  private readonly open = new Map<string, OpenRequest>()
  private readonly keys = new Map<string, string>()
  private readonly primaries = new Map<string, { key: string; root: string } | 'unknown' | null>()
  private readonly running = new Set<Promise<unknown>>()
  /** When each (subject, file) was last asked or re-issued. */
  private readonly lastAsked = new Map<string, number>()
  /** Projects (subject keys) told once, in this run, that a first-sight review waits. */
  private readonly firstSightNoticed = new Set<string>()
  /** A first-seen subject's references (HEAD, the primary), read once per run. */
  private readonly referenceCache = new Map<string, AnyProjection[]>()
  /** The managed probe's answer per stat key of the managed file, or the check still running. */
  private readonly managedProbes = new Map<string, boolean | Promise<boolean>>()

  constructor(private readonly deps: AcceptedConfigDeps) {}

  /** Warm unseen project references. One successful tree lookup establishes missing
   * paths, even for a project nested in another checkout. The first read checks HEAD again. */
  async prefetchProject(root: string, subjects: Subject[]): Promise<void> {
    const found = findGitDirUpward(root)
    const stamp = found && committedHeadStamp(found)
    if (!found || !stamp) return
    const key = (rel: string) => [resolve(root), rel, stamp].join('\0')
    const paths = subjects.filter(s => s.layer === 'project' && s.root === root && !this.row(s.id))
      .map(s => relative(root, s.path).split(sep).join('/'))
      .filter(rel => !committedTextCache.has(key(rel)))
    if (!paths.length) return
    const tree = await execGit(root, ['ls-tree', '-z', '--name-only', 'HEAD', '--', ...paths], { timeout: 3_000, maxBuffer: 4096 })
    if (tree.configChanged?.length || committedHeadStamp(found) !== stamp) return
    const entries = new Set(tree.stdout.split('\0').filter(Boolean))
    if ([...entries].some(name => !paths.includes(name))) return
    for (const rel of paths) {
      if (!entries.has(rel)) setCommittedCache(key(rel), null)
    }
    await Promise.all([...entries].map(rel => prefetchCommittedText(root, rel)))
  }

  /** Wires the approval center and the window after start-up (registerPolicyIpc). */
  connect(next: Pick<AcceptedConfigDeps, 'ask' | 'reissue' | 'liveSessions' | 'notify' | 'readText'>): void { Object.assign(this.deps, next) }

  subject(file: PolicyChangeFile, layer: PolicyLayer, root: string | null, path: string): Subject {
    const key = layer === 'project' && root ? this.projectKey(root) : layer
    return { id: `${key}\0${file}`, key, file, layer, root: layer === 'project' ? root : null, path }
  }

  /**
   * Whether the managed file (at this stat key) is out of the user's reach. The check runs off the main thread, once per
   * change of the file, and the layer is gated until it answers (review N2); a protected answer then ungates it.
   */
  managedProtected(path: string, key = ''): boolean {
    const id = `${path}\0${key}`
    const known = this.managedProbes.get(id)
    if (typeof known === 'boolean') return known
    if (known) return false
    for (const other of [...this.managedProbes.keys()]) if (other.startsWith(`${path}\0`)) this.managedProbes.delete(other)
    const probe = (this.deps.managedProtected ?? (item => managedIsProtected(item)))(path)
    if (typeof probe === 'boolean') { this.managedProbes.set(id, probe); return probe }
    this.managedProbes.set(id, probe)
    void probe.then(result => {
      if (this.managedProbes.get(id) !== probe) return
      this.managedProbes.set(id, result)
      if (result) { this.drop('managed\0policy'); this.version++ }
    }, () => { if (this.managedProbes.get(id) === probe) this.managedProbes.set(id, false) })
    return false
  }

  /** A managed check still running: its layer's request waits for it, so an admin-owned file is not asked about. */
  private managedChecking(): boolean {
    return [...this.managedProbes.values()].some(value => typeof value !== 'boolean')
  }

  /**
   * The projection that applies for what is on disk now: the current one when it is the accepted version (or the app's
   * own write landing), else the accepted one, while the change is compared and, if it widens, asked.
   */
  resolve<T extends AnyProjection>(subject: Subject, current: T, options: { defer?: boolean } = {}): T {
    const hash = projectionHash(subject.file, current)
    let row = this.row(subject.id)
    if (row?.intent) {
      if (row.intent === hash) this.store(subject.id, { ...row, hash, json: JSON.stringify(current), intent: null, rejected: null, via: 'app-write' })
      else if (this.staleIntents.has(subject.id)) this.store(subject.id, { ...row, intent: null })
      this.staleIntents.delete(subject.id)
      row = this.row(subject.id)
    }
    let base = this.baseline(subject, row)
    // First sight (R1, R2): only the restrictive part of what is seen applies without the person (denies; each group
    // at most on demand, or off), taken from every reference there is: the file, the version committed at HEAD and, for
    // a worktree whose primary has no accepted version yet, the primary's file and HEAD. A reference can only add
    // restrictions, never grant. It is recorded at once, synchronously; anything else in the file is asked.
    let firstSeen: { missing: string[] } | null = null
    if (!row && base.firstSight) {
      const { floor, missing } = this.firstSightFloor(subject, current)
      const floorHash = projectionHash(subject.file, floor)
      if (floorHash !== base.hash) {
        this.store(subject.id, { hash: floorHash, json: JSON.stringify(floor), intent: null, rejected: null, via: 'baseline-default' })
        row = this.row(subject.id)
        base = { ...this.baseline(subject, row), firstSight: true }
      }
      firstSeen = { missing }
    }
    // A worktree keeps its primary's version as its own from the first read, so editing or deleting its .git file
    // later cannot reset it to the defaults or point it at another project (review M4).
    if (!row && base.inheritedFrom) {
      this.store(subject.id, { hash: base.hash, json: base.json, intent: null, rejected: null, via: 'inherited' })
      row = this.row(subject.id)
    }
    if (hash === base.hash) { this.drop(subject.id); return current }
    let entry = this.pending.get(subject.id)
    if (!entry || entry.newHash !== hash || entry.baseHash !== base.hash) {
      if (entry?.timer) clearTimeout(entry.timer)
      // A rewrite while a request waits keeps that request open: the next check re-issues it with the new content.
      entry = { subject, baseHash: base.hash, baseJson: base.json, newHash: hash, newJson: JSON.stringify(current), firstSight: base.firstSight || firstSeen !== null,
        inheritedFrom: base.inheritedFrom, rejected: row?.rejected === hash, deferred: !!options.defer, forced: false, applied: [], notSplit: false,
        missing: firstSeen?.missing ?? entry?.missing ?? [] }
      this.pending.set(subject.id, entry)
      // The all-roots sweep of a tools/call outside a live execution parks the request until that project's own launch
      // or Settings read, so an upgrade never raises one request per registered project at once.
      if (!entry.rejected && !entry.deferred) this.schedule(entry)
      else if (entry.rejected) this.closeOpen(subject.id)
      if (!entry.deferred) this.noticeFirstSight(entry)
    }
    return base.projection as T
  }

  /**
   * R1 + R2: the restrictive part of every reference of a first-seen subject. Policy: the union of the denies (order does
   * not matter in a deny-only list). oxe.yaml: each group at the lowest of its modes, and never above on demand.
   * `missing` keys the restrictions a reference holds and the file does not (`deny\0action\0resource`, `off\0group`).
   */
  private firstSightFloor(subject: Subject, current: AnyProjection): { floor: AnyProjection; missing: string[] } {
    return firstSightFloorOf(subject.file, current, this.references(subject))
  }

  /** The references of a first-seen subject besides its file, read once per run; none for an unresolved worktree. */
  private references(subject: Subject): AnyProjection[] {
    if (subject.layer !== 'project' || !subject.root) return []
    const cached = this.referenceCache.get(subject.id)
    if (cached) return cached
    const found: AnyProjection[] = []
    const primary = this.primary(subject)
    if (primary !== 'unknown') {
      const rel = relative(subject.root, subject.path).split(sep).join('/')
      const head = committedText(subject.root, rel)
      if (head !== null) found.push(this.parseReference(subject, head))
      // A worktree whose primary has no accepted version yet: the primary's file and HEAD restrict it too.
      if (primary && !this.row(`${primary.key}\0${subject.file}`)) {
        const file = join(primary.root, rel)
        let text: string | null = null
        try { if (statSync(file).size <= MAX_POLICY_BYTES) text = readFileSync(file, 'utf8') } catch { /* no file there */ }
        if (text !== null) found.push(this.parseReference(subject, text))
        const primaryHead = committedText(primary.root, rel)
        if (primaryHead !== null) found.push(this.parseReference(subject, primaryHead))
      }
    }
    this.referenceCache.set(subject.id, found)
    return found
  }

  private parseReference(subject: Subject, text: string): AnyProjection {
    return subject.file === 'policy' ? parsePolicyProjection(text, 'project', subject.path).projection : parseModesProjection(text)
  }

  /** The changes of these subjects that are not accepted, for Settings. */
  status(subjects: Subject[]): PolicyChangeStatus[] {
    const result: PolicyChangeStatus[] = []
    for (const subject of subjects) {
      const entry = this.pending.get(subject.id)
      if (!entry) continue
      result.push({ layer: subject.layer, file: subject.file, path: entry.subject.path, state: entry.rejected ? 'rejected' : 'pending',
        baseHash: entry.baseHash, newHash: entry.newHash, ...(entry.firstSight ? { firstSight: true } : {}), ...(entry.verdict ? { widen: entry.verdict.widen, tighten: entry.verdict.tighten } : {}) })
    }
    return result
  }

  /** A launch or a Settings read for these subjects: a change whose request ended unanswered is asked again (once). */
  reviewPoint(subjects: Subject[]): void {
    for (const subject of subjects) {
      const entry = this.pending.get(subject.id)
      if (entry?.deferred && !entry.rejected && !this.open.has(subject.id)) { entry.deferred = false; this.schedule(entry); this.noticeFirstSight(entry) }
    }
  }

  /** Once per project and run, when its first-sight review is asked (never for a parked one): only restrictions apply. */
  private noticeFirstSight(entry: Pending): void {
    if (!entry.firstSight || entry.rejected || this.firstSightNoticed.has(entry.subject.key)) return
    this.firstSightNoticed.add(entry.subject.key)
    this.deps.notify?.(entry.subject, { code: 'policy.firstSight.enforced', params: {} })
  }

  /** "Review again" from Settings: asks about this exact change even if the person kept it out before. */
  review(subject: Subject, baseHash: string, newHash: string): void {
    const entry = this.pending.get(subject.id)
    if (!entry || entry.baseHash !== baseHash || entry.newHash !== newHash) throw new MainRefusal('policy.change.notPending', {})
    entry.forced = true
    entry.deferred = false
    if (!this.open.has(subject.id)) this.schedule(entry, 0)
  }

  /**
   * Accept, from Settings: records the compared content as accepted, only while the accepted version is still the one
   * it was compared with (a compare-and-set in the database). Never re-reads the file. An open request for it closes.
   */
  accept(subject: Subject, baseHash: string, newHash: string): void {
    const entry = this.pending.get(subject.id)
    if (!entry || entry.newHash !== newHash || entry.baseHash !== baseHash) throw new MainRefusal('policy.change.notPending', {})
    const next = JSON.parse(entry.newJson) as AnyProjection
    // An invalid or too large file is Deny only (DESIGN #359): it cannot be accepted as it is.
    if (next.state === 'invalid') throw new MainRefusal('policy.change.notApplicable', {})
    if (!this.compareAndSet(subject, baseHash, newHash, entry.newJson, 'person-confirmed')) {
      this.drop(subject.id)
      this.version++
      throw new MainRefusal('policy.change.baseChanged', {})
    }
  }

  /**
   * For an app writer about to change a gated file (Settings › Tools): refuses with `policy.change.pending` unless what
   * it read is the accepted version, and no other gated file of the project waits for an answer, so a pending change is
   * never written through (and recorded as the person's) by an unrelated click.
   */
  async assertAccepted(subject: Subject, read: AnyProjection): Promise<void> {
    this.resolve(subject, read)
    // Every change of this project that would block the write is compared now and, if it waits, asked (or asked again),
    // so a refusal always has a request to answer (HML M-1).
    for (const entry of [...this.pending.values()].filter(item => item.subject.key === subject.key)) {
      if (entry.subject.id !== subject.id && entry.rejected) continue
      if (entry.rejected || entry.deferred) { entry.forced = true; entry.deferred = false }
      if (entry.timer) { clearTimeout(entry.timer); entry.timer = undefined }
      this.check(entry)
      await entry.checking
    }
    if (projectionHash(subject.file, read) !== this.baseline(subject, this.row(subject.id)).hash) throw new MainRefusal('policy.change.pending', {})
    for (const other of this.pending.values()) {
      if (other.subject.key === subject.key && other.subject.id !== subject.id && !other.rejected) throw new MainRefusal('policy.change.pending', {})
    }
  }

  /** Before the rename of an app write: what is about to land is recorded, so a read in between promotes it silently. */
  markIntent(subject: Subject, next: AnyProjection): string {
    const hash = projectionHash(subject.file, next)
    const row = this.row(subject.id) ?? this.baselineRow(subject)
    this.store(subject.id, { ...row, intent: hash })
    return hash
  }

  /** After the rename: the written content is the accepted version (unless a read promoted it already). */
  commitIntent(subject: Subject, hash: string, next: AnyProjection): void {
    const row = this.row(subject.id)
    if (row?.intent === hash) this.store(subject.id, { ...row, hash, json: JSON.stringify(next), intent: null, rejected: null, via: 'app-write' })
    this.drop(subject.id)
  }

  /** The write did not land: the intent goes. */
  clearIntent(subject: Subject, hash: string): void {
    const row = this.row(subject.id)
    if (row?.intent === hash) this.store(subject.id, { ...row, intent: null })
  }

  /** The project is removed: its open requests end (only this, or a replacement, cancels them; closing a pane does not). */
  forgetRoot(root: string): void {
    const key = this.projectKey(root)
    for (const [id, entry] of [...this.pending]) if (entry.subject.key === key) this.drop(id)
  }

  /** Tests: resolves when no comparison or request start is running. */
  async idle(): Promise<void> {
    for (let round = 0; round < 200; round++) {
      const timers = [...this.pending.values()].some(entry => entry.timer)
      if (!this.running.size && !timers) return
      await Promise.race([...this.running, new Promise(resolve => setTimeout(resolve, 5))])
    }
  }

  // ---- internals ------------------------------------------------------------------------------

  private projectKey(root: string): string {
    let key = this.keys.get(root)
    if (!key) {
      key = `project:${trustKey(canonicalPath(root))}`
      this.keys.set(root, key)
    }
    return key
  }

  /** A linked worktree's primary checkout (git's common dir), whose accepted version a worktree starts from. */
  private primary(subject: Subject): { key: string; root: string } | 'unknown' | null {
    if (!subject.root) return null
    if (!this.primaries.has(subject.key)) {
      const common = gitCommonDir(subject.root)
      const root = common && basename(common) === '.git' ? dirname(common) : null
      const key = root ? this.projectKey(root) : null
      let found: { key: string; root: string } | 'unknown' | null = root && key && key !== subject.key ? (backLinked(subject.root, common!) ? { key, root } : 'unknown') : null
      // A .git file is a linked worktree; one that does not resolve to a repository is not a fresh project.
      // lstat, never stat: a `.git` link to a share would be followed (SECURITY #520 M1). A link is not a file: the
      // strict rule too, like any .git this cannot verify.
      if (!found && !common) { try { const entry = lstatSync(join(subject.root, '.git')); if (entry.isFile() || entry.isSymbolicLink()) found = 'unknown' } catch { /* no .git: not a worktree */ } }
      this.primaries.set(subject.key, found)
    }
    return this.primaries.get(subject.key) ?? null
  }

  private baseline(subject: Subject, row: Row | undefined): { hash: string; json: string; projection: AnyProjection; firstSight: boolean; inheritedFrom: string | null } {
    if (row) {
      const primary = row.via === 'inherited' ? this.primary(subject) : null
      return { hash: row.hash, json: row.json, projection: readAcceptedProjection(subject.file, row.json), firstSight: false, inheritedFrom: primary && primary !== 'unknown' ? primary.root : null }
    }
    const primary = this.primary(subject)
    const known = primary && primary !== 'unknown' ? primary : null
    const inherited = known ? this.row(`${known.key}\0${subject.file}`) : undefined
    if (inherited && known) return { hash: inherited.hash, json: inherited.json, projection: readAcceptedProjection(subject.file, inherited.json), firstSight: false, inheritedFrom: known.root }
    const projection = defaultProjection(subject.file)
    return { hash: projectionHash(subject.file, projection), json: JSON.stringify(projection), projection, firstSight: true, inheritedFrom: null }
  }

  private baselineRow(subject: Subject): Row {
    const base = this.baseline(subject, undefined)
    return { hash: base.hash, json: base.json, intent: null, rejected: null, via: 'baseline-default' }
  }

  private loadRows(): Map<string, Row> {
    if (this.rows) return this.rows
    const rows = new Map<string, Row>()
    const found = this.deps.db.prepare('SELECT subject, file, projection_hash, projection_json, intent_hash, rejected_hash, accepted_via FROM accepted_project_config').all() as
      Array<{ subject: string; file: string; projection_hash: string; projection_json: string; intent_hash: string | null; rejected_hash: string | null; accepted_via: AcceptedVia }>
    for (const row of found) {
      const id = `${row.subject}\0${row.file}`
      rows.set(id, { hash: row.projection_hash, json: row.projection_json, intent: row.intent_hash, rejected: row.rejected_hash, via: row.accepted_via })
      // An intent from an earlier run: promoted if the file is what it meant, else cleared, at its first read.
      if (row.intent_hash) this.staleIntents.add(id)
    }
    this.rows = rows
    return rows
  }

  private row(id: string): Row | undefined { return this.loadRows().get(id) }

  private store(id: string, row: Row): void {
    const [subject, file] = id.split('\0')
    this.deps.db.prepare(`INSERT INTO accepted_project_config (subject, file, projection_hash, projection_json, intent_hash, rejected_hash, accepted_via, accepted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(subject, file) DO UPDATE SET projection_hash = excluded.projection_hash, projection_json = excluded.projection_json,
      intent_hash = excluded.intent_hash, rejected_hash = excluded.rejected_hash, accepted_via = excluded.accepted_via, accepted_at = excluded.accepted_at`)
      .run(subject, file, row.hash, row.json, row.intent, row.rejected, row.via, this.now())
    this.loadRows().set(id, row)
    this.version++
  }

  /** Records `newJson` as accepted only if the accepted version is still `baseHash`. `keep` leaves the pending entry (a partial change). */
  private compareAndSet(subject: Subject, baseHash: string, newHash: string, newJson: string, via: AcceptedVia, keep = false): boolean {
    const row = this.row(subject.id)
    const [key, file] = subject.id.split('\0')
    let changes: number
    if (row) {
      changes = this.deps.db.prepare(`UPDATE accepted_project_config SET projection_hash = ?, projection_json = ?, rejected_hash = NULL, intent_hash = NULL, accepted_via = ?, accepted_at = ?
        WHERE subject = ? AND file = ? AND projection_hash = ?`).run(newHash, newJson, via, this.now(), key, file, baseHash).changes
    } else {
      if (this.baseline(subject, undefined).hash !== baseHash) return false
      changes = this.deps.db.prepare(`INSERT INTO accepted_project_config (subject, file, projection_hash, projection_json, intent_hash, rejected_hash, accepted_via, accepted_at)
        VALUES (?, ?, ?, ?, NULL, NULL, ?, ?) ON CONFLICT(subject, file) DO NOTHING`).run(key, file, newHash, newJson, via, this.now()).changes
    }
    if (changes !== 1) { this.rows = null; return false }
    this.loadRows().set(subject.id, { hash: newHash, json: newJson, intent: null, rejected: null, via })
    this.version++
    if (!keep) this.drop(subject.id)
    return true
  }

  private reject(entry: Pending): boolean {
    const row = this.row(entry.subject.id) ?? this.baselineRow(entry.subject)
    if (row.hash !== entry.baseHash) return false
    this.store(entry.subject.id, { ...row, rejected: entry.newHash })
    entry.rejected = true
    entry.forced = false
    return true
  }

  private closeOpen(id: string): void {
    this.open.get(id)?.controller.abort()
    this.open.delete(id)
  }

  private drop(id: string): void {
    const entry = this.pending.get(id)
    if (entry?.timer) clearTimeout(entry.timer)
    this.pending.delete(id)
    this.closeOpen(id)
  }

  private now(): number { return this.deps.now?.() ?? Date.now() }

  private track(promise: Promise<unknown>): void {
    this.running.add(promise)
    void promise.finally(() => this.running.delete(promise))
  }

  private schedule(entry: Pending, delay = this.deps.quietMs ?? 500): void {
    if (entry.timer) clearTimeout(entry.timer)
    entry.timer = setTimeout(() => { entry.timer = undefined; this.check(entry) }, delay)
    entry.timer.unref?.()
  }

  private check(entry: Pending): void {
    const run = (async () => {
      if (this.pending.get(entry.subject.id) !== entry) return
      const change = await import('./policy-change')
      if (this.pending.get(entry.subject.id) !== entry) return
      const base = JSON.parse(entry.baseJson) as AnyProjection
      const next = JSON.parse(entry.newJson) as AnyProjection
      if (!entry.verdict) {
        entry.verdict = change.classify(entry.subject, base, next)
        if (entry.verdict.applies) {
          const pure = entry.verdict.tighten > 0 && !entry.firstSight
          if (this.compareAndSet(entry.subject, entry.baseHash, entry.newHash, entry.newJson, entry.firstSight ? 'baseline-default' : 'narrowed') && pure) {
            this.deps.notify?.(entry.subject, { code: 'policy.narrowed', params: { file: fileLabel(entry.subject) } })
          }
          return
        }
        // A mixed policy change: its pure narrowing applies now, when it splits exactly; the rest is asked against that.
        // One with a moved or edited rule cannot be split: nothing of it applies early, and the request says so.
        // At first sight too: the denies a first-seen file holds are in force while it is asked, so they are stored as
        // the accepted version before asking, and Deny keeps them (review H1).
        if (entry.subject.file === 'policy' && next.state === 'value') {
          const split = change.narrowingPart(base, next)
          if (!split) entry.notSplit = true
          else if (split.applied.length && entry.verdict.tighten > 0) {
            const json = JSON.stringify(split.projection)
            const hash = projectionHash('policy', split.projection)
            if (this.compareAndSet(entry.subject, entry.baseHash, hash, json, 'narrowed', true)) {
              entry.shownBaseJson = entry.baseJson
              entry.baseHash = hash
              entry.baseJson = json
              entry.applied = split.applied
            }
          }
        }
      }
      await this.raise(entry, change)
    })().catch(() => undefined)
    entry.checking = run
    this.track(run)
  }

  private context(entry: Pending): ChangeContext {
    return {
      shownBase: JSON.parse(entry.shownBaseJson ?? entry.baseJson) as AnyProjection, applied: entry.applied, notSplit: entry.notSplit,
      inheritedFrom: entry.inheritedFrom, firstSight: entry.firstSight, missing: entry.missing, liveSessions: entry.subject.root ? this.deps.liveSessions?.(entry.subject.root) ?? 0 : 0
    }
  }

  private async raise(entry: Pending, change: typeof import('./policy-change')): Promise<void> {
    const id = entry.subject.id
    const open = this.open.get(id)
    if (!this.deps.ask || (open && open.newHash === entry.newHash && open.baseHash === entry.baseHash)) return
    if ((entry.rejected || entry.deferred) && !entry.forced) return
    const wait = (this.lastAsked.get(id) ?? -Infinity) + (this.deps.reissueMs ?? 3_000) - this.now()
    if (wait > 0 && !entry.forced) { this.schedule(entry, wait); return }
    if (entry.subject.layer === 'managed' && this.managedChecking()) { this.schedule(entry); return }
    this.lastAsked.set(id, this.now())
    const next = JSON.parse(entry.newJson) as AnyProjection
    // Read once: the text shown must be the version an Allow records, or the request waits for the next read (review M2).
    const shown = change.readShown(entry.subject, next, this.deps.readText)
    if (shown === null) {
      this.pending.delete(id)
      this.version++
      return
    }
    const text = shown
    const draft = await change.requestDraft(entry.subject, JSON.parse(entry.baseJson) as AnyProjection, next, text, this.context(entry))
    if (this.pending.get(id) !== entry) return
    // A rewrite while the request waits: the same request, the next generation (DESIGN #359: requests never stack).
    const current = this.open.get(id)
    if (current?.requestId && this.deps.reissue?.(current.requestId, draft)) {
      Object.assign(current, { baseHash: entry.baseHash, newHash: entry.newHash, newJson: entry.newJson })
      return
    }
    this.closeOpen(id)
    const request: OpenRequest = { controller: new AbortController(), baseHash: entry.baseHash, newHash: entry.newHash, newJson: entry.newJson }
    this.open.set(id, request)
    recordIncident('incident.policy.changedOutside', entry.subject.key)
    // The check ends once the request is out; the answer is handled when it comes, so a writer never waits for the person.
    void this.deps.ask(draft, request.controller.signal, asked => { request.requestId = asked.id }).then(outcome => this.answered(entry, request, outcome), () => undefined)
  }

  private answered(entry: Pending, request: OpenRequest, outcome: ApprovalOutcome): void {
    const id = entry.subject.id
    if (this.open.get(id) !== request) return
    this.open.delete(id)
    const answered = this.pending.get(id)
    if (outcome.intent === 'allow') {
      // Bound to the versions the last generation showed; never to the file as it is now.
      if (this.compareAndSet(entry.subject, request.baseHash, request.newHash, request.newJson, 'person-confirmed')) {
        this.deps.notify?.(entry.subject, { code: 'policy.result.applied', params: {} })
      } else if (answered) { this.drop(id); this.version++ }
      return
    }
    if (!answered || answered.newHash !== request.newHash || answered.baseHash !== request.baseHash) return
    if (outcome.by === 'user' || outcome.by === 'native') {
      // Only the person's own Deny marks this content rejected; an expiry or a refusal asks again later.
      if (this.reject(answered)) this.deps.notify?.(entry.subject, { code: 'policy.result.kept', params: {} })
    } else {
      answered.deferred = true
      answered.forced = false
    }
  }
}
