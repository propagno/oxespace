import { cacheBudget, onMemoryPressure } from '../../lib/memoryPressure'
import { estimateThreadBytes } from '../../lib/threadCacheBudget'
import { parseMarkdownHast } from './threadMarkdownParse'
import type { ThreadHastRoot } from './threadRenderCore'

const LRU_MAX_ENTRIES = 300

interface WorkerReply {
  id?: unknown
  tree?: unknown
}

type Listener = (tree: ThreadHastRoot) => void

interface PendingEntry {
  text: string
  listeners: Set<Listener>
  /** False for an answer asked for while the worker warms, before it exists (it is posted when the worker starts). */
  posted: boolean
}

interface WorkerConstructorWithRegistry {
  new (url: string | URL, options?: WorkerOptions): Worker
  all?: unknown[]
}

export const MARKDOWN_CACHE_BYTES = 16 * 1024 * 1024
const HIDDEN_CACHE_BYTES = MARKDOWN_CACHE_BYTES / 4
let estimatedBytes = 0, hits = 0, misses = 0, evictions = 0, rejected = 0
const cache = new Map<string, { tree: ThreadHastRoot; bytes: number }>()
let worker: Worker | null = null
let workerCtor: WorkerConstructorWithRegistry | null = null
let workerDisabledForCtor: WorkerConstructorWithRegistry | null = null
let workerHasReplied = false
/** OXE-549: while OxeChat is hidden, an answer asked for (a hidden conversation still streaming) never starts the worker. */
let threadViewHidden = false
let nextRequestId = 1
const pendingById = new Map<number, PendingEntry>()
const inflightIdByText = new Map<string, number>()

/**
 * OXE-510: the worker's first answer waits for it to boot (its module is about 430 kB; 110–125 ms on CI). The first
 * conversation opened in a session asked for its answers inside that window, showed them plain and reformatted them
 * one reply at a time while the person read and clicked (`/resume`, open the resumed conversation: 74 → 140 ms on
 * Windows, 57 → 120 ms on Linux against v1.6.2, whose worker never started). So, only while the worker has not
 * answered yet: the answers still waiting one frame after they were asked for are parsed here, together (one React
 * commit), up to BOOT_SYNC_BUDGET characters per boot; the worker keeps booting and serves the rest and every answer
 * after its first reply. Its late replies for answers already drawn are dropped (same tree: the same parser).
 */
export const BOOT_SYNC_BUDGET = 32_000
let bootBudget = BOOT_SYNC_BUDGET
let cancelBootFlush: (() => void) | null = null

function flushBooting(): void {
  cancelBootFlush = null
  if (workerHasReplied) return
  for (const [id, entry] of Array.from(pendingById)) {
    // An answer no row waits for any more (it unmounted) is left to the worker.
    if (!entry.listeners.size || entry.text.length > bootBudget) continue
    bootBudget -= entry.text.length
    pendingById.delete(id)
    if (inflightIdByText.get(entry.text) === id) inflightIdByText.delete(entry.text)
    const tree = parseThreadMarkdownSync(entry.text)
    cacheSet(entry.text, tree)
    for (const listener of entry.listeners) listener(tree)
  }
  // Warming with no worker: what the budget left over goes to a worker started for it now (OXE-511).
  if (warming && !worker) startWorkerForWaiting()
}

function scheduleBootFlush(): void {
  if (cancelBootFlush || workerHasReplied || bootBudget <= 0) return
  if (typeof requestAnimationFrame === 'function') {
    const frame = requestAnimationFrame(flushBooting)
    cancelBootFlush = () => cancelAnimationFrame(frame)
  } else {
    const timer = setTimeout(flushBooting, 16)
    cancelBootFlush = () => clearTimeout(timer)
  }
}

export function markdownCacheMetrics() {
  return { entries: cache.size, estimatedBytes, hits, misses, evictions, rejected }
}

