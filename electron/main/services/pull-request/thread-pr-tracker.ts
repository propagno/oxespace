import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { ghEnv } from '../../utils/safe-git'
import type { ThreadEvent, ThreadLinkedPr, ThreadPrState } from '../../../../shared/types/thread'
import { extractLinkedPrsNative } from '../terminal/oxed-wave2-clients'

const execFileAsync = promisify(execFile)

const GITHUB_PR_URL_RE = /https?:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d+)/gi
const MAX_LINKED_PRS = 20
const MAX_TOOL_OUTPUT_SCAN = 16_000
const NATIVE_PR_BATCH_SIZE = 250
export const PR_SUMMARY_TTL_MS = 3 * 60_000
/** After `gh` was not found, no new spawn for this long: each thread list read would otherwise retry it. */
export const GH_MISSING_BACKOFF_MS = 10 * 60_000

const isMissingCommand = (error: unknown): boolean => (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'

export interface PrRef {
  repo: string
  number: number
  url: string
}

/** Extracts GitHub PR references (`https://github.com/<owner>/<repo>/pull/<n>`) from text. */
export function extractGitHubPrRefs(text: string): PrRef[] {
  if (!text || !text.includes('github.com/')) return []
  const seen = new Set<string>()
  const out: PrRef[] = []
  for (const match of text.matchAll(GITHUB_PR_URL_RE)) {
    const repo = match[1]
    const num = Number.parseInt(match[2], 10)
    if (!repo || !Number.isSafeInteger(num) || num <= 0) continue
    const key = `${repo.toLowerCase()}#${num}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ repo, number: num, url: `https://github.com/${repo}/pull/${num}` })
  }
  return out
}

/** Extracts all GitHub PR references mentioned in tool outputs, tool details, or assistant messages. */
export function extractLinkedPrsFromEvents(events: readonly ThreadEvent[]): PrRef[] {
  const seen = new Set<string>()
  const out: PrRef[] = []
  const pushAll = (text: string | undefined) => {
    if (!text) return
    for (const ref of extractGitHubPrRefs(text)) {
      const key = `${ref.repo.toLowerCase()}#${ref.number}`
      if (!seen.has(key)) {
        seen.add(key)
        out.push(ref)
      }
    }
  }
  for (const event of events) {
    if (event.type === 'tool') {
      pushAll(event.detail)
      pushAll(event.output?.slice(0, MAX_TOOL_OUTPUT_SCAN))
    } else if (event.type === 'message' && event.role === 'assistant') {
      pushAll(event.text)
    }
  }
  return out
}

interface CompactPrEvent {
  type: 'tool' | 'message'
  role?: 'assistant'
  detail?: string
  output?: string
  text?: string
}

function collectCompactPrEvents(events: readonly ThreadEvent[]): CompactPrEvent[] {
  const candidates: CompactPrEvent[] = []
  for (const event of events) {
    if (event.type === 'tool') {
      const detail = event.detail && event.detail.includes('github.com/') ? event.detail : undefined
      const slicedOutput = event.output ? event.output.slice(0, MAX_TOOL_OUTPUT_SCAN) : undefined
      const output = slicedOutput && slicedOutput.includes('github.com/') ? slicedOutput : undefined
      if (detail || output) {
        candidates.push({ type: 'tool', ...(detail ? { detail } : {}), ...(output ? { output } : {}) })
      }
    } else if (event.type === 'message' && event.role === 'assistant') {
      if (event.text && event.text.includes('github.com/')) {
        candidates.push({ type: 'message', role: 'assistant', text: event.text })
      }
    }
  }
  return candidates
}

/**
 * Async variant of `extractLinkedPrsFromEvents` that tries the native oxed daemon first
 * and falls back seamlessly to the synchronous TypeScript extractor when unavailable.
 * Filters and batches large event arrays to keep RPC payloads compact and fast.
 */
export async function extractLinkedPrsFromEventsAsync(events: readonly ThreadEvent[]): Promise<PrRef[]> {
  if (events.length === 0) return []
  const candidates = collectCompactPrEvents(events)
  if (candidates.length === 0) return []

  if (candidates.length <= NATIVE_PR_BATCH_SIZE) {
    const native = await extractLinkedPrsNative(candidates)
    if (native?.ok && Array.isArray(native.prs)) return native.prs
    return extractLinkedPrsFromEvents(events)
  }

  const seen = new Set<string>()
  const out: PrRef[] = []
  for (let i = 0; i < candidates.length; i += NATIVE_PR_BATCH_SIZE) {
    const native = await extractLinkedPrsNative(candidates.slice(i, i + NATIVE_PR_BATCH_SIZE))
    if (!native?.ok || !Array.isArray(native.prs)) {
      return extractLinkedPrsFromEvents(events)
    }
    for (const ref of native.prs) {
      const key = `${ref.repo.toLowerCase()}#${ref.number}`
      if (!seen.has(key)) {
        seen.add(key)
        out.push(ref)
      }
    }
  }
  return out
}

/**
 * Merges newly discovered PR refs into a thread's `linkedPrs` list (deduplicated, newest first, capped at 20).
 * Returns `null` if nothing changed so callers avoid unnecessary persistence writes.
 */
export function mergeLinkedPrs(
  existing: readonly ThreadLinkedPr[] | undefined,
  found: readonly PrRef[]
): ThreadLinkedPr[] | null {
  if (found.length === 0) return null
  const current = existing ? [...existing] : []
  const byKey = new Map<string, ThreadLinkedPr>()
  for (const item of current) byKey.set(`${item.repo.toLowerCase()}#${item.number}`, item)

  let changed = false
  const added: ThreadLinkedPr[] = []
  for (const ref of found) {
    const key = `${ref.repo.toLowerCase()}#${ref.number}`
    if (!byKey.has(key)) {
      const entry: ThreadLinkedPr = { repo: ref.repo, number: ref.number, url: ref.url }
      byKey.set(key, entry)
      added.push(entry)
      changed = true
    }
  }
  if (!changed) return null
  return [...added.reverse(), ...current].slice(0, MAX_LINKED_PRS)
}

export type GhGraphqlRunner = (query: string) => Promise<string>

async function defaultGhGraphqlRunner(query: string): Promise<string> {
  const { stdout } = await execFileAsync('gh', ['api', 'graphql', '-f', `query=${query}`], {
    env: ghEnv(),
    timeout: 12_000,
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true
  })
  return stdout
}

function normalizePrState(raw: { state?: string; isDraft?: boolean; merged?: boolean }): ThreadPrState {
  if (raw.merged || raw.state === 'MERGED') return 'merged'
  if (raw.state === 'CLOSED') return 'closed'
  if (raw.isDraft) return 'draft'
  return 'open'
}

interface GraphqlPrNode {
  number?: number
  title?: string
  state?: string
  isDraft?: boolean
  merged?: boolean
  additions?: number
  deletions?: number
  url?: string
}

/**
 * Batched GitHub PR summary hydrator: groups stale PRs by `owner/repo` and runs 1 GraphQL query per repo.
 * Gracefully degrades to cached values when offline or `gh` is unavailable.
 */
export class ThreadPrSummaryFetcher {
  private readonly cache = new Map<string, ThreadLinkedPr>()
  /** When `gh` was last found missing; while it is recent, summaries come from the cache alone. */
  private ghMissingAt: number | null = null

  constructor(
    private readonly runGraphql: GhGraphqlRunner = defaultGhGraphqlRunner,
    private readonly now: () => number = Date.now,
    private readonly ttlMs: number = PR_SUMMARY_TTL_MS
  ) {}

  async hydrate(items: readonly ThreadLinkedPr[]): Promise<ThreadLinkedPr[]> {
    if (items.length === 0) return []
    const currentNow = this.now()
    const byRepo = new Map<string, number[]>()

    for (const item of items) {
      const key = `${item.repo.toLowerCase()}#${item.number}`
      const cached = this.cache.get(key)
      const effective = cached && (cached.fetchedAt ?? 0) >= (item.fetchedAt ?? 0) ? cached : item
      if (effective.fetchedAt && currentNow - effective.fetchedAt < this.ttlMs && effective.title) {
        this.cache.set(key, effective)
        continue
      }
      const list = byRepo.get(item.repo) ?? []
      if (!list.includes(item.number)) list.push(item.number)
      byRepo.set(item.repo, list)
    }

    if (this.ghMissingAt !== null && currentNow - this.ghMissingAt < GH_MISSING_BACKOFF_MS) byRepo.clear()
    for (const [repo, numbers] of byRepo) {
      const [owner, name] = repo.split('/')
      if (!owner || !name || !/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(name)) continue
      const fields = numbers
        .slice(0, MAX_LINKED_PRS)
        .map(n => `pr_${n}: pullRequest(number: ${n}) { number title state isDraft merged additions deletions url }`)
        .join(' ')
      const query = `query { repository(owner: "${owner}", name: "${name}") { ${fields} } }`
      try {
        const raw = await this.runGraphql(query)
        const parsed = JSON.parse(raw) as { data?: { repository?: Record<string, GraphqlPrNode | null> } }
        const repoData = parsed.data?.repository
        if (!repoData) continue
        for (const n of numbers) {
          const node = repoData[`pr_${n}`]
          if (!node) continue
          const key = `${repo.toLowerCase()}#${n}`
          this.cache.set(key, {
            repo,
            number: n,
            url: node.url || `https://github.com/${repo}/pull/${n}`,
            title: node.title,
            state: normalizePrState(node),
            additions: typeof node.additions === 'number' ? node.additions : undefined,
            deletions: typeof node.deletions === 'number' ? node.deletions : undefined,
            fetchedAt: currentNow
          })
        }
      } catch (error) {
        // Offline or gh unavailable: keep cached/minimal metadata without failing.
        // gh not installed: stop spawning it for every repository on every read for a while.
        if (isMissingCommand(error)) { this.ghMissingAt = currentNow; break }
      }
    }

    return items.map(item => this.cache.get(`${item.repo.toLowerCase()}#${item.number}`) ?? item)
  }
}

const defaultPrSummaryFetcher = new ThreadPrSummaryFetcher()

/** Hydrates stale GitHub PR summaries using the shared batched GraphQL fetcher. */
export function hydrateLinkedPrSummaries(items: readonly ThreadLinkedPr[]): Promise<ThreadLinkedPr[]> {
  return defaultPrSummaryFetcher.hydrate(items)
}
