import type { InternalMcpToolCallResult } from '../../../shared/types/mcp-internal'
import type { ToolContext, ToolEntry } from './tool-registry'

/**
 * The `oxespace_tools_search` entry the registry lists at startup: its descriptor only. The search itself and the tool
 * policy it applies (tool-search.ts, tool-policy.ts) load on the first call, so they stay out of the main entry, which
 * must keep 8% headroom (scripts/verify-bundle-budgets.mjs).
 */
export const DEFAULT_TOOL_SEARCH_LIMIT = 8
export const MAX_TOOL_SEARCH_LIMIT = 20
export const MAX_QUERY_CHARS = 300
export const MAX_CATEGORY_CHARS = 60

/**
 * Builds the `oxespace_tools_search` internal MCP tool for multi-provider deferred tool discovery
 * (Codex, Antigravity, and Claude).
 */
export function createToolsSearchEntry(catalogue: () => ToolEntry[]): ToolEntry {
  return {
    descriptor: {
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
    },
    requiresWorkspace: false,
    handler: async (args: unknown, ctx: ToolContext): Promise<InternalMcpToolCallResult> =>
      (await import('./tool-search')).runToolsSearch(catalogue, args, ctx)
  }
}
