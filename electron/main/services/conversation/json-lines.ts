/** Bounded UTF-8 JSONL framing shared by agent adapters, never ANSI parsing. */
export class JsonLinesDecoder {
  private chunks: string[] = []
  private bufferBytes = 0
  private readonly decoder = new TextDecoder('utf-8', { fatal: true })
  private failed = false

  constructor(private readonly emit: (value: unknown) => void, private readonly maxBytes = 1024 * 1024) {}

  push(chunk: Uint8Array): void {
    if (this.failed) throw new Error('Agent stream decoder is closed')
    try {
      const decoded = this.decoder.decode(chunk, { stream: true })
      this.bufferBytes += chunk.byteLength
      if (decoded) this.chunks.push(decoded)
      if (decoded.indexOf('\n') >= 0) {
        this.consume(false)
      } else if (this.bufferBytes > this.maxBytes) {
        this.checkSize(this.chunks.join(''))
      }
    } catch (error) {
      this.failed = true
      this.chunks = []
      this.bufferBytes = 0
      throw error
    }
  }

  finish(): void {
    if (this.failed) throw new Error('Agent stream decoder is closed')
    try {
      const tail = this.decoder.decode()
      if (tail) {
        this.chunks.push(tail)
        this.bufferBytes += Buffer.byteLength(tail, 'utf8')
      }
      this.consume(true)
    } finally {
      this.failed = true
      this.chunks = []
      this.bufferBytes = 0
    }
  }

  private consume(final: boolean): void {
    if (this.chunks.length === 0) return
    const combined = this.chunks.length === 1 ? this.chunks[0] : this.chunks.join('')
    this.chunks = []
    let start = 0
    let newline: number
    while ((newline = combined.indexOf('\n', start)) >= 0) {
      const line = combined.slice(start, newline)
      start = newline + 1
      this.parse(line)
    }
    const remainder = start > 0 ? combined.slice(start) : combined
    if (final) {
      this.bufferBytes = 0
      if (remainder.trim()) this.parse(remainder)
      return
    }
    if (remainder) {
      this.chunks.push(remainder)
      this.bufferBytes = Buffer.byteLength(remainder, 'utf8')
      if (this.bufferBytes > this.maxBytes) this.checkSize(remainder)
    } else {
      this.bufferBytes = 0
    }
  }

  private checkSize(line: string): void {
    if (Buffer.byteLength(line, 'utf8') > this.maxBytes) throw new Error('Agent protocol message exceeds size limit')
  }

  private parse(line: string): void {
    this.checkSize(line)
    if (!line.trim()) return
    let value: unknown
    try { value = JSON.parse(line) } catch { throw new Error('Invalid JSON in agent protocol stream') }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected agent protocol object')
    this.emit(value)
  }
}
