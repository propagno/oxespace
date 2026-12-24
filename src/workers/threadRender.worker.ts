import { parseShortTable } from '../components/Threads/threadMarkdownParse'
import { slicedTable } from './threadTable'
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

workerScope.onmessage = (event: MessageEvent<ThreadRenderRequest>) => {
  const { id, text } = event.data
  const small = parseShortTable(text)
  if (small) {
    workerScope.postMessage({ id, tree: small })
    return
  }
  const sliced = slicedTable(text)
  if (sliced) {
    void sliced.then(tree => workerScope.postMessage({ id, tree })).catch(error => {
      // Propagate failures through the existing worker error handler.
      setTimeout(() => { throw error }, 0)
    })
  } else {
    workerScope.postMessage({ id, tree: parseThreadMarkdown(text) })
  }
}
