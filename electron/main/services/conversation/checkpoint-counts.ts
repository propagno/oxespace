import { countLineChanges, splitLines } from '../../../../shared/lineDiff'
import { observeNative } from './native-timing'
import { rustChat, rustChatEnabled } from './rust-chat'

interface Counts { additions: number; deletions: number }
type Destination = Partial<Counts>
interface Images { before: string; after: string }
const CHECKPOINT_RPC = 'git'

function local({ before, after }: Images, target: Destination): void {
  const result = countLineChanges(splitLines(before), splitLines(after))
  if (result) Object.assign(target, result)
}

// Keep the sample bounded. UTF-8 conversion and scheduling cost more than
// local counting for sparse or non-ASCII batches in the Electron benchmark.
function preferWorker(files: Images[], bytes: number): boolean {
  if (files.length < 16 || bytes < 128 * 1024) return false
  let units = 0
  let dense = 0
  for (const { before, after } of files) {
    units += before.length + after.length
    const sample = before.slice(0, 256)
    let pos = -1
    for (let i = 0; i < 4; i++) {
      pos = sample.indexOf('\n', pos + 1)
      if (pos < 0) break
    }
    if (pos >= 0) dense += before.length + after.length
  }
  return units === bytes && dense >= bytes * 0.75
}

function valid(value: unknown, { before, after }: Images): value is Counts | null {
  if (value === null) return true
  if (typeof value !== 'object') return false
  const { additions, deletions } = value as Counts
  // Each LF can create at most one extra line. Bound counts without splitting again.
  return Number.isSafeInteger(additions) && additions >= 0 && additions <= Math.min(131072, after.length + 1) &&
    Number.isSafeInteger(deletions) && deletions >= 0 && deletions <= Math.min(131072, before.length + 1) &&
    (additions !== 0 || deletions !== 0 || before === after)
}

/** Only the text pairs cross into the worker. Undo and metadata stay in main. */
export class CheckpointCounts {
  private readonly inProcess = rustChatEnabled('checkpoint-node')
  private readonly automatic = !this.inProcess && rustChatEnabled('checkpoint-auto')
  private readonly enabled = this.inProcess || this.automatic || rustChatEnabled(CHECKPOINT_RPC)
  private readonly files: Images[] = []
  private readonly targets: Destination[] = []
  private bytes = 0
  private retryAfter = 0

  add(target: Destination, before: string, after: string): void | Promise<void> {
    const file = { before, after }
    if (!this.enabled) return local(file, target)
    const bytes = Buffer.byteLength(before) + Buffer.byteLength(after)
    // Leave room for JSON escaping. The bridge independently checks encoded size.
    if (bytes > 1024 * 1024) return local(file, target)
    this.files.push(file)
    this.targets.push(target)
    this.bytes += bytes
    if (this.files.length >= 64 || this.bytes >= 512 * 1024) return this.flush()
  }

  async flush(): Promise<void> {
    if (!this.files.length) return
    const files = this.files.splice(0)
    const targets = this.targets.splice(0)
    const useLocal = this.automatic && !preferWorker(files, this.bytes)
    this.bytes = 0
    const report = this.inProcess || this.automatic ? observeNative('checkpoint', 'addon') : undefined
    if (useLocal) {
      report?.('ineligible')
      files.forEach((file, i) => local(file, targets[i]))
      return
    }
    // Back off only for this checkpoint. A missing/busy addon must not cost
    // a round trip for each remaining batch in the same turn.
    if (this.automatic && performance.now() < this.retryAfter) {
      report?.('busy')
      files.forEach((file, i) => local(file, targets[i]))
      return
    }
    const response = this.inProcess || this.automatic
      ? await import('./checkpoint-native').then(m => m.countNative(files)).catch(() => undefined)
      : await rustChat<unknown>(CHECKPOINT_RPC, { files }).catch(() => undefined)
    // Walk the submitted files because Array.every skips holes in a sparse response.
    if (!Array.isArray(response) || response.length !== files.length || !files.every((file, i) => valid(response[i], file))) {
      if (this.automatic) this.retryAfter = performance.now() + 1000
      report?.(response === undefined ? 'unavailable' : 'invalid')
      files.forEach((file, i) => local(file, targets[i]))
      return
    }
    report?.('returned')
    response.forEach((counts, i) => {
      if (counts) {
        targets[i].additions = counts.additions
        targets[i].deletions = counts.deletions
      }
    })
  }
}
