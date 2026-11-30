/**
 * OXE-505 · What a pane's command line says about its agent: the launch form's session id and the commands a person
 * types in a shell. Apart from the on-disk session discovery (pane-session-resolver.ts, loaded on first use) because the
 * terminal service needs it when a pane starts.
 */
import { agentFromCommand } from './agents'
import { NATIVE_SESSION_ID } from './native-session-files'
import { isResumableAgent, type ResumableAgent } from './pane-sessions'

export interface ExtractedLaunchSession {
  agent: ResumableAgent
  sessionId: string
}

const MAX_TYPED_LINE_CHARS = 2048

const CODEX_VALUE_FLAGS = new Set([
  '-c', '--config', '-m', '--model', '-p', '--profile', '-C', '--cd',
  '-s', '--sandbox', '-a', '--ask-for-approval', '--add-dir', '-i', '--image'
])

/** Tokenizes a shell command line while preserving quoted arguments and stripping a leading PowerShell `&`. */
export function splitCommandTokens(commandLine: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < commandLine.length; i++) {
    const ch = commandLine[i]
    if (quote) {
      if (ch === quote) quote = null
      else current += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current) { tokens.push(current); current = '' }
      continue
    }
    current += ch
  }
  if (current) tokens.push(current)
  if (tokens[0] === '&' && tokens.length > 1) tokens.shift()
  return tokens
}

/** Identifies a resumable provider CLI (`claude`, `codex`, `antigravity`/`agy`) from a command line. */
export function detectAgentFromCommandLine(commandLine: string | undefined | null): ResumableAgent | null {
  if (!commandLine) return null
  const [first] = splitCommandTokens(commandLine.trim())
  if (!first) return null
  const agent = agentFromCommand(first)
  return isResumableAgent(agent) ? agent : null
}

/**
 * Extracts an explicit provider native session UUID from a launch command/arguments or typed shell command:
 * - Claude: `claude --resume <id>`, `claude -r <id>`, `claude --session-id <id>` (and `=` forms)
 * - Codex: `codex [flags] resume <id>`
 * - Antigravity: `agy --resume <id>`, `agy --conversation <id>`, `agy -r <id>` (and `=` forms)
 */
export function extractSessionFromCommandLine(
  commandLine: string | undefined | null,
  extraArgs: readonly string[] = []
): ExtractedLaunchSession | null {
  const tokens = [...(commandLine ? splitCommandTokens(commandLine.trim()) : []), ...extraArgs]
  if (tokens.length < 2) return null
  const agent = agentFromCommand(tokens[0])
  if (!isResumableAgent(agent)) return null
  const args = tokens.slice(1)

  if (agent === 'claude') {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]
      const inline = /^(?:-r|--resume|--session-id)=(.+)$/.exec(arg)
      if (inline && NATIVE_SESSION_ID.test(inline[1])) return { agent, sessionId: inline[1] }
      if (/^(?:-r|--resume|--session-id)$/.test(arg)) {
        const next = args[i + 1]
        if (next && NATIVE_SESSION_ID.test(next)) return { agent, sessionId: next }
      }
    }
    return null
  }

  if (agent === 'antigravity') {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]
      const inline = /^(?:-r|--resume|--conversation)=(.+)$/.exec(arg)
      if (inline && NATIVE_SESSION_ID.test(inline[1])) return { agent, sessionId: inline[1] }
      if (/^(?:-r|--resume|--conversation)$/.test(arg)) {
        const next = args[i + 1]
        if (next && NATIVE_SESSION_ID.test(next)) return { agent, sessionId: next }
      }
    }
    return null
  }

  // Codex: `codex [global flags] resume [flags] <uuid>`
  let resumeIndex = -1
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (CODEX_VALUE_FLAGS.has(arg)) { i += 1; continue }
    if (arg.startsWith('-')) continue
    if (arg === 'resume') resumeIndex = i
    break
  }
  if (resumeIndex < 0) return null
  for (let i = resumeIndex + 1; i < args.length; i++) {
    const arg = args[i]
    if (CODEX_VALUE_FLAGS.has(arg)) { i += 1; continue }
    if (arg.startsWith('-')) continue
    return NATIVE_SESSION_ID.test(arg) ? { agent, sessionId: arg } : null
  }
  return null
}

/**
 * Passive per-pane line tracker for bytes written to a shell PTY: detects when a person types
 * `agy`, `claude`, or `codex` (and any explicit `--resume` / `--conversation` / `resume <uuid>`).
 */
export class TerminalTypedCommandTracker {
  private buffer = ''
  private inEscape = false

  push(data: string): Array<{ agent: ResumableAgent; sessionId?: string }> {
    const found: Array<{ agent: ResumableAgent; sessionId?: string }> = []
    for (let i = 0; i < data.length; i++) {
      const ch = data[i]
      if (this.inEscape) {
        if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '~') this.inEscape = false
        continue
      }
      if (ch === '\x1b') {
        this.inEscape = true
        continue
      }
      if (ch === '\x03') {
        this.buffer = ''
        continue
      }
      if (ch === '\b' || ch === '\x7f') {
        this.buffer = this.buffer.slice(0, -1)
        continue
      }
      if (ch === '\r' || ch === '\n') {
        const line = this.buffer.trim()
        this.buffer = ''
        if (!line) continue
        const explicit = extractSessionFromCommandLine(line)
        if (explicit) {
          found.push(explicit)
          continue
        }
        const agent = detectAgentFromCommandLine(line)
        if (agent) found.push({ agent })
        continue
      }
      if (ch >= ' ' && this.buffer.length < MAX_TYPED_LINE_CHARS) {
        this.buffer += ch
      }
    }
    return found
  }

  reset(): void {
    this.buffer = ''
    this.inEscape = false
  }
}