function trimCache(budget: number): void {
  while (cache.size > LRU_MAX_ENTRIES || estimatedBytes > budget) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    estimatedBytes -= cache.get(oldest)!.bytes
    cache.delete(oldest)
    evictions++
  }
}

function currentBudget(): number {
  return Math.min(cacheBudget(MARKDOWN_CACHE_BYTES), threadViewHidden ? HIDDEN_CACHE_BYTES : MARKDOWN_CACHE_BYTES)
}

onMemoryPressure(() => trimCache(currentBudget()))

function cacheSet(text: string, tree: ThreadHastRoot): void {
  const previous = cache.get(text)
  if (previous) { cache.delete(text); estimatedBytes -= previous.bytes }
  const budget = currentBudget()
  const key = 64 + 2 * text.length
  const bytes = key > budget ? key : key + estimateThreadBytes(tree, budget - key)
  if (bytes > budget) { rejected++; return }
  cache.set(text, { tree, bytes })
  estimatedBytes += bytes
  trimCache(budget)
}

/** Lookups include render probes. These are cache counters, not message counts. */
export function getCachedThreadTree(text: string): ThreadHastRoot | undefined {
  const hit = cache.get(text)
  if (!hit) { misses++; return undefined }
  hits++
  cache.delete(text)
  cache.set(text, hit)
  return hit.tree
}

/** True when the environment supports Web Workers (browser / Electron renderer; false in jsdom unless stubbed). */
export function hasRenderWorker(): boolean {
  return typeof globalThis.Worker === 'function'
}

/** Synchronous main-thread parser used while an answer streams or when no Web Worker exists (tests/jsdom). */
export function parseThreadMarkdownSync(text: string): ThreadHastRoot {
  return parseMarkdownHast(text)
}

const MAX_INFLIGHT_WORKER = 2
let inFlightWorkerCount = 0
const queuedWorkerIds: number[] = []

function pumpWorkerQueue(): void {
  if (!worker) return
  while (inFlightWorkerCount < MAX_INFLIGHT_WORKER && queuedWorkerIds.length > 0) {
    const id = queuedWorkerIds.pop()!
    const entry = pendingById.get(id)
    if (!entry || entry.posted) continue
    if (entry.listeners.size === 0) {
      pendingById.delete(id)
      if (inflightIdByText.get(entry.text) === id) inflightIdByText.delete(entry.text)
      continue
    }
    entry.posted = true
    inFlightWorkerCount += 1
    worker.postMessage({ id, text: entry.text })
    workParsedChars += entry.text.length
  }
}

function clearPendingWithSyncFallback(): void {
  const entries = Array.from(pendingById.values())
  pendingById.clear()
  inflightIdByText.clear()
  inFlightWorkerCount = 0
  queuedWorkerIds.length = 0
  for (const entry of entries) {
    const fallback = parseThreadMarkdownSync(entry.text)
    cacheSet(entry.text, fallback)
    for (const listener of entry.listeners) listener(fallback)
  }
}

function handleMessage(event: MessageEvent<WorkerReply>): void {
  const payload = event.data
  if (!payload || typeof payload.id !== 'number') return
  workerHasReplied = true
  inFlightWorkerCount = Math.max(0, inFlightWorkerCount - 1)
  const entry = pendingById.get(payload.id)
  if (!entry) {
    pumpWorkerQueue()
    return
  }
  pendingById.delete(payload.id)
  if (inflightIdByText.get(entry.text) === payload.id) inflightIdByText.delete(entry.text)
  const tree = payload.tree as ThreadHastRoot
  cacheSet(entry.text, tree)
  for (const listener of entry.listeners) listener(tree)
  pumpWorkerQueue()
  afterReply()
}

/**
 * The one place a render worker is made. The literal `new Worker(new URL(..., import.meta.url), { type: 'module' })`
 * is required for Vite's static worker bundling transform (calling through a local variable inlines raw `.ts` as
 * `data:video/mp2t`).
 */
