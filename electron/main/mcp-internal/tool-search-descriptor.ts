import type { ToolEntry } from './tool-registry'

/**
 * OXE-505 · What `oxespace_tools_search` declares, apart from its search (tool-search.ts, loaded on its first call), so
 * the tool registry lists it without pulling the search and the tool policy into the main entry.
 */
export const DEFAULT_TOOL_SEARCH_LIMIT = 8
export const MAX_TOOL_SEARCH_LIMIT = 20
export const MAX_QUERY_CHARS = 300
export const MAX_CATEGORY_CHARS = 60

export const TOOLS_SEARCH_DESCRIPTOR: ToolEntry['descriptor'] = {
  name: 'oxespace_tools_search',
  description: 'Search available OXESpace and connected workspace MCP tools by keywords or category. Returns compact tool names, descriptions and parameter summaries so you can discover tools on demand without loading every schema up front.',
  inputSchema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        maxLength: MAX_QUERY_CHARS,
        description: 'Keywords or tool name fragment to search for (for example "git diff", "database", "preview", "worktree").'
      },
      category: {
        type: 'string',
        maxLength: MAX_CATEGORY_CHARS,
        description: 'Optional tool group or MCP server name filter (for example app, data, preview, orchestration, code, or an external server name).'
      },
      includeExternal: {
        type: 'boolean',
        description: 'Include tools from enabled, trusted workspace MCP servers. Default true.'
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_TOOL_SEARCH_LIMIT,
        description: `Maximum number of matching tools to return (1-${MAX_TOOL_SEARCH_LIMIT}, default ${DEFAULT_TOOL_SEARCH_LIMIT}).`
      }
    },
    additionalProperties: false
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  }
}
