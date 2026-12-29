import type { ThreadSnapshot } from '../../shared/types/thread'

// Keep two warm pages. Older rows stay pinned during reading, selection and search.
// The live delta protocol addresses slots from the tail, so eviction may only
// remove a contiguous prefix. Keep cursors and IDs, never old snapshot references.
const WARM_PAGES = 2
const history = Symbol('renderer history retention')
type Boundary = { before: number; epoch: string; turnIds: Set<string>; lastSequence: number }
type Window = ThreadSnapshot & { [history]?: { warm: number; boundary?: Boundary } }

export function rememberEarlierPage(previous: Window, next: Window): void {
  if (!previous.turnWindow || !previous.sync || previous.page?.before === undefined ||
      previous.page.live === undefined || next.events.length <= previous.events.length) return
  const warm = previous[history]?.warm ?? 0
  if (warm < WARM_PAGES) {
    next[history] = { warm: warm + 1 }
    return
  }
  // The database knows implicit event owners that the payload alone cannot
  // reconstruct. Preserve all turns of the window at this exact page boundary.
  next[history] = previous[history]?.boundary ? previous[history] : {
    warm,
    boundary: {
      before: previous.page.before, epoch: previous.sync.epoch,
      turnIds: new Set(previous.turns?.map(turn => turn.id)),
      lastSequence: previous.turns?.at(-1)?.sequence ?? 0
    }
  }
}

export function carryEarlierPages(previous: Window, next: Window): void {
  if (previous[history] && next.turnWindow && previous.sync?.epoch === next.sync?.epoch) next[history] = previous[history]
}

export function hasReleasableHistory(snapshot: Window | null): boolean {
  return Boolean(snapshot?.[history]?.boundary)
}

export function releaseEarlierPages(snapshot: Window): ThreadSnapshot {
  const boundary = snapshot[history]?.boundary
  const page = snapshot.page
  if (!boundary || !snapshot.turnWindow || snapshot.sync?.epoch !== boundary.epoch || page?.live === undefined) return snapshot
  // Live slots start at zero. Imported slots are negative, including when
  // the last read exhausted history and no longer supplied a before cursor.
  const start = page.live - snapshot.events.length
  const drop = boundary.before - start
  if (drop <= 0 || drop >= snapshot.events.length || (page.before !== undefined && page.before !== start)) return snapshot
  const events = snapshot.events.slice(drop)
  const retain = new Set(boundary.turnIds)
  for (const event of events) {
    if ('turnId' in event && event.turnId) retain.add(event.turnId)
    if (event.type === 'message' && event.role === 'user') retain.add(event.id)
  }
  const turns = snapshot.turns?.filter(turn => retain.has(turn.id) || turn.sequence > boundary.lastSequence ||
    turn.status === 'running' || snapshot.deliveries?.[turn.id])
  const result: Window = {
    ...snapshot, events, turns,
    page: { ...page, hasMore: true, before: boundary.before },
    [history]: { warm: WARM_PAGES }
  }
  return result
}
