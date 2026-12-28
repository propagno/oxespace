import { execFile, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import path from 'node:path'
import type { McpServerConfig, McpTransport } from '../../../shared/types/mcp'
import { inheritedEnvironment } from './policy'
import { killProcessTree as stopOsTree } from '../utils/process-tree'
import { getActivePtyDaemonClient, type DaemonPtyClient } from './terminal/daemon-pty'

const WINDOWS_EXECUTABLE_EXTENSIONS = ['.cmd', '.exe', '.bat', '.ps1']

const GROUP_TIMEOUT_MS = 800
const owners = new WeakMap<ChildProcessWithoutNullStreams, DaemonPtyClient>()
const stopping = new WeakSet<ChildProcessWithoutNullStreams>()

export function trackMcpProcess(name: string, child: ChildProcessWithoutNullStreams | null): void {
  const pid = child?.pid
  if (!child || !pid || pid <= 1 || stopping.has(child) || owners.has(child)) return
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return
  // Submit both messages on the same connection, in order, even when a probe is stopped immediately.
  owners.set(child, daemon)
  void daemon.trackProcess({ groupId: `mcp:${pid}`, kind: 'mcp', label: name, pid }, GROUP_TIMEOUT_MS).catch(() => undefined)
}

/** The POSIX supervisor needs a live root to discover its children. Killing
 * the wrapper before that walk can orphan the actual server. On Windows keep
 * taskkill /T as well: a non-nestable job may only own the wrapper. */
export function killProcessTree(child: ChildProcessWithoutNullStreams | null): void {
  const pid = child?.pid
  if (!child || !pid || pid <= 1 || stopping.has(child)) return
  stopping.add(child)
  const owner = owners.get(child)
  owners.delete(child)
  const isCurrentChild = () => child.pid === pid && child.exitCode === null && child.signalCode === null
  if (!isCurrentChild()) return
  const fallback = (): void => {
    if (!isCurrentChild()) return
    // Explicit platform selects the OS helper without retrying through a different daemon.
    void stopOsTree(pid, { platform: process.platform, isCurrentChild })
  }
  const windows = process.platform === 'win32'
  if (!owner || owner !== getActivePtyDaemonClient()) return fallback()
  if (windows) fallback()
  void owner.killGroup(`mcp:${pid}`, GROUP_TIMEOUT_MS).then(result => {
    if (!windows && !result.terminated) fallback()
  }, () => { if (!windows) fallback() })
}

export function validateConfig(transport: McpTransport, config: McpServerConfig, trusted = false): void {
  if (config.transport !== transport) {
    throw new Error(`Config transport "${config.transport}" does not match server transport "${transport}"`)
  }
  if (config.transport === 'stdio') {
    if (!config.command?.trim()) throw new Error('stdio requer command')
    if (!Array.isArray(config.args)) throw new Error('stdio requer args como array')
    if (!trusted) {
      const sensitiveKeys = Object.keys(config.env ?? {}).filter((key) => /(token|secret|password|key|credential)/i.test(key))
      if (sensitiveKeys.length > 0) {
        throw new Error(`Sensitive environment blocked on an untrusted MCP server: ${sensitiveKeys.join(', ')}`)
      }
    }
  } else {
    if (!config.url?.trim()) throw new Error(`${transport} requer url`)
    let parsed: URL
    try { parsed = new URL(config.url.trim()) } catch { throw new Error(`${transport} requires a valid URL`) }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error(`Unsupported MCP URL scheme "${parsed.protocol}". Only http and https are allowed.`)
    }
    const host = parsed.hostname.toLowerCase()
    if (!host || /^169\.254\./.test(host) || host === 'metadata.google.internal' || host === 'metadata.goog' || host === 'fd00:ec2::254' || host === '[fd00:ec2::254]') {
      throw new Error('MCP server URL targets a blocked address.')
    }
  }
}

export function isMethodNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const code = (err as { code?: unknown }).code
  if (code === -32601) return true
  const msg = err instanceof Error ? err.message : String(err)
  return /method not found|-32601/i.test(msg)
}

export function buildProcessEnv(extraEnv: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...inheritedEnvironment('mcp'), ...extraEnv }
  const pathKey = getPathKey(env)
  env[pathKey] = mergePathEntries(env[pathKey] ?? process.env[pathKey] ?? process.env.PATH ?? '', commonExecutableDirs(env))
  return env
}

function getPathKey(env: NodeJS.ProcessEnv): string {
  return Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
}

function mergePathEntries(currentPath: string, entries: string[]): string {
  const seen = new Set<string>()
  const merged: string[] = []
  for (const entry of [...entries, ...currentPath.split(path.delimiter)]) {
    const trimmed = entry.trim()
    if (!trimmed) continue
    const key = process.platform === 'win32' ? trimmed.toLowerCase() : trimmed
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(trimmed)
  }
  return merged.join(path.delimiter)
}

