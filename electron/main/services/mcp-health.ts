import type { McpHealthStatus } from '../../../shared/types/mcp'
import { parseGuard } from './mcp-pin'

/** Diagnostics only. Do not materialize commands, environment or OAuth credentials for a count. */
export function countMcpHealth(
  rows: readonly { id: string; guard_json: string | null }[],
  runtimes: ReadonlyMap<string, { initialized: boolean }>,
  tested: ReadonlyMap<string, { health: McpHealthStatus }>
) {
  let healthy = 0, quarantined = 0, failing = 0
  for (const row of rows) {
    const runtime = runtimes.get(row.id)
    const status = runtime ? (runtime.initialized ? 'healthy' : 'starting') : tested.get(row.id)?.health
    if (status === 'healthy') healthy++
    if (parseGuard(row.guard_json)?.quarantine) quarantined++
    else if (status === 'unhealthy') failing++
  }
  return { total: rows.length, healthy, quarantined, failing }
}
