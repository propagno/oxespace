import type { AgentProfile } from '../../shared/types/agent'
import type { Workspace, WorkspacePane } from '../../shared/types/workspace'
import { i18n } from '../i18n'

const tc = i18n.getFixedT(null, 'code')

/** 'needs-decision' is an agent stopped on an approval or a question; 'awaiting' is one that finished its turn. */
export type PaneDisplayTone = 'thinking' | 'needs-decision' | 'awaiting' | 'idle' | 'error' | 'exited' | 'starting'

/**
 * Where a pane's status comes from (UX-07): the main process's lifecycle (read from the agent's hooks or
 * its screen), the agent's own hook report, or a guess from output timing. Null when the terminal process
 * itself decides (starting, exited, error).
 */
export type PaneStatusOrigin = 'lifecycle' | 'screen' | 'hook' | 'heuristic'

export interface PaneDisplayTerminalState {
  status: 'idle' | 'starting' | 'running' | 'exited' | 'error'
  error: string | null
  lastActivityAt: number | null
  lastOutput: string | null
  lastIntent: string | null
  lastIntentAt: number | null
  isWorking: boolean
  hasUnread: boolean
  /**
   * Status reported by the agent's own lifecycle hooks (see AgentHookServer).
   * Absent when hooks are not installed or the agent has not reported; the
   * output-timing heuristic then decides.
   */
  hookState?: 'working' | 'waiting' | 'done' | null
  hookAt?: number | null
  /** Lifecycle state from the main process (hooks + screen manifests); outranks hookState and timing. */
  agentState?: import('../../shared/types/agent-state').AgentLifecycleState | null
  /** What the lifecycle state was read from, as the agent-state event names it ('hook', 'screen', ...). */
  agentSource?: string | null
  /** Manifest id of the agent reported at runtime (e.g. 'claude', 'codex', 'gemini'). */
  agentName?: string | null
  /** Live OSC 633/133 shell command state when available. */
  shellCommand?: import('../../shared/types/ipc/terminal').ShellCommandState | null
}

export interface PaneDisplayState {
  title: string
  /** A plain shell's last command: a hint beside its name, never the name itself. Null for agents and renamed panes. */
  lastCommand: string | null
  subtitle: string
  meta: string
  statusLabel: string
  statusTone: PaneDisplayTone
  /** Human-facing name for the header chip (e.g. "Codex", "PowerShell"). */
  providerLabel: string
  /** Stable key for CSS (e.g. "codex", "shell", "claude"). */
  providerKey: string
  branchLabel: string | null
  attentionReason: string | null
  statusOrigin: PaneStatusOrigin | null
  /** Plain-language origin for titles and screen readers; null with no origin. */
  originLabel: string | null
  /** A guess rather than a report: drawn weaker so it is not read as certain. */
  statusEstimated: boolean
}

