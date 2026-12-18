import { createRequire } from 'node:module'
import { parentPort, workerData } from 'node:worker_threads'
import { ExecutionJournal } from '../services/conversation/execution-journal'

const { path, id } = workerData as { path: string; id: string }
const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
const db = new Database(path, { readonly: true, fileMustExist: true, timeout: 500 })
try {
  db.pragma('cache_size = -1024')
  const projection = db.transaction(() => new ExecutionJournal(db).packProjection(id))()
  parentPort!.postMessage(projection)
} finally {
  db.close()
}
