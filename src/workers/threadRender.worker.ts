import type { ThreadHastRoot } from '../components/Threads/threadRenderCore'
import { parseThreadMarkdownLazyMath } from '../components/Threads/threadRenderCoreLazy'

export interface ThreadRenderRequest {
  id: number
  text: string
}

export interface ThreadRenderResponse {
  id: number
  tree: ThreadHastRoot
}

interface RenderWorkerScope {
  onmessage: ((event: MessageEvent<ThreadRenderRequest>) => void) | null
  postMessage: (message: ThreadRenderResponse) => void
}

const workerScope = self as unknown as RenderWorkerScope

// OXE-549: answers are parsed in order; one that waits for KaTeX to load holds the ones behind it, so replies keep
// the order they were asked in.
let queue: Promise<void> = Promise.resolve()
// OXE-549 scratch (removed before the card closes): with --expose-gc in the diagnosis arm, a collection 2 s after the
// last answer, to measure what the worker keeps.
let collect: ReturnType<typeof setTimeout> | null = null
workerScope.onmessage = (event: MessageEvent<ThreadRenderRequest>) => {
  const { id, text } = event.data
  queue = queue.then(async () => { workerScope.postMessage({ id, tree: await parseThreadMarkdownLazyMath(text) }) }).catch(() => undefined)
  const gc = (globalThis as { gc?: () => void }).gc
  if (typeof gc === 'function') { if (collect) clearTimeout(collect); collect = setTimeout(() => { collect = null; gc() }, 2_000) }
}