// Patterns that match agent CLI boilerplate or shell echo — never the user's
// actual intent. Anything matched here is dropped during preview sanitization,
// so the sidebar/header doesn't end up titled "Tip: /skills" while the user
// is actually working on something else.
//
// When adding a new pattern, also add a row to paneDisplay.test.ts under
// "sanitizeTerminalPreview drops…" so future contributors don't silently
// reintroduce a leak by tweaking the regex.
const USELESS_PATTERNS = [
  /^copilot v[\d.]+ uses ai\.?$/i,
  /^check for mistakes\.?$/i,
  /^terminal$/i,
  /^shell$/i,
  /^powershell$/i,
  /^cmd$/i,
  /^claude code v[\d.]+/i,
  /^sonnet\s+[\d.]+/i,
  /^opus\s+[\d.]+/i,
  /^haiku\s+[\d.]+/i,
  /^all permissions are now enabled/i,
  /^do you trust the files in this folder\??$/i,
  /^confirm folder trust$/i,
  /^reading untrusted files/i,
  /^executing untrusted code is unsafe/i,
  /^select-object/i,
  /^get-content/i,
  /^cd\s+[a-z]:\\/i,
  // Copilot "Tip:" lines — these are surfaced by the CLI itself, not the user.
  // Catches "Tip: /skills", "Tip: try /commands", "Tip: use Ctrl+/", etc.
  /^tip:\s+/i,
  // Generic "session resumed", "session started" banners.
  /^session\s+(started|resumed|restored)/i,
  // Claude Code idle prompts that print after compaction or context reset.
  /^waiting for your input/i,
  /^how can i help/i,
  // Empty role headers from JSONL replay or copy/paste.
  /^(human|assistant|user|system):\s*$/i,
  // Bare welcome banners ("Welcome to GitHub Copilot CLI", etc).
  /^welcome to /i,
  // PowerShell prompts that slip through when sanitizer didn't strip the line.
  /^ps [a-z]:\\.*>\s*$/i,
  // Claude Code stale-session resume picker TUI prompts.
  /^resume this conversation\??$/i,
  /^this conversation has been inactive/i,
  /\bbeen\s*inactive\s*for\b/i,
  /^[>❯▸›]?\s*\d+\.\s*(resume this conversation|start a new conversation)/i,
  // TUI shortcut footers, trust dialogs, spinners & model/effort chrome (never a semantic title).
  /[\u2800-\u28FF]/,
  /^\d+$/,
  /enter\s*to\s*(?:confirm|select|submit|continue|accept|proceed)\b/i,
  /esc\s*to\s*(?:cancel|close|exit|dismiss|interrupt|back)\b/i,
  /yes,\s*i\s*trust/i,
  /\bsigning\s+in\b/i,
  /\bnavigate\b.*(?:select|confirm|cancel|enter|esc|↑|↓)/i,
  /^[·•]\s*/,
  /\bfor\s+shortcuts\b/i,
  /\bauto\s*[·•]/i,
  /[·•]\s*(?:low|medium|high|auto|fast|default|thinking|effort|mode|shortcuts)\b/i,
  /^(?:gemini|claude|gpt|o[134]|sonnet|opus|haiku)\s+[\d.]+.*(?:[·•]|\b(?:high|medium|low|auto)\b)/i,
  /^(?:shift\+tab|ctrl\+[a-z]|alt\+[a-z]|tab\s+to\s+)/i,
  /[↑↓←→]\s*(?:to\s*)?(?:navigate|move|select|scroll)/i,
  /^(?:bypass\s+permissions|accept\s+edits|plan\s+mode|normal\s+mode|auto-accept)/i,
  // Common confirmation/navigation prompts that aren't intents.
  /^(yes|no|y|n|ok|cancel|abort|confirm|navigate|retry|skip|dismiss|back|press enter|continue\??)$/i
]

function isTuiJunkCandidate(line: string): boolean {
  if (line.length < 3) return true
  if (isDecorativeLine(line) || isWindowsPathOnly(line)) return true
  return USELESS_PATTERNS.some((pattern) => pattern.test(line))
}

const CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g

const TEMP_PASTE_FILE_RE = /oxe-paste-/i
const TEMP_PASTE_FILENAME = String.raw`oxe-paste-[A-Za-z0-9_-]+\.(?:png|jpe?g|webp|gif)`

