// Oversized provider records commonly contain one base64 image or tool output.
// Keep the JSON envelope and bounded string prefixes. Only the normal transcript
// parser decides what counts as human text. Never splice a discarded suffix
// into the next record or let it become a new JSON key.
const PREFIX_BYTES = 128 * 1024 // > 20,000 UTF-16 units even as \uXXXX escapes
const ENVELOPE_BYTES = 1024 * 1024

export class LargeRecord {
  private readonly bytes = Buffer.allocUnsafe(ENVELOPE_BYTES)
  private length = 0
  private inside = false
  private stringBytes = 0
  private escaped = false
  private hex = 0
  private dropping = false
  private invalid = false

  constructor(public position: number) {}

  // Chunks exclude the physical newline. A discarded escape must still be
  // validated, otherwise bad data could turn into an apparently valid message.
  consume(data: Buffer): void {
    this.position += data.length
    if (this.invalid) return
    for (const byte of data) {
      if (!this.inside) {
        if (byte === 34) {
          this.inside = true
          this.stringBytes = 0
          this.dropping = false
        }
      } else if (this.hex) {
        if (!(byte >= 48 && byte <= 57 || byte >= 65 && byte <= 70 || byte >= 97 && byte <= 102)) {
          this.invalid = true
          return
        }
        this.hex--
      } else if (this.escaped) {
        this.escaped = false
        if (byte === 117) this.hex = 4
        else if (!'"\\/bfnrt'.includes(String.fromCharCode(byte))) {
          this.invalid = true
          return
        }
      } else if (byte === 34) {
        this.inside = false
        this.dropping = false
      } else {
        if (byte < 32) {
          this.invalid = true
          return
        }
        // Cut only before an entire scalar or escape, never inside one.
        if (this.stringBytes >= PREFIX_BYTES && (byte & 0xc0) !== 0x80) this.dropping = true
        if (byte === 92) this.escaped = true
      }
      if (this.inside) this.stringBytes++
      if (this.dropping) continue
      if (this.length === this.bytes.length) {
        this.invalid = true
        return
      }
      this.bytes[this.length++] = byte
    }
  }

  finish(): string {
    if (this.invalid || this.inside) {
      console.warn('[session-search] malformed or over-budget large record omitted from the search cache')
      return ''
    }
    return this.bytes.toString('utf8', 0, this.length)
  }
}