function commonExecutableDirs(env: NodeJS.ProcessEnv): string[] {
  if (process.platform !== 'win32') return []
  return [
    env.ProgramFiles ? path.join(env.ProgramFiles, 'nodejs') : null,
    env['ProgramFiles(x86)'] ? path.join(env['ProgramFiles(x86)']!, 'nodejs') : null,
    env.APPDATA ? path.join(env.APPDATA, 'npm') : null,
    env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Programs', 'nodejs') : null,
    env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'pnpm') : null,
    env.USERPROFILE ? path.join(env.USERPROFILE, '.local', 'bin') : null,
    env.USERPROFILE ? path.join(env.USERPROFILE, '.cargo', 'bin') : null,
    env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Programs', 'uv') : null
  ].filter((entry): entry is string => Boolean(entry))
}

export function resolveExecutable(command: string, env: NodeJS.ProcessEnv): string {
  const trimmed = command.trim()
  if (!trimmed) return command
  if (process.platform !== 'win32') return trimmed
  if (path.isAbsolute(trimmed) || trimmed.includes('\\') || trimmed.includes('/')) {
    return trimmed
  }
  return findWindowsExecutable(trimmed, env) ?? trimmed
}

/** Whether resolving `command` needs a `where.exe` lookup (a bare name on Windows). */
export function needsExecutableLookup(command: string, platform: NodeJS.Platform = process.platform): boolean {
  const trimmed = command.trim()
  return platform === 'win32' && Boolean(trimmed) && !path.isAbsolute(trimmed) && !trimmed.includes('\\') && !trimmed.includes('/')
}

const LOOKUP_TTL_MS = 60_000
const lookups = new Map<string, { at: number; found: string | null }>()

/**
 * OXE-548 · resolveExecutable without holding the main loop: `where.exe` runs as a child the loop does not wait on (a
 * spawnSync of it took 100 to 300 ms on Windows, per MCP server start), and its answer is kept a minute per name and PATH.
 */
export async function resolveExecutableAsync(command: string, env: NodeJS.ProcessEnv, now = Date.now): Promise<string> {
  const trimmed = command.trim()
  if (!needsExecutableLookup(trimmed)) return resolveExecutable(trimmed, env)
  const key = `${trimmed}\u0000${env.PATH ?? env.Path ?? ''}`
  const kept = lookups.get(key)
  if (kept && now() - kept.at < LOOKUP_TTL_MS) return kept.found ?? trimmed
  const stdout = await new Promise<string | null>(resolve => {
    execFile('where.exe', [trimmed], { env, windowsHide: true, encoding: 'utf8', timeout: 10_000 }, (error, out) => resolve(error ? null : String(out)))
  })
  const found = stdout === null ? null : pickWindowsExecutable(trimmed, stdout)
  lookups.set(key, { at: now(), found })
  return found ?? trimmed
}

function findWindowsExecutable(command: string, env: NodeJS.ProcessEnv): string | null {
  const result = spawnSync('where.exe', [command], {
    env,
    windowsHide: true,
    encoding: 'utf8'
  })
  if (result.status !== 0 || !result.stdout.trim()) return null
  return pickWindowsExecutable(command, result.stdout)
}

/** The match `where.exe` printed that is a runnable file: one with an executable extension first. */
function pickWindowsExecutable(command: string, stdout: string): string | null {
  if (!stdout.trim()) return null
  const matches = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (path.extname(command)) return matches[0] ?? null
  return (
    matches.find((candidate) => WINDOWS_EXECUTABLE_EXTENSIONS.includes(path.extname(candidate).toLowerCase())) ??
    matches[0] ??
    null
  )
}

export function shouldUseWindowsCommandShell(command: string): boolean {
  if (process.platform !== 'win32') return false
  const ext = path.extname(command).toLowerCase()
  return ext === '.cmd' || ext === '.bat'
}

export function formatExitMessage(code: number | null, stderrLines: string[]): string {
  const last = stderrLines.slice(-3).filter(Boolean)
  if (last.length > 0) {
    const joined = last.join(' | ')
    return code === null ? `Exited unexpectedly — ${joined}` : `Exited with code ${code} — ${joined}`
  }
  if (code === null) {
    return 'Exited without an explicit code (often: missing required env var or dependency). Check the server\'s stderr.'
  }
  return `Exited with code ${code}`
}

export function formatSpawnError(command: string, err: unknown): string {
  const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code) : null
  const rawMessage = err instanceof Error ? err.message : String(err)
  if (code === 'ENOENT') {
    const suffix = process.platform === 'win32' && !path.extname(command) ? `. On Windows, OXESpace also looks for ${command}.cmd on the PATH.` : ''
    return `Executable "${command}" not found${suffix} Install the required dependency or set the command's absolute path in the MCP server.`
  }
  return `Could not start "${command}": ${rawMessage}`
}