function spawnRenderWorker(): Worker {
  return new Worker(new URL('../../workers/threadRender.worker.ts', import.meta.url), { type: 'module' })
}

function watchWorkerErrors(instance: Worker, ctor: WorkerConstructorWithRegistry): void {
  instance.addEventListener?.('error', () => {
    if (worker !== instance) return
    const failedBeforeReply = !workerHasReplied
    worker = null
    workerCtor = null
    workerHasReplied = false
    if (failedBeforeReply) workerDisabledForCtor = ctor
    try { instance.terminate() } catch { /* ignore */ }
    clearPendingWithSyncFallback()
  })
}

function ensureWorker(): Worker | null {
  if (!hasRenderWorker()) {
    worker = null
    workerCtor = null
    workerDisabledForCtor = null
    workerHasReplied = false
    return null
  }
  const CurrentCtor = globalThis.Worker as unknown as WorkerConstructorWithRegistry
  if (workerDisabledForCtor !== null && workerDisabledForCtor !== CurrentCtor) {
    workerDisabledForCtor = null
  }
  if (workerDisabledForCtor === CurrentCtor) {
    // Allow fresh attempts if a test stub cleared its instance registry (e.g. `StubWorker.all = []`).
    if (!Array.isArray(CurrentCtor.all) || CurrentCtor.all.length > 0) {
      return null
    }
    workerDisabledForCtor = null
  }
  const stubReset = worker !== null && Array.isArray(CurrentCtor.all) && !CurrentCtor.all.includes(worker)
  if (worker && (workerCtor !== CurrentCtor || stubReset)) {
    try { worker.terminate() } catch { /* ignore */ }
    worker = null
    workerCtor = null
    workerHasReplied = false
    pendingById.clear()
    inflightIdByText.clear()
    inFlightWorkerCount = 0
    queuedWorkerIds.length = 0
  }
  if (worker) return worker
  try {
    const instance = spawnRenderWorker()
    workerHasReplied = false
    bootBudget = BOOT_SYNC_BUDGET
    instance.onmessage = handleMessage
    watchWorkerErrors(instance, CurrentCtor)
    worker = instance
    workerCtor = CurrentCtor
    workParsedChars = 0
    return instance
  } catch {
    worker = null
    workerCtor = null
    workerHasReplied = false
    workerDisabledForCtor = CurrentCtor
    return null
  }
}

/**
 * Requests a parsed hast tree for a settled answer from the single dedicated render worker (with a 300-entry LRU
 * cache and in-flight deduplication). Falls back to synchronous parsing if the worker cannot start.
 * Returns a cancellation callback that detaches this caller's listener.
 */
export function requestThreadTree(text: string, onResult: Listener): () => void {
  const hit = getCachedThreadTree(text)
  if (hit) {
    onResult(hit)
    return () => undefined
  }

  // While the worker warms and does not exist yet (warmThreadRenderWorker), the answer waits one frame and is drawn
  // from the main thread with the others (the boot flush); the worker is not started for it.
  if (warming && !worker && !workerHasReplied && text.length <= bootBudget) {
    const waiting = inflightIdByText.get(text)
    const existing = waiting === undefined ? undefined : pendingById.get(waiting)
    if (existing) {
      existing.listeners.add(onResult)
      return () => { existing.listeners.delete(onResult) }
    }
    const id = nextRequestId++
    const entry: PendingEntry = { text, listeners: new Set([onResult]), posted: false }
    pendingById.set(id, entry)
    inflightIdByText.set(text, id)
    scheduleBootFlush()
    return () => { entry.listeners.delete(onResult) }
  }

  const activeWorker = threadViewHidden && !worker ? null : ensureWorker()
  if (!activeWorker) {
    const syncTree = parseThreadMarkdownSync(text)
    cacheSet(text, syncTree)
    onResult(syncTree)
    return () => undefined
  }

  const existingId = inflightIdByText.get(text)
  if (existingId !== undefined) {
    const existing = pendingById.get(existingId)
    if (existing) {
      existing.listeners.add(onResult)
      return () => { existing.listeners.delete(onResult) }
    }
  }

  const id = nextRequestId++
  const entry: PendingEntry = { text, listeners: new Set([onResult]), posted: false }
  pendingById.set(id, entry)
  inflightIdByText.set(text, id)
  if (inFlightWorkerCount < MAX_INFLIGHT_WORKER) {
    entry.posted = true
    inFlightWorkerCount += 1
    activeWorker.postMessage({ id, text })
    workParsedChars += text.length
  } else {
    queuedWorkerIds.push(id)
  }
  // A worker that failed on this post already answered from the main thread (clearPendingWithSyncFallback).
  if (worker === activeWorker && !workerHasReplied) scheduleBootFlush()

  return () => {
    entry.listeners.delete(onResult)
    if (!entry.posted && entry.listeners.size === 0) {
      pendingById.delete(id)
      if (inflightIdByText.get(text) === id) inflightIdByText.delete(text)
    }
  }
}

