import { opendir, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import type { MediaResolveResult } from '../../../../shared/types/media'
import { classifyMediaKind, describeMedia, parseMediaTarget, type MediaResolveContext } from './media-protocol'

// Only directory hints live for a batch. An opening always verifies the current canonical path.
async function names(dir: string, signal?: AbortSignal) {
  try {
    const set = new Set<string>()
    for await (const entry of await opendir(dir)) {
      if (signal?.aborted || set.size >= 512) return null
      set.add(entry.name.toLowerCase())
    }
    return set
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? new Set<string>() : null
  }
}

export function directoryScope(roots: readonly string[]) {
  const canonical = new Map<string, Promise<string | undefined>>()
  return async (file: string, subset: readonly string[] = roots) => {
    for (const dir of subset) {
      let value = canonical.get(dir)
      if (!value) {
        value = realpath(dir).catch(() => undefined)
        canonical.set(dir, value)
      }
      const root = await value
      if (!root) continue
      const rel = relative(root, file)
      if (!rel.startsWith('..') && !isAbsolute(rel)) return root
    }
    return undefined
  }
}

export async function resolveBatchAsync(
  targets: string[], context: MediaResolveContext, signal?: AbortSignal
): Promise<Map<string, MediaResolveResult>> {
  const results = new Map<string, MediaResolveResult>()
  const within = directoryScope(context.allowedRoots)
  const listings = new Map<string, ReturnType<typeof names>>()
  const listingFor = (dir: string) => {
    let listing = listings.get(dir)
    if (!listing && listings.size < 1024) {
      listing = names(dir, signal)
      listings.set(dir, listing)
    }
    return listing
  }
  const unique = [...new Set(targets)]
  async function lookup(target: string): Promise<MediaResolveResult> {
    const parsed = parseMediaTarget(target)
    if (!parsed) return { ok: false, kind: 'file', exists: false, name: '', reason: 'invalid' }
    const path = parsed.path
    const missing: MediaResolveResult = { ok: false, kind: classifyMediaKind(path), exists: false,
      name: basename(path), reason: 'not-found', searchedRoots: context.searchRoots }
    async function check(file: string, dir?: string): Promise<MediaResolveResult | undefined> {
      signal?.throwIfAborted()
      const real = await realpath(file).catch(() => undefined)
      if (!real) return
      const root = await within(real, dir ? [dir] : undefined)
      if (dir && !root) return
      if (!root || (dir && !await within(real))) {
        return { ok: false, kind: classifyMediaKind(real), exists: true, outsideScope: true, name: basename(real), reason: 'outside-scope' }
      }
      const info = await stat(real).catch(() => undefined)
      if (info) return describeMedia(real, root, info)
    }
    if (parsed.isAbs) return await check(path) ?? { ...missing, fullPath: path }
    const needle = path.replace(/\\/g, '/').toLowerCase()
    for (const file of context.turnPaths ?? []) {
      if (!isAbsolute(file)) continue
      if (file.replace(/\\/g, '/').toLowerCase().endsWith('/' + needle) || basename(file).toLowerCase() === basename(needle)) {
        const hit = await check(file)
        if (hit) return hit
      }
    }
    const bare = !/[\\/]/.test(path)
    for (const root of context.searchRoots) {
      for (const sub of bare ? ['', 'shots', 'screenshots', 'renders', 'artifacts', 'output', 'tmp'] : ['']) {
        signal?.throwIfAborted()
        const dir = sub ? join(root, sub) : root
        if (bare && /^[\w.@+-]+$/.test(path)) {
          const parent = await listingFor(root)
          if (sub && parent && !parent.has(sub)) continue
          const entries = sub ? await listingFor(dir) : parent
          if (entries && !entries.has(needle)) continue
        }
        const hit = await check(resolve(dir, path), root)
        if (hit) return hit
      }
    }
    return missing
  }
  let cursor = 0
  async function worker() {
    while (cursor < unique.length) {
      signal?.throwIfAborted()
      const target = unique[cursor++]
      results.set(target, await lookup(target))
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, unique.length) }, worker))
  return results
}
