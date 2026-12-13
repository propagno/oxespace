import { observeNative } from './native-timing'

type Batch = 'events' | 'git' | 'history' | 'text'

/** An explicit list replaces the default routes. */
export function rustChatEnabled(operation: Batch | 'resources' | 'checkpoint-node' | 'checkpoint-auto'): boolean {
  const flags = (process.env.OXE_RUST_CHAT ?? 'resources').split(',').map(flag => flag.trim())
  return flags.includes('all') || flags.includes(operation)
}

const busy = new Set<Batch>()
export async function rustChat<T>(operation: Batch, input: unknown): Promise<T | undefined> {
  if (!rustChatEnabled(operation)) return
  const report = observeNative(operation, 'rpc')
  if (busy.has(operation)) { report?.('busy'); return }
  busy.add(operation)
  try {
    const { getActivePtyDaemonClient } = await import('../terminal/daemon-pty-module')
    const client = getActivePtyDaemonClient()
    if (!client) { report?.('unavailable'); return }
    if (Buffer.byteLength(JSON.stringify(input)) > 2 * 1024 * 1024) { report?.('oversize'); return }
    const response = await client.requestRpc<T>({ type: 'chatBatch', operation, input }, operation === 'events' ? 40 : 1500)
    report?.(response === undefined ? 'unavailable' : 'returned')
    return response
  } catch {
    report?.('failed')
    // Older daemons, disconnects and timeouts all retain local behavior.
    return undefined
  } finally { busy.delete(operation) }
}
