import { fnv1a } from '../../lib/rendererErrors'
import type { DiffComment, DiffSide } from '../../../shared/types/diff-comments'
import type { GitDiff, GitLineType } from '../../../shared/types/git'
import type { ThreadPlace } from '../../../shared/types/thread-places'
import type { PlaceGroups } from './placesModel'

type DiffHunk = GitDiff['files'][number]['hunks'][number]
export interface LineEntry {
  before?: string
  after?: string
  type: GitLineType
  content: string
  side: DiffSide
  lineNo: number
}

export function hunkLineEntries(hunk: DiffHunk): LineEntry[] {
  const headerMatch = /@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(hunk.header)
  const legacy = hunk as DiffHunk & { oldStart?: number; newStart?: number }
  let oldCur = legacy.oldStart ?? (headerMatch ? Number(headerMatch[1]) : 1)
  let newCur = legacy.newStart ?? (headerMatch ? Number(headerMatch[2]) : 1)
  const entries: LineEntry[] = (hunk.lines as ReadonlyArray<DiffHunk['lines'][number] | string>).map((raw): LineEntry => {
    if (typeof raw === 'string') {
      const type: GitLineType = raw.startsWith('+') ? 'added' : raw.startsWith('-') ? 'removed' : 'context'
      const content = raw.startsWith('+') || raw.startsWith('-') || raw.startsWith(' ') ? raw.slice(1) : raw
      if (type === 'removed') return { type, content, side: 'old', lineNo: oldCur++ }
      if (type === 'added') return { type, content, side: 'new', lineNo: newCur++ }
      oldCur++
      return { type, content, side: 'new', lineNo: newCur++ }
    }
    const side: DiffSide = raw.type === 'removed' || (raw.newLineNo == null && raw.oldLineNo != null) ? 'old' : 'new'
    const lineNo = side === 'old' ? (raw.oldLineNo ?? oldCur) : (raw.newLineNo ?? newCur)
    if (raw.type === 'removed') oldCur = lineNo + 1
    else if (raw.type === 'added') newCur = lineNo + 1
    else { oldCur = (raw.oldLineNo ?? oldCur) + 1; newCur = lineNo + 1 }
    return { type: raw.type, content: raw.content, side, lineNo }
  })
  for (const [i, entry] of entries.entries()) {
    entry.before = entries[i - 1]?.content
    entry.after = entries[i + 1]?.content
  }
  return entries
}

// Neighbouring source code is never copied into persisted review metadata.
export function contextKey(value: string | undefined): string | undefined {
  return value === undefined ? undefined : fnv1a(value)
}

export type ReviewGroup = 'task' | 'branchSwitch'
type Anchor = NonNullable<DiffComment['review']>
export type Loaded = PlaceGroups | 'failed'

export function reviewTarget(place: ThreadPlace, group: ReviewGroup, diff: GitDiff): Anchor {
  return {
    placeId: place.id, root: place.path, group, base: diff.base,
    branch: place.current?.branch ?? null, head: place.current?.commit ?? null
  }
}

function matchesTarget(a: Anchor, b: Anchor): boolean {
  return a.placeId === b.placeId && a.root === b.root && a.group === b.group &&
    a.base === b.base && a.branch === b.branch && a.head === b.head
}

/** Index only files with saved notes. Never guess between repeated snippets. */
export function resolveNotes(comments: DiffComment[], places: ThreadPlace[], groups: Record<string, Loaded>) {
  const pending: DiffComment[] = []
  const stale: DiffComment[] = []
  const visible: DiffComment[] = []
  const byId = new Map(places.map(place => [place.id, place]))
  const wanted = new Set(comments.map(note => note.side + note.lineContent))
  const index = new Map<GitDiff, Map<string, Map<string, LineEntry[]>>>()
  for (const note of comments) {
    const target = note.review
    const place = target && byId.get(target.placeId)
    const read = place && groups[place.id]
    const diff = target && read && read !== 'failed' && read.kind === 'git' ? read[target.group] : null
    let match: LineEntry | undefined
    if (target && place && diff && matchesTarget(target, reviewTarget(place, target.group, diff))) {
      let files = index.get(diff)
      if (!files) { files = new Map(); index.set(diff, files) }
      let lines = files.get(note.filePath)
      if (!lines) {
        lines = new Map()
        files.set(note.filePath, lines)
        const file = diff.files.find(item => item.path === note.filePath)
        for (const hunk of file?.hunks ?? []) {
          for (const entry of hunkLineEntries(hunk)) {
            const key = entry.side + entry.content
            if (!wanted.has(key)) continue
            const list = lines.get(key)
            if (list) list.push(entry)
            else lines.set(key, [entry])
          }
        }
      }
      const candidates = lines.get(note.side + note.lineContent) ?? []
      // Never move a note just because another occurrence has the same text.
      const original = candidates.find(row => row.lineNo === note.lineNo)
      if (original && candidates.length === 1) match = original
      else {
        const contextual = candidates.filter(row =>
          (target.before != null && contextKey(row.before) === target.before) ||
          (target.after != null && contextKey(row.after) === target.after))
        if (contextual.length === 1 && (!original || original === contextual[0])) match = contextual[0]
      }
    }
    if (match) {
      const resolved = match.lineNo === note.lineNo ? note : { ...note, lineNo: match.lineNo }
      visible.push(resolved)
      if (note.sentAt == null && !note.delivery) pending.push(resolved)
    } else if (note.sentAt == null && !note.delivery) stale.push(note)
  }
  return { pending, stale, visible }
}
