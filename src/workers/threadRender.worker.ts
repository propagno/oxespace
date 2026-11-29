import { parseThreadMarkdown, type ThreadHastRoot } from '../components/Threads/threadRenderCore'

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

// OXE-549 scratch (removed before the card closes): with --expose-gc in the diagnosis arm, a collection 2 s after the
// last answer, to measure what the worker keeps.
let collect: ReturnType<typeof setTimeout> | null = null
workerScope.onmessage = (event: MessageEvent<ThreadRenderRequest>) => {
  const { id, text } = event.data
  workerScope.postMessage({ id, tree: parseThreadMarkdown(text) })
  const gc = (globalThis as { gc?: () => void }).gc
  if (typeof gc === 'function') { if (collect) clearTimeout(collect); collect = setTimeout(() => { collect = null; gc() }, 2_000) }
}
