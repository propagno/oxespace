import type { OxeQueryConnection } from '../../../shared/types/oxequery'
import { chunk } from '../../lib/chunk'

const mongo = chunk(() => import('./MongoWorkbench').then(module => module.MongoWorkbench))
const sql = chunk(() => import('./SqlWorkbench').then(module => module.SqlWorkbench))

export function workbenchChunk(engine: OxeQueryConnection['engine']) {
  return engine === 'mongodb' ? mongo : sql
}

// Warm code on connection intent only. No tabs, credentials or database calls.
// A failed preload leaves the chunk retryable when the actual tab opens.
export function prepareWorkbench(engine: OxeQueryConnection['engine']): void {
  void workbenchChunk(engine).load().catch(() => undefined)
}
