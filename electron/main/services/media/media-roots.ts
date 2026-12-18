import { access } from 'node:fs/promises'
import type { MediaResolveContext } from './media-protocol'

// Snapshot candidates for one gallery request only. Preserve search order even
// if the filesystem answers out of order. Authorization still runs in the
// resolver and again in the protocol handler before opening any file.
export async function existingMediaRoots(
  candidates: Pick<MediaResolveContext, 'searchRoots' | 'allowedRoots'>,
  probe: (path: string) => Promise<void> = access
): Promise<MediaResolveContext> {
  const { allowedRoots, searchRoots } = candidates
  const found = new Set<string>()
  let cursor = 0
  async function worker() {
    while (cursor < allowedRoots.length) {
      const path = allowedRoots[cursor++]
      try { await probe(path); found.add(path) } catch { /* Missing or inaccessible root. */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, allowedRoots.length) }, worker))
  return { searchRoots: searchRoots.filter(path => found.has(path)), allowedRoots: allowedRoots.filter(path => found.has(path)) }
}
