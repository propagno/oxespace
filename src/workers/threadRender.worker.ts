import { parseThreadMarkdown, type ThreadHastRoot } from '../components/Threads/threadRenderCore'
import { createIdleCollector, type CollectGarbage } from './renderWorkerIdleCollect'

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

const idle = createIdleCollector({ gc: (globalThis as { gc?: CollectGarbage }).gc })

workerScope.onmessage = (event: MessageEvent<ThreadRenderRequest>) => {
  const { id, text } = event.data
  workerScope.postMessage({ id, tree: parseThreadMarkdown(text) })
  idle.noteWork()
}
