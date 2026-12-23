// Estimate immutable renderer data once on cache admission. Count UTF-16,
// object headers and references conservatively, without serializing contents.
// Reject pathological nesting or object counts before a walk can stall a frame.
export function estimateThreadBytes(value: unknown, budget: number): number {
  let objects = 0
  function visit(item: unknown, depth: number, remaining: number): number {
    if (typeof item === 'string') return 24 + 2 * item.length
    if (item === null || typeof item !== 'object') return 8
    if (depth > 80 || ++objects > 32_768) return Infinity
    let bytes = 48
    if (Array.isArray(item)) {
      bytes += 8 * item.length
      for (const child of item) {
        if (bytes > remaining) break
        bytes += visit(child, depth + 1, remaining - bytes)
      }
    } else {
      for (const key in item) {
        if (bytes > remaining) break
        bytes += 8 + key.length * 2 + visit((item as Record<string, unknown>)[key], depth + 1, remaining - bytes)
      }
    }
    return bytes
  }
  return visit(value, 0, budget)
}
