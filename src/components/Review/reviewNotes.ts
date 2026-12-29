import type { DiffComment, DiffSide } from '../../../shared/types/diff-comments'
import { formatDiffComments } from '../../../shared/types/diff-comments'
import type { GitDiffFile, GitDiffLine } from '../../../shared/types/git'

export type ReviewNote = DiffComment & {
  checkout?: string
  endLine?: number
  resolvedAt?: number
  revision?: number
}

export function inCheckout(note: ReviewNote, workspaceId: string, rootPath: string): boolean {
  return note.workspaceId === workspaceId && !note.review && (!note.checkout || note.checkout === rootPath)
}

export function lineRange(lines: GitDiffLine[], side: DiffSide, start: number): string[] {
  const result: string[] = []
  for (const line of lines) {
    const n = side === 'new' ? line.newLineNo : line.oldLineNo
    if (n == null || n < start) continue
    if (n !== start + result.length) break
    result.push(line.content)
    if (result.length >= 200) break
  }
  return result
}

// Keep the source line in the note until a person accepts the new location.
// Missing files and duplicate candidates cannot be reanchored automatically.
export function locateNote(note: ReviewNote, file?: GitDiffFile): number | null {
  if (!file || file.path !== note.filePath) return null
  const count = (note.endLine ?? note.lineNo) - note.lineNo + 1
  if (count < 1 || count > 200) return null
  const first = note.lineContent.split('\n', 1)[0]
  const found = new Set<number>()
  for (const hunk of file.hunks) {
    const lines = hunk.lines.filter(line => (note.side === 'new' ? line.newLineNo : line.oldLineNo) != null)
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].content !== first) continue
      const line = note.side === 'new' ? lines[i].newLineNo : lines[i].oldLineNo
      if (line == null) continue
      const selected = lineRange(lines.slice(i, i + count), note.side, line)
      if (selected.length === count && selected.join('\n') === note.lineContent) {
        if (line === note.lineNo) return line
        found.add(line)
      }
    }
  }
  return found.size === 1 ? [...found][0] : null
}

export function formatReviewNotes(notes: ReviewNote[]): string {
  return formatDiffComments(notes.map(note => note.endLine && note.endLine > note.lineNo
    ? { ...note, body: '[L' + note.lineNo + '–L' + note.endLine + '] ' + note.body } : note))
}

export function locateText(note: ReviewNote, text: string): number | null {
  const lines = text.split(/\r?\n/)
  const source = note.lineContent.split('\n')
  if (!source.length || source.length !== (note.endLine ?? note.lineNo) - note.lineNo + 1) return null
  const matches = (index: number) => source.every((value, offset) => lines[index + offset] === value)
  if (matches(note.lineNo - 1)) return note.lineNo
  let found: number | null = null
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] !== source[0] || !matches(i)) continue
    if (found !== null) return null
    found = i + 1
  }
  return found
}
