/**
 * Settings › Tools (F10): the groups of OXESpace MCP tools a conversation is offered, how each is offered in a project,
 * and what each costs. The same groups apply to Thread conversations and to agents in Code terminals (B2.2), and the
 * cost is computed by the same code the CI budget test uses (T8).
 */
import type { MessageCode } from '../messages'

/**
 * The groups. `team` and `worker` follow the conversation's role; `code` is the Code terminal's own, always on there and
 * never offered to an OxeChat conversation.
 */
export const MCP_TOOL_GROUP_IDS = ['core', 'factory', 'orchestration', 'data', 'docs', 'preview', 'android', 'app', 'team', 'worker', 'channel', 'code'] as const
export type McpToolGroupId = typeof MCP_TOOL_GROUP_IDS[number]

/**
 * Groups a project can switch between modes. `core` is always on; `team`, `worker` and `code` follow the role.
 * `preview` holds the Web Preview and Android device tools (OXE-108); they left `docs`, which keeps its id so a saved
 * configuration that names it still reads, and holds nothing for now.
 * `android` holds the Android emulator and app lifecycle tools (OXE-111).
 */
export const CONFIGURABLE_MCP_TOOL_GROUPS = ['factory', 'orchestration', 'data', 'docs', 'preview', 'android', 'app'] as const satisfies readonly McpToolGroupId[]
export type ConfigurableMcpToolGroup = typeof CONFIGURABLE_MCP_TOOL_GROUPS[number]

/**
 * `always`: offered from the start, definitions included. `on-demand`: with tool search (Claude with
 * `ENABLE_TOOL_SEARCH=true`) only the names are sent until Claude loads a definition; Codex loads MCP definitions as it
 * needs them, so it is offered every group that is not off from the start; Claude without tool search turns the group on
 * with `oxespace_tools_enable`. `off`: never offered, in OxeChat, in Code terminals or through the workspace's
 * `.mcp.json`, and a session cannot turn it on.
 */
export const MCP_TOOL_GROUP_MODES = ['always', 'on-demand', 'off'] as const
export type McpToolGroupMode = typeof MCP_TOOL_GROUP_MODES[number]

/**
 * A configurable group's mode when the project does not name it. `preview` starts on, so an agent without tool search
 * (a Code terminal's Claude with tool search off) sees the Web Preview and device tools; the others wait on demand.
 * Turning `docs` off, or the 1.3 list form, does not touch `preview`: only naming `preview` does.
 */
export const MCP_TOOL_GROUP_DEFAULT_MODES: Readonly<Record<ConfigurableMcpToolGroup, McpToolGroupMode>> = {
  factory: 'on-demand', orchestration: 'on-demand', data: 'on-demand', docs: 'on-demand', preview: 'always', android: 'on-demand', app: 'on-demand'
}

/** Estimated size of what a provider receives. Tokens are an estimate from characters (`CHARS_PER_TOKEN`); the page labels them so. */
export interface McpToolCost {
  chars: number
  tokens: number
}

export interface McpToolGroupCost {
  claude: {
    /** Every definition of the group, sent with each request. */
    loaded: McpToolCost
    /** The fixed cost on demand: the tool names only. */
    deferred: McpToolCost
  }
  /** Codex loads definitions as it needs them: a group costs its definitions once Codex loads them. */
  codex: { loaded: McpToolCost }
}

export interface McpToolGroupInfo {
  id: McpToolGroupId
  tools: string[]
  mode: McpToolGroupMode
  /** Where the mode comes from: the app's default, the project's `oxe.yaml`, or the conversation's role. */
  source: 'default' | 'project' | 'role'
  configurable: boolean
  cost: McpToolGroupCost
}

export interface McpToolGroupsReport {
  /** Planned definitions before authorization, never billed provider usage. */
  profiles?: Array<{ profile: 'catalog' | 'project' | 'codex' | 'claude' | 'compact'; tools: number; bytes: number }>
  /** The project the modes are read from; `null` for the app's defaults. */
  rootPath: string | null
  /**
   * The project's `oxe.yaml`: `missing` (the app's defaults apply), `valid`, or `invalid` (it cannot be read as
   * settings; `effectiveFrom` says what applies until it is fixed by hand, and `setToolGroupMode` refuses with
   * `mcp.toolGroups.invalidYaml`). Always `missing` when `rootPath` is `null`.
   */
  oxeYaml: 'missing' | 'valid' | 'invalid'
  /**
   * Where `groups[].mode` comes from; they are always the modes enforcement uses. `file` unless `oxeYaml` is `invalid`;
   * then `last-valid` (the last valid or accepted version stays in force, so a broken file never turns an `off` back
   * on) or `defaults` (the file was never valid: the app's defaults apply).
   */
  effectiveFrom: 'file' | 'last-valid' | 'defaults'
  /**
   * B7.4 · The project's `oxe.yaml` changed outside OXESpace and its tool modes are not accepted: `groups` show the
   * accepted modes, which apply meanwhile, and `setToolGroupMode` refuses with `policy.change.pending`. `null` when the
   * file is the accepted version. Answered with `policy.acceptChange` / `policy.reviewChange`.
   */
  pendingChange?: import('../policy').PolicyChangeStatus | null
  groups: McpToolGroupInfo[]
  totals: {
    /** What a conversation that asks for nothing extra sends (Claude). */
    plainConversation: McpToolCost
    /** Every configurable group on demand, the fixed cost included (Claude). */
    everythingOnDemand: McpToolCost
  }
}