/**
 * OxeChat's grid warms the worker at its first render (ThreadGrid, OXE-510). Until the worker exists, the answers the
 * conversations show are parsed at their first render (parseWhileWarming, within BOOT_SYNC_BUDGET): drawn once, rich,
 * with no plain frame and no reformat one reply at a time, the way v1.6.2 drew them (its worker failed at once and
 * every answer fell back to the main thread). The worker itself starts only when an answer needs it: one past what is
 * left of the budget. From its first reply on, every answer goes to it.
 *
 * Measured on the packaged 3-way gate: plain at first paint and parsed a frame later cost the /resume open +16 to
 * +29 ms (the extra commit lands in the click); parsed at the first render it cost OxeChat's cold first content
 * +11 ms on Linux, the parser's first run on the main thread (its code compiling). Hence warmMainThreadParser.
 *
 * OXE-511 · Started on a timer (first idle, OXE-510; 3 s after the opening, OXE-537), the worker came up with nothing to
 * parse, and its start (the 430 kB module read and compiled for it) made the main process shed its young generation a
 * few seconds later, inside the gate recheck's "opening 10 Threads" window: 10.4–21.4 MB of growth outside the young
 * generation against 1.9–3.9 on main, budget 8 (run 46341582357: 3.1–3.4 MB with no worker, or once it has started).
 * On demand, a session whose answers fit the budget never starts it, and the opening never waits on its boot.
 */
let warming = false

/** A worker for the answers still waiting while warming (past the budget); one no row waits for is dropped. */
function startWorkerForWaiting(): void {
  let waiting = false
  for (const [id, entry] of Array.from(pendingById)) {
    if (entry.posted) continue
    if (!entry.listeners.size) {
      pendingById.delete(id)
      if (inflightIdByText.get(entry.text) === id) inflightIdByText.delete(entry.text)
      continue
    }
    waiting = true
  }
  if (!waiting) return
  const instance = ensureWorker()
  if (!instance) { clearPendingWithSyncFallback(); return }
  for (const [id, entry] of Array.from(pendingById)) {
    if (entry.posted) continue
    entry.posted = true
    instance.postMessage({ id, text: entry.text })
    workParsedChars += entry.text.length
  }
  // While it boots, the next frame draws them from the main thread (its own budget), as for any booting worker.
  scheduleBootFlush()
}

export function warmThreadRenderWorker(): void {
  if (warming || workerHasReplied || !hasRenderWorker()) return
  warming = true
}

/**
 * While the worker warms (see warmThreadRenderWorker) and does not exist yet, the tree of `text`, parsed here and
 * cached, for its first render; undefined otherwise (the worker parses it). Called while rendering: a second call
 * hits the cache.
 */
