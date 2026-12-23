import type { InternalMcpToolCallResult } from '../../../shared/types/mcp-internal'
import { DEFAULT_TOOL_OUTPUT_LIMIT, MAX_RETAINED_BYTES, retainToolOutput } from './tool-result-bound'
import { fenceUntrusted } from './untrusted-output'
export { readPage } from './tool-result-bound'

const MAX_MEDIA_BYTES = 8 * 1024 * 1024
const boundary = (text: string, index: number) => {
  const code = text.charCodeAt(index)
  return code >= 0xdc00 && code <= 0xdfff ? index - 1 : index
}

export function dataOf(result: InternalMcpToolCallResult): unknown {
  const values = result.content.map(block => {
    if (block.type !== 'text') return { type: block.type, mimeType: block.mimeType }
    try { return JSON.parse(block.text) as unknown } catch { return block.text }
  })
  return values.length === 1 ? values[0] : values
}

export async function projectResult(name: string, args: unknown, input: InternalMcpToolCallResult,
  operationId: string, root?: string, limit = DEFAULT_TOOL_OUTPUT_LIMIT, recoveryTool = 'oxespace_operations') {
  const result = fenceUntrusted(name, args, input)
  const full = result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
  const images = result.content.filter(block => block.type === 'image')
  const mediaBytes = images.reduce((n, image) => n + Buffer.byteLength(image.data, 'base64'), 0)
  const totalBytes = Buffer.byteLength(full)
  const truncated = full.length > limit || mediaBytes > MAX_MEDIA_BYTES
  let resultRef: string | undefined
  if (truncated) {
    if (root && full.length > limit && totalBytes <= MAX_RETAINED_BYTES && !input.isError) {
      try {
        resultRef = await retainToolOutput(root, full)
      } catch { /* A projection failure cannot turn a committed effect into a retry. */ }
    }
    const preview = Math.min(Math.floor(limit / 5), 6000)
    const summary = {
      truncated: true, operationId, totalBytes, mediaBytes,
      head: full.slice(0, boundary(full, preview)),
      tail: full.length > preview ? full.slice(boundary(full, Math.max(preview, full.length - preview))) : '',
      recovery: resultRef ? recoveryTool + ' action=result offset=0 (UTF-8 bytes)' : 'Full text not retained under the current size or access policy.',
      ...(mediaBytes > MAX_MEDIA_BYTES ? { mediaOmitted: true, reason: 'Media exceeds the 8 MiB response limit.' } : {})
    }
    result.content = [{ type: 'text', text: JSON.stringify(summary) }, ...(mediaBytes > MAX_MEDIA_BYTES ? [] : images)]
  }
  const structuredContent = { operationId, data: dataOf(result), truncated }
  return { result: { ...result, structuredContent }, resultRef }
}