// Matches temporary OXESpace clipboard-image paths (Windows/UNC/POSIX, quoted or unquoted)
// so pasted image paths never leak into auto-derived pane titles or previews (OXE-440).
const TEMP_PASTE_PATH_RE = new RegExp(
  [
    // Double-quoted path (allows spaces inside quotes)
    String.raw`"(?:[A-Za-z]:[\\/]|\/|~\/|\\\\)(?:[^"\r\n]*[\\/])?${TEMP_PASTE_FILENAME}"`,
    // Single-quoted path (allows spaces inside quotes)
    String.raw`'(?:[A-Za-z]:[\\/]|\/|~\/|\\\\)(?:[^'\r\n]*[\\/])?${TEMP_PASTE_FILENAME}'`,
    // Unquoted Windows user Temp path (allows spaces in Windows profile directory names)
    String.raw`(?:^|(?<=[\s([{=,;]))[A-Za-z]:[\\/]Users[\\/][^\\/:*?"<>|\r\n]+[\\/]AppData[\\/]Local[\\/]Temp[\\/](?:[^\s"'<>|\\/]+[\\/]+)*${TEMP_PASTE_FILENAME}(?![A-Za-z0-9_\\/])`,
    // Unquoted Windows, UNC, or POSIX path (including POSIX backslash-escaped spaces)
    String.raw`(?:^|(?<=[\s([{=,;]))(?:[A-Za-z]:[\\/]+|\/+|~\/+|\\\\)(?:(?:\\ |[^\s"'<>|\\/])+[\\/]+)*${TEMP_PASTE_FILENAME}(?![A-Za-z0-9_\\/])`
  ].join('|'),
  'gi'
)

export function stripTempPastePaths(value: string): string {
  if (!TEMP_PASTE_FILE_RE.test(value)) return value
  return value.replace(TEMP_PASTE_PATH_RE, ' ')
}