export function parseWhileWarming(text: string): ThreadHastRoot | undefined {
  if (!warming || worker || workerHasReplied || !hasRenderWorker() || text.length > bootBudget) return undefined
  bootBudget -= text.length
  const tree = parseThreadMarkdownSync(text)
  cacheSet(text, tree)
  return tree
}

/**
 * The main thread's parser runs its code once at idle, when this module loads in a window that has a Worker (the
 * idle preload of OxeChat's chunks, or the first switch to it): the opening conversation's parse then costs its text,
 * not the parser's first compile (OXE-510: +11 ms on OxeChat's cold first content without it). Not cached.
 */
const PARSER_WARM_SAMPLE = [
  '**Warm** the parser: `code`, [a link](https://example.com).',
  '',
  '- one',
  '- two',
  '',
  '| a | b |',
  '|---|---|',
  '| 1 | 2 |',
  '',
  '```ts',
  'const warm = 1',
  '```'
].join('\n')
function warmMainThreadParser(): void {
  try { parseThreadMarkdownSync(PARSER_WARM_SAMPLE) } catch { /* the first real answer pays it instead */ }
}
const parserWarmScope = globalThis as { requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number }
if (typeof window !== 'undefined' && hasRenderWorker() && typeof parserWarmScope.requestIdleCallback === 'function') {
  parserWarmScope.requestIdleCallback(warmMainThreadParser, { timeout: 5_000 })
}

/**
 * OXE-549 · The render worker is a second V8 isolate in the window's process: ~25 MB of renderer private bytes on
 * Windows (memory-footprint session, worker on 202 MB against 175 MB with no worker, CI 46300887060) that stayed after
 * the person left OxeChat. It still starts only with OxeChat (ThreadGrid, OXE-510/537), so a Code-only session pays
 * nothing; and OxeChat hidden for RELEASE_HIDDEN_MS gives it back: the worker ends, an answer still waiting is parsed
 * here, and the parsed trees stay cached. Shown again, it warms as on the first open (OXE-537's delay included), so the
 * conversation that comes back draws from the cache and the main thread, never behind the worker's boot.
 */
export const RELEASE_HIDDEN_MS = 20_000

/**
 * OXE-549 · Recycling. A burst of answers grows the worker's V8 young generation to ~13 MB that a worker never gives
 * back (it gets no idle-time collection, and the app does not expose gc: OXE-549 measured `--expose-gc` and dropped it,
 * a callable gc in every renderer, untrusted pages included). So RECYCLE_IDLE_MS after a burst ends a fresh worker
 * starts in the background; when it answers its ping and the current one has nothing in flight, it takes over and the
 * old one ends. A fresh isolate holds ~2.5 MB; the next burst finds it warm (no cold boot on a message); the trees stay
 * cached in the window. At most once per RECYCLE_MIN_INTERVAL_MS, and only after RECYCLE_MIN_WORK_CHARS of answers
 * since the current worker started, so a chatty conversation's small replies never make it churn.
 */
export const RECYCLE_IDLE_MS = 2_000
export const RECYCLE_MIN_INTERVAL_MS = 5_000
export const RECYCLE_MIN_WORK_CHARS = 64 * 1024
let workParsedChars = 0
let recycleTimer: ReturnType<typeof setTimeout> | null = null
let lastRecycleAt = Number.NEGATIVE_INFINITY
let nextWorker: Worker | null = null
let nextReady = false

function postedInFlight(): boolean {
  for (const entry of pendingById.values()) if (entry.posted) return true
  return false
}

function cancelRecycle(): void {
  if (recycleTimer !== null) { clearTimeout(recycleTimer); recycleTimer = null }
  if (nextWorker) { try { nextWorker.terminate() } catch { /* ended */ } }
  nextWorker = null
  nextReady = false
}