export interface McpToolGroupsApi {
  toolGroups?(input?: { rootPath?: string }): Promise<McpToolGroupsReport>
  /**
   * Writes the group's mode to the project's `oxe.yaml` (`thread.tools`), inside the registered workspace only, from the
   * app's window only, and records it in the audit. The person's choice: never an MCP tool. Reading and writing both
   * need a project OXESpace knows. A refusal rejects with an error whose message is one of
   * `MCP_TOOL_GROUPS_REFUSAL_CODES` (a C3 code the window turns into words); any other message is an invalid request.
   */
  setToolGroupMode?(input: { rootPath: string; group: ConfigurableMcpToolGroup; mode: McpToolGroupMode }): Promise<McpToolGroupsReport>
  /** B7.3: what each MCP tool of a project needs before it runs (OXESpace's and other servers'). */
  toolRules?(input: { rootPath: string }): Promise<McpToolRule[]>
  /**
   * Sets one tool's rule in the project, from the app's window only, and records it in the audit. The person's choice:
   * never an MCP tool. A refusal rejects with an error whose message is one of `MCP_TOOL_RULE_REFUSAL_CODES` (a C3
   * message code the window turns into words): `allow` on an OXESpace tool of the confirm level, a rule from the user or
   * managed layer, or a project policy file that is not valid. Any other message is an invalid request.
   */
  setToolRule?(input: { rootPath: string; server: string; tool: string; decision: McpToolDecision }): Promise<McpToolRule[]>
}

/** Per tool: run without asking, ask the person (the default), or never run. */
export const MCP_TOOL_DECISIONS = ['allow', 'ask', 'deny'] as const
export type McpToolDecision = typeof MCP_TOOL_DECISIONS[number]

/** Why `setToolRule` refused: the error's message, a message code of `shared/messages.ts`. */
export const MCP_TOOL_RULE_REFUSAL_CODES = ['mcp.toolRule.confirmLevel', 'mcp.toolRule.locked', 'mcp.toolRule.invalidPolicy', 'policy.change.pending', 'project.file.changedMeanwhile'] as const satisfies readonly MessageCode[]
export type McpToolRuleRefusalCode = typeof MCP_TOOL_RULE_REFUSAL_CODES[number]

export const isMcpToolRuleRefusal = (message: unknown): message is McpToolRuleRefusalCode =>
  (MCP_TOOL_RULE_REFUSAL_CODES as readonly unknown[]).includes(message)

/**
 * One tool's rule, and where it holds. `deny` is a `tool.use` rule in the project's `.oxespace/policy.json`: it holds
 * everywhere (OxeChat conversations, OxeCode terminals and MCP). `allow` is a project permission rule: it holds for
 * OxeChat conversations, while agents in OxeCode terminals follow their own CLI's permissions. `ask` is no rule.
 */
export interface McpToolRule {
  /**
   * The MCP server's key, `oxespace-delegation` for OXESpace's own tools. A configured server's is its `McpServer.key`
   * (`serverKey(name)`, suffixed when two servers normalize alike), so the window can group rows under the servers it lists.
   */
  server: string
  tool: string
  decision: McpToolDecision
  /**
   * Where the deciding rule lives; `default` when there is none. A user or managed rule cannot be changed here. `reads`:
   * no rule, and one of OXESpace's read-only lookups that "Auto-approve reads" allows (T53); it asks only when that
   * setting is off, so the row offers allow or block.
   */
  source: 'project' | 'user' | 'managed' | 'default' | 'reads'
  editable: boolean
  /**
   * The decisions the person may pick for this row: none when it is not editable, `ask` and `deny` for an OXESpace tool
   * of the confirm level, otherwise all three.
   */
  allowedDecisions: McpToolDecision[]
  /** An OXESpace tool with an action of the confirm level: it asks the person every time, so it is never `allow`. */
  confirmLevel: boolean
  scope: 'everywhere' | 'oxechat' | null
}

/** Why `toolGroups` or `setToolGroupMode` refused: the error's message, a message code of `shared/messages.ts`. */
export const MCP_TOOL_GROUPS_REFUSAL_CODES = ['mcp.toolGroups.unknownProject', 'mcp.toolGroups.invalidYaml', 'mcp.toolGroups.notMapping',
  'mcp.toolGroups.inlineThread', 'mcp.toolGroups.unsafeEdit', 'project.file.changedMeanwhile', 'policy.change.pending'] as const satisfies readonly MessageCode[]
export type McpToolGroupsRefusalCode = typeof MCP_TOOL_GROUPS_REFUSAL_CODES[number]

export const isMcpToolGroupsRefusal = (message: unknown): message is McpToolGroupsRefusalCode =>
  (MCP_TOOL_GROUPS_REFUSAL_CODES as readonly unknown[]).includes(message)

/**
 * Characters per token of OXESpace tool definitions, measured in a real Claude session on 2026-10-30 (T8, see
 * docs/validation/tool-groups-cost-1.4.md: 47,411 characters of definitions were 19,875 tokens). The one place to
 * recalibrate when the tokenizer changes.
 */
export const CHARS_PER_TOKEN = 2.4

export const estimateTokens = (chars: number): number => Math.ceil(chars / CHARS_PER_TOKEN)
