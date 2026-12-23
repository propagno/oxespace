import type { McpToolDescriptor } from '../../../shared/types/mcp'

export interface McpToolPage {
  tools?: McpToolDescriptor[]
  nextCursor?: string
}

// A cursor belongs to a single connection and grant. Build a complete snapshot
// before passing it to pin verification. Never publish a partial or cyclic list.
export async function collectToolPages(
  request: (params: { cursor?: string }) => Promise<McpToolPage>
): Promise<McpToolDescriptor[]> {
  const cursors = new Set<string>()
  const names = new Set<string>()
  const tools: McpToolDescriptor[] = []
  let cursor: string | undefined
  let bytes = 0
  do {
    const page = await request(cursor === undefined ? {} : { cursor })
    if (!Array.isArray(page?.tools)) throw new Error('Invalid MCP tools/list page.')
    bytes += Buffer.byteLength(JSON.stringify(page.tools))
    if (bytes > 16 * 1024 * 1024) throw new Error('MCP tool catalog exceeds the discovery byte budget.')
    for (const tool of page.tools) {
      if (typeof tool?.name !== 'string' || !tool.name || names.has(tool.name)) {
        throw new Error('Missing or duplicate MCP tool name.')
      }
      names.add(tool.name)
      tools.push(tool)
    }
    cursor = page.nextCursor
    if (cursor !== undefined) {
      if (typeof cursor !== 'string' || !cursor || cursor.length > 8192 || cursors.has(cursor)) {
        throw new Error('Invalid or repeated MCP tools/list cursor.')
      }
      if (cursors.size >= 255) throw new Error('MCP tools/list pagination limit exceeded.')
      cursors.add(cursor)
    }
  } while (cursor !== undefined)
  return tools
}