/** After each reply: a swap that waited for the current worker to drain happens now; otherwise the idle clock restarts. */
function afterReply(): void {
  if (nextWorker) { trySwapWorker(); return }
  if (!worker || threadViewHidden || postedInFlight() || workParsedChars < RECYCLE_MIN_WORK_CHARS) return
  if (recycleTimer !== null) clearTimeout(recycleTimer)
  const wait = Math.max(RECYCLE_IDLE_MS, lastRecycleAt + RECYCLE_MIN_INTERVAL_MS - Date.now())
  recycleTimer = setTimeout(startRecycle, wait)
}

function startRecycle(): void {
  recycleTimer = null
  if (!worker || nextWorker || threadViewHidden || postedInFlight() || !hasRenderWorker()) return
  let fresh: Worker
  try { fresh = spawnRenderWorker() } catch { return }
  nextWorker = fresh
  nextReady = false
  fresh.onmessage = (event: MessageEvent<WorkerReply>) => {
    if (fresh !== nextWorker) return
    if (event.data?.id === 0) { nextReady = true; trySwapWorker() }
  }
  fresh.addEventListener?.('error', () => { if (fresh === nextWorker) cancelRecycle() })
  fresh.postMessage({ id: 0, text: '' })
}

function trySwapWorker(): void {
  if (!nextWorker || !nextReady || postedInFlight()) return
  const old = worker
  const fresh = nextWorker
  nextWorker = null
  nextReady = false
  fresh.onmessage = handleMessage
  watchWorkerErrors(fresh, (workerCtor ?? globalThis.Worker) as unknown as WorkerConstructorWithRegistry)
  worker = fresh
  workParsedChars = 0
  lastRecycleAt = Date.now()
  if (old) { try { old.terminate() } catch { /* ended */ } }
}
let releaseTimer: ReturnType<typeof setTimeout> | null = null

/** OxeChat became visible (true) or hidden (false). */
export function noteThreadViewShown(shown: boolean, trimSnapshots?: () => void): void {
  if (releaseTimer !== null) { clearTimeout(releaseTimer); releaseTimer = null }
  threadViewHidden = !shown
  if (shown) {
    if (!worker && !warming && !workerHasReplied) warmThreadRenderWorker()
    return
  }
  if (!worker && !warming && !trimSnapshots && estimatedBytes <= HIDDEN_CACHE_BYTES) return
  releaseTimer = setTimeout(() => {
    releaseTimer = null
    releaseThreadRenderWorker()
    trimCache(HIDDEN_CACHE_BYTES)
    trimSnapshots?.()
  }, RELEASE_HIDDEN_MS)
}

/** Ends the render worker (and a warm-up not started yet); the next OxeChat render warms it again. */
export function releaseThreadRenderWorker(): void {
  cancelRecycle()
  warming = false
  cancelBootFlush?.()
  cancelBootFlush = null
  const current = worker
  worker = null
  workerCtor = null
  workerHasReplied = false
  bootBudget = BOOT_SYNC_BUDGET
  if (current) { try { current.terminate() } catch { /* already ended */ } }
  clearPendingWithSyncFallback()
}

/** Resets worker handle, pending requests and LRU cache (for unit tests). */
export function resetThreadRenderClientForTest(): void {
  if (releaseTimer !== null) { clearTimeout(releaseTimer); releaseTimer = null }
  threadViewHidden = false
  cancelRecycle()
  workParsedChars = 0
  lastRecycleAt = Number.NEGATIVE_INFINITY
  cancelBootFlush?.()
  cancelBootFlush = null
  warming = false
  bootBudget = BOOT_SYNC_BUDGET
  if (worker) {
    try { worker.terminate() } catch { /* ignore */ }
  }
  worker = null
  workerCtor = null
  workerDisabledForCtor = null
  workerHasReplied = false
  nextRequestId = 1
  pendingById.clear()
  inflightIdByText.clear()
  inFlightWorkerCount = 0
  queuedWorkerIds.length = 0
  cache.clear()
  estimatedBytes = hits = misses = evictions = rejected = 0
}
