import { parentPort, workerData } from 'node:worker_threads'
import { SessionSearchIndex, SessionSearchService, type TranscriptSource } from '../services/session-search'
import type { SearchRequest, SearchResponse } from '../services/session-search/client'

const port = parentPort
if (!port || typeof workerData !== 'string') throw Error('Session index worker requires a private database')
const send = (message: SearchResponse) => port.postMessage(message)
let inventory: ((files?: TranscriptSource[]) => void) | undefined
const service = new SessionSearchService(new SessionSearchIndex(workerData), {
  dedicatedWorker: true,
  discover: () => new Promise(resolve => {
    inventory = resolve
    send({ type: 'discover' })
  })
})

port.on('message', (request: SearchRequest) => {
  if (request.type === 'close') {
    service.close()
    port.close()
  } else if (request.type === 'sources') {
    inventory?.(request.files)
    inventory = undefined
  } else {
    const { id, input } = request
    try { send({ type: 'result', id, result: service.search(input) }) }
    catch { send({ type: 'result', id }) }
  }
})
