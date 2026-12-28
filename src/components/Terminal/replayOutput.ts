/**
 * A replay describes what was drawn. Responding to a historic cursor-position
 * request injects a second ESC[row;colR into the live PowerShell input stream.
 * Keep live writes and incremental (previously unseen) output untouched.
 */
export function replayOutput(history: string): string {
  return history.replaceAll('\x1b[6n', '').replaceAll('\x1b[?6n', '')
}
