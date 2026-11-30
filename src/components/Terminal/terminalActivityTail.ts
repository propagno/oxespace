import { useTerminalStore } from '../../store/terminal.store'

/**
 * OXE-564 · The pane title and the sidebar preview come from a bounded tail of each PTY chunk (terminal.store.ts,
 * ACTIVITY_TAIL_CHARS). A plain `slice(-512)` could start inside an escape sequence (`\x1b[12;1H` cut to `2;1H`), and a
 * PTY chunk can end inside one, so the next chunk starts with its rest: stripTerminalControl no longer sees the ESC and
 * `;1H├──` reached the title. Here the tail starts on a character and escape-sequence boundary, and a sequence split
 * across chunks is carried into the next one, so the store only ever gets whole sequences.
 */
export const ACTIVITY_TAIL_CHARS = 512 // terminal.store.ts slices at the same size
/** A sequence longer than this (a huge OSC) is dropped rather than carried. */
const MAX_ESCAPE_CHARS = 4_096

/** Index right after the escape sequence starting at `i` (an ESC), or -1 when it is not terminated yet. */
export function escapeSequenceEnd(s: string, i: number): number {
  const kind = s.charCodeAt(i + 1)
  if (Number.isNaN(kind)) return -1
  if (kind === 0x5b) { // CSI: ESC [ params intermediates final
    let j = i + 2
    while (j < s.length) {
      const c = s.charCodeAt(j)
      if (c >= 0x40 && c <= 0x7e) return j + 1
      if (c < 0x20 || c > 0x3f) return j // malformed: stop before it
      j++
    }
    return -1
  }
  if (kind === 0x5d || kind === 0x50 || kind === 0x58 || kind === 0x5e || kind === 0x5f) { // OSC, DCS, SOS, PM, APC
    for (let j = i + 2; j < s.length; j++) {
      const c = s.charCodeAt(j)
      if (c === 0x07) return j + 1
      if (c === 0x1b) return s.charCodeAt(j + 1) === 0x5c ? j + 2 : (j + 1 < s.length ? j : -1)
    }
    return -1
  }
  if (kind >= 0x20 && kind <= 0x2f) return i + 3 <= s.length ? i + 3 : -1 // ESC ( B and other charset designations
  return i + 2
}

/** The last `max` characters of `raw`, never starting inside an escape sequence or a surrogate pair. */
export function safeTerminalTail(raw: string, max = ACTIVITY_TAIL_CHARS): string {
  if (raw.length <= max) return raw
  let start = raw.length - max
  const esc = raw.lastIndexOf('\x1b', start - 1)
  if (esc >= 0 && start - esc <= MAX_ESCAPE_CHARS) {
    const end = escapeSequenceEnd(raw, esc)
    start = Math.max(start, end < 0 ? raw.length : end)
  }
  const code = raw.charCodeAt(start)
  if (code >= 0xdc00 && code <= 0xdfff) start++
  return raw.slice(start)
}

/** Splits off an escape sequence the chunk ends inside: [complete part, unterminated rest]. */
export function splitTrailingEscape(data: string): [string, string] {
  const esc = data.lastIndexOf('\x1b')
  if (esc < 0 || escapeSequenceEnd(data, esc) >= 0) return [data, '']
  const rest = data.slice(esc)
  return [data.slice(0, esc), rest.length <= MAX_ESCAPE_CHARS ? rest : '']
}

const carried = new Map<string, string>()

/** Feeds one PTY chunk to the pane's activity (title, sidebar preview, working state) with whole sequences only. */
export function reportPaneActivity(
  paneId: string,
  chunk: string,
  update: (paneId: string, data: string) => void = (id, data) => useTerminalStore.getState().updateActivity(id, data)
): void {
  const pending = carried.get(paneId)
  const [complete, rest] = splitTrailingEscape(pending ? pending + chunk : chunk)
  if (rest) carried.set(paneId, rest)
  else if (pending !== undefined) carried.delete(paneId)
  const tail = safeTerminalTail(complete)
  if (tail) update(paneId, tail)
}
