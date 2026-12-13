import { channel } from 'node:diagnostics_channel'

const metrics = channel('oxespace.chat.native')
type Operation = 'events' | 'git' | 'history' | 'text' | 'checkpoint' | 'resources'
type Route = 'rpc' | 'addon' | 'monitor'
type Result = 'returned' | 'unavailable' | 'busy' | 'oversize' | 'failed' | 'invalid' | 'ineligible'

/** Do not retain payloads, identifiers, error strings or unbounded samples. */
export function observeNative(operation: Operation, route: Route) {
  if (!metrics.hasSubscribers) return
  const started = performance.now()
  return (result: Result) => {
    metrics.publish({ operation, route, result, elapsedMs: performance.now() - started })
  }
}