const EXIT_OR_CONTROL_INTENT_RE = /^(?:\/?(?:exit|quit|q|bye|logout|clear|cls))$/i
const BARE_SHELL_PROMPT_RE = /^(?:PS\s+[A-Za-z]:\\.*>|(?:[A-Za-z]:\\[^>]*>)|[\w.-]+@[\w.-]+:[^$#%]*[$#%])\s*$/i

export function sanitizeTerminalIntent(raw: string | null | undefined): string | null {
  if (!raw) return null
  const cleaned = stripTempPastePaths(stripTerminalControl(raw)).replace(/\s+/g, ' ').trim()
  if (!cleaned || EXIT_OR_CONTROL_INTENT_RE.test(cleaned) || isTuiJunkCandidate(cleaned)) return null
  return cleaned
}

function detectProviderFromCommand(raw: string | null | undefined): { label: string; key: string } | null {
  if (!raw) return null
  const cleaned = stripTerminalControl(raw).trim()
  if (!cleaned) return null
  // Only match actual CLI executable invocations (bare command or flags), never natural-language prose mentioning a provider.
  if (/^(?:claude|claude-code)(?:\.exe|\.cmd)?(?:\s+-|\s*$)/i.test(cleaned)) return { label: 'Claude', key: 'claude' }
  if (/^codex(?:\.exe|\.cmd)?(?:\s+-|\s*$)/i.test(cleaned)) return { label: 'Codex', key: 'codex' }
  if (/^(?:agy|antigravity)(?:\.exe|\.cmd)?(?:\s+-|\s*$)/i.test(cleaned)) return { label: 'Antigravity', key: 'antigravity' }
  if (/^(?:copilot(?:\.exe|\.cmd)?(?:\s+-|\s*$)|gh\s+copilot\b)/i.test(cleaned)) return { label: 'Copilot', key: 'copilot' }
  if (/^grok(?:\.exe|\.cmd)?(?:\s+-|\s*$)/i.test(cleaned)) return { label: 'Grok', key: 'grok' }
  if (/^(?:cursor|cursor-agent)(?:\.exe|\.cmd)?(?:\s+-|\s*$)/i.test(cleaned)) return { label: 'Cursor', key: 'cursor' }
  return null
}

function detectProviderFromOutput(raw: string | null | undefined): { label: string; key: string } | null {
  if (!raw) return null
  const text = stripTerminalControl(raw)
  if (/\bClaude\s+Code\b/i.test(text)) return { label: 'Claude', key: 'claude' }
  if (/\bOpenAI\s+Codex\b/i.test(text)) return { label: 'Codex', key: 'codex' }
  if (/\bGitHub\s+Copilot\s+CLI\b/i.test(text)) return { label: 'Copilot', key: 'copilot' }
  if (/\bAntigravity\s+CLI\b/i.test(text)) return { label: 'Antigravity', key: 'antigravity' }
  return null
}

function hasReturnedToShell(terminal: PaneDisplayTerminalState): boolean {
  const rawIntent = terminal.lastIntent ? stripTerminalControl(terminal.lastIntent).trim() : ''
  const activeAgentLifecycle =
    terminal.agentState === 'working' ||
    terminal.agentState === 'blocked' ||
    terminal.hookState === 'working' ||
    terminal.hookState === 'waiting'
  if (activeAgentLifecycle) return false
  if (rawIntent && /^\/?(?:exit|quit|logout)$/i.test(rawIntent)) return true
  const rawOutput = terminal.lastOutput ? stripTerminalControl(terminal.lastOutput).trim() : ''
  if (!rawOutput) return false
  const lastLine = rawOutput.split(/\r?\n/).map(l => l.trim()).filter(Boolean).at(-1) ?? ''
  return BARE_SHELL_PROMPT_RE.test(lastLine)
}

function resolveShellLabel(pane: WorkspacePane, shellProfileName?: string | null): string {
  const shellId = (pane.shellProfileId ?? '').toLowerCase()
  const shellName = shellProfileName?.trim() ?? ''
  if (shellId.includes('powershell') || shellId.includes('pwsh') || /powershell|pwsh/i.test(shellName)) {
    return shellName || 'PowerShell'
  }
  if (shellId.includes('bash') || /bash|git bash/i.test(shellName)) return shellName || 'Bash'
  if (shellId.includes('cmd') || /^cmd$/i.test(shellName)) return shellName || 'CMD'
  if (shellName && !/claude|codex|copilot|cursor|grok|antigravity|agy/i.test(shellName)) return shellName
  return tc('newWorkspace.shell')
}

export function stripTerminalControl(input: string): string {
  return input
    // ConPTY / Ink TUIs emit cursor-forward (CSI C) to render blank cells instead of literal spaces,
    // and cursor-position / next-line (CSI H/f/E/F) to move across rows. Preserve separation so words
    // never glue together (e.g. "beeninactivefor18h20m").
    .replace(/\x1B\[\d*C/g, ' ')
    .replace(/\x1B\[\d*(?:;\d*)*[Hf]/g, '\n')
    .replace(/\x1B\[\d*[EF]/g, '\n')
    .replace(/\x1B\[[\x3C-\x3F]*[\d;]*[\x20-\x2F]*[\x40-\x7E]/g, '')
    .replace(/\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)/g, '')
    .replace(/\x1B[PX^_][^\x1B]*\x1B\\/g, '')
    .replace(/\x1B[@-_]/g, '')
    .replace(/\x1B[()][AB012]/g, '')
    .replace(/\r/g, '')
    .replace(CONTROL_CHAR_PATTERN, '')
}

export function sanitizeTerminalPreview(raw: string): string | null {
  const stripped = stripTerminalControl(raw)
    .replace(/\[[0-9;]*m/g, '')
    .replace(/\]4;[^\s]+/g, '')

  const candidates = stripped
    .split('\n')
    .map((line) => stripTempPastePaths(line.replace(/[│┃┆┇┊┋║]/g, '|')))
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .filter((line) => !isTuiJunkCandidate(line))

  const useful = candidates.at(-1)
  if (!useful) return null
  return compactPreview(useful)
}

export function compactPathLabel(path: string | null | undefined): string {
  if (!path) return 'workspace'
  const parts = path.split(/[\\/]/).filter(Boolean)
  const tail = parts.at(-1) ?? 'workspace'
  return tail.length > 24 ? `${tail.slice(0, 21)}...` : tail
}

export function derivePaneDisplayState(input: {
  pane: WorkspacePane
  workspace: Pick<Workspace, 'name' | 'rootPath'>
  terminal: PaneDisplayTerminalState
  profile: AgentProfile | null
  paneIndex: number
  /** Resolved shell profile display name (from workspace.shellProfiles). */
  shellProfileName?: string | null
}): PaneDisplayState {
  const { pane, workspace, terminal, profile, paneIndex, shellProfileName } = input
  const returnedToShell = hasReturnedToShell(terminal)
  const liveCommandProvider =
    detectProviderFromCommand(terminal.lastIntent)
    ?? detectProviderFromOutput(terminal.lastOutput)
  const liveRuntimeAgent = terminal.agentName?.trim() ? resolveNamedAgent(terminal.agentName.trim()) : null
  const staticIdentity = resolvePaneIdentity({ pane, profile, shellProfileName, agent: terminal.agentName })
  const identity = returnedToShell
    ? { label: resolveShellLabel(pane, shellProfileName), key: 'shell' }
    : liveCommandProvider
      ?? (liveRuntimeAgent && liveRuntimeAgent.key !== staticIdentity.key ? liveRuntimeAgent : staticIdentity)
  // An agent runs here when the pane is bound to one, or its lifecycle or hooks report one — unless the user exited back to a bare shell.
  const agentPane = !returnedToShell && (identity.key !== 'shell' || Boolean(terminal.hookState || (terminal.agentState && terminal.agentState !== 'unknown')))
  const rawTone = deriveStatusTone(terminal)
  const guessed = deriveStatusOrigin(terminal) === 'heuristic'
  const statusTone: PaneDisplayTone = !agentPane && guessed && rawTone === 'awaiting' ? 'idle' : rawTone
  const statusLabel = !agentPane && statusTone === 'thinking' ? tc('pane.status.running') : formatPaneStatus(statusTone)
  const branchLabel = extractBranchLabel(pane.rootPath ?? workspace.rootPath)
  const explicitTitle = pane.displayName?.trim() || null
  const sanitizedIntent = sanitizeTerminalIntent(terminal.lastIntent)
  const isRedundantLauncherIntent = Boolean(
    sanitizedIntent &&
    detectProviderFromCommand(sanitizedIntent)?.key === identity.key &&
    sanitizedIntent.trim().split(/\s+/).length === 1
  )
  const intentTitle = sanitizedIntent && !isRedundantLauncherIntent ? compactPreview(sanitizedIntent) : null
  const outputTitle = terminal.lastOutput?.trim() ? sanitizeTerminalPreview(terminal.lastOutput) : null
  const fallbackTitle = agentPane
    ? (identity.key !== 'shell' ? identity.label : fallbackForStatus(statusTone, pane, paneIndex))
    : (returnedToShell ? identity.label : fallbackForStatus('idle', pane, paneIndex))
  const title = explicitTitle ?? (agentPane ? intentTitle ?? outputTitle : null) ?? fallbackTitle
  const rootLabel = compactPathLabel(pane.rootPath ?? workspace.rootPath)
  const subtitle = `${identity.label} · ${statusLabel}`
  const meta = `~/${rootLabel}${branchLabel ? ` · ${branchLabel}` : ''}`
  // A shell guessed idle or running has no origin worth explaining.
  const statusOrigin = !agentPane && guessed ? null : deriveStatusOrigin(terminal)
  const attentionReason = statusTone === 'needs-decision'
    ? tc('pane.attention.blocked')
    : terminal.status === 'running' && terminal.agentState === 'done'
      ? tc('pane.attention.done')
      : terminal.hasUnread
    ? tc('sidebar.session.unread')
    : statusTone === 'awaiting'
      ? tc('pane.attention.awaiting')
      : terminal.error
        ? terminal.error
        : null

  return {
    title,
    lastCommand: !agentPane && !explicitTitle ? intentTitle : null,
    subtitle,
    meta,
    statusLabel,
    statusTone,
    providerLabel: identity.label,
    providerKey: identity.key,
    branchLabel,
    attentionReason,
    statusOrigin,
    // An idle shell guessed idle has nothing to explain; every other status says where it comes from.
    originLabel: statusOrigin && !(statusOrigin === 'heuristic' && statusTone === 'idle') ? tc(`pane.origin.${statusOrigin}`) : null,
    statusEstimated: statusOrigin === 'heuristic' && (statusTone === 'thinking' || statusTone === 'awaiting')
  }
}

function resolveNamedAgent(raw: string): { label: string; key: string } {
  const lower = raw.toLowerCase()
  if (lower.includes('claude')) return { label: 'Claude', key: 'claude' }
  if (lower.includes('copilot')) return { label: 'Copilot', key: 'copilot' }
  if (lower.includes('codex')) return { label: 'Codex', key: 'codex' }
  if (lower.includes('cursor')) return { label: 'Cursor', key: 'cursor' }
  if (lower.includes('grok')) return { label: 'Grok', key: 'grok' }
  if (lower.includes('antigravity') || lower === 'agy') return { label: 'Antigravity', key: 'antigravity' }
  return { label: titleCase(raw), key: 'custom' }
}

/**
 * What runs in this pane for header chips: bound agent first, else shell.
 * Never prefer shell profile over agentProfileId/agentName.
 */
export function resolvePaneIdentity(input: {
  pane: WorkspacePane
  profile: AgentProfile | null
  shellProfileName?: string | null
  /** Runtime agent id reported by AgentStateService (PaneAgentState.agent). */
  agent?: string | null
}): { label: string; key: string } {
  const { pane, profile, shellProfileName, agent } = input
  if (profile) {
    return {
      label: profile.name?.trim() || titleCase(profile.provider),
      key: profile.provider
    }
  }
  const paneAgent = pane.agentName?.trim()
  if (paneAgent) {
    const resolved = resolveNamedAgent(paneAgent)
    return { label: paneAgent, key: resolved.key }
  }

  const runtimeAgent = agent?.trim()
  if (runtimeAgent) {
    return resolveNamedAgent(runtimeAgent)
  }

  const shellId = (pane.shellProfileId ?? '').toLowerCase()
  const shellName = shellProfileName?.trim() ?? ''

  // Agent-launcher shell profiles (workspace default often builtin-claude)
  if (shellId.includes('claude') || /^claude$/i.test(shellName)) {
    return { label: shellName || 'Claude', key: 'claude' }
  }
  if (shellId.includes('copilot') || /copilot/i.test(shellName)) {
    return { label: shellName || 'Copilot', key: 'copilot' }
  }
  if (shellId.includes('codex') || /codex/i.test(shellName)) {
    return { label: shellName || 'Codex', key: 'codex' }
  }
  if (shellId.includes('cursor') || /cursor/i.test(shellName)) {
    return { label: shellName || 'Cursor', key: 'cursor' }
  }
  if (shellId.includes('grok') || /grok/i.test(shellName)) {
    return { label: shellName || 'Grok', key: 'grok' }
  }
  if (shellId.includes('antigravity') || shellId.includes('agy') || /antigravity|agy/i.test(shellName)) {
    return { label: shellName || 'Antigravity', key: 'antigravity' }
  }

  if (shellId.includes('powershell') || shellId.includes('pwsh') || /powershell|pwsh/i.test(shellName)) {
    return { label: shellName || 'PowerShell', key: 'shell' }
  }
  if (shellId.includes('bash') || /bash|git bash/i.test(shellName)) {
    return { label: shellName || 'Bash', key: 'shell' }
  }
  if (shellId.includes('cmd') || /^cmd$/i.test(shellName)) {
    return { label: shellName || 'CMD', key: 'shell' }
  }

  if (shellName) return { label: shellName, key: 'shell' }
  if (pane.shellProfileId) return { label: tc('newWorkspace.shell'), key: 'shell' }
  return { label: tc('pane.local'), key: 'shell' }
}

function titleCase(value: string): string {
  if (!value) return value
  return value.charAt(0).toUpperCase() + value.slice(1)
}

export function formatPaneStatus(tone: PaneDisplayTone): string {
  return tc(`pane.status.${tone}`)
}

const HOOK_WAITING_FRESH_MS = 30 * 60_000
const HOOK_DONE_FRESH_MS = 5 * 60_000
// A `working` report only holds while the pane is still alive. Claude redraws
// its spinner continuously, so output going quiet this long means the agent was
// killed without a Stop/SessionEnd hook — fall back to the heuristic rather than
// show a stuck "thinking" dot.
const HOOK_WORKING_LIVENESS_MS = 3 * 60_000

/** Tone from an agent's own hook report, or null to defer to the heuristic. */
function deriveHookTone(entry: PaneDisplayTerminalState, now: number): PaneDisplayTone | null {
  if (entry.status !== 'running' || !entry.hookState || !entry.hookAt) return null
  const age = now - entry.hookAt
  // Claude's hooks report 'waiting' on a permission prompt or a question: a decision, as main reads it too.
  if (entry.hookState === 'waiting') return age < HOOK_WAITING_FRESH_MS ? 'needs-decision' : null
  if (entry.hookState === 'done') return age < HOOK_DONE_FRESH_MS ? 'awaiting' : 'idle'
  const lastSign = Math.max(entry.hookAt, entry.lastActivityAt ?? 0)
  return now - lastSign < HOOK_WORKING_LIVENESS_MS ? 'thinking' : null
}

export function deriveStatusTone(entry: PaneDisplayTerminalState): PaneDisplayTone {
  if (entry.status === 'error' || entry.error) return 'error'
  if (entry.status === 'exited') return 'exited'
  if (entry.status === 'starting') return 'starting'
  if (entry.status === 'running' && entry.agentState && entry.agentState !== 'unknown') {
    if (entry.agentState === 'blocked') return 'needs-decision'
    return entry.agentState === 'working' ? 'thinking' : entry.agentState === 'idle' ? 'idle' : 'awaiting'
  }
  const hookTone = deriveHookTone(entry, Date.now())
  if (hookTone) return hookTone
  if (entry.isWorking) return 'thinking'
  if (entry.status === 'running' && entry.lastIntent) {
    const lastTouchMs = Math.max(entry.lastActivityAt ?? 0, entry.lastIntentAt ?? 0)
    if (lastTouchMs && Date.now() - lastTouchMs < 5 * 60_000) return 'awaiting'
  }
  return 'idle'
}

/** Which source `deriveStatusTone` used for this entry; kept beside it so the two cannot disagree. */
export function deriveStatusOrigin(entry: PaneDisplayTerminalState): PaneStatusOrigin | null {
  if (entry.status === 'error' || entry.error || entry.status === 'exited' || entry.status === 'starting') return null
  if (entry.status === 'running' && entry.agentState && entry.agentState !== 'unknown') {
    if (entry.agentSource === 'screen') return 'screen'
    if (entry.agentSource === 'hook') return 'hook'
    if (entry.agentSource === 'heuristic') return 'heuristic'
    return 'lifecycle'
  }
  if (deriveHookTone(entry, Date.now())) return 'hook'
  return 'heuristic'
}

function fallbackForStatus(tone: PaneDisplayTone, pane: WorkspacePane, paneIndex: number): string {
  if (tone !== 'idle') return tc(`pane.fallback.${tone}`)
  return pane.displayName ?? `${pane.type === 'terminal' ? tc('panels.terminal') : pane.type} ${paneIndex + 1}`
}

export function compactPreview(value: string): string {
  const singleLine = value.replace(/\s+/g, ' ').trim()
  return singleLine.length > 92 ? `${singleLine.slice(0, 89)}...` : singleLine
}

function isDecorativeLine(line: string): boolean {
  return /^[\s\-_=|+~`*#.:]+$/.test(line) || /^[┌┐└┘├┤┬┴┼─│╭╮╰╯═║╔╗╚╝╠╣╦╩╬ ]+$/.test(line)
}

function isWindowsPathOnly(line: string): boolean {
  return /^[a-z]:\\[^ ]+$/i.test(line) || /^~[\\/][^ ]+$/i.test(line)
}

function extractBranchLabel(path: string): string | null {
  const match = path.match(/[\\/]worktrees[\\/]([^\\/]+)/i)
  if (match?.[1]) return match[1]
  return null
}
