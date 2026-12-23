import { app } from 'electron'
import { rustChatEnabled } from '../conversation/rust-chat'
import type { PtyDaemonProcessGroupUsage, PtyDaemonResourceUsageResult } from '../terminal/pty-daemon-protocol'
import { getActivePtyDaemonClient } from '../terminal/daemon-pty'
import {
  parseDiagnosticsNative,
  resolveShellEnvNative,
  stripAnsiLogNative
} from '../terminal/oxed-wave3-clients'
import type { PtyDaemonDiagnosticsReport } from '../terminal/oxed-wave3-types'

export interface AggregatedResourceUsage {
  source: 'rust-daemon' | 'electron-only'
  appProcesses: number
  appMemoryBytes: number
  appCpuPercent: number
  daemonMemoryBytes: number
  totalProcesses: number
  totalMemoryBytes: number
  totalCpuPercent: number
  byKind: {
    app: { processes: number; memoryBytes: number; cpuPercent: number }
    terminal: { processes: number; memoryBytes: number; cpuPercent: number }
    agent: { processes: number; memoryBytes: number; cpuPercent: number }
    mcp: { processes: number; memoryBytes: number; cpuPercent: number }
  }
  groups: PtyDaemonProcessGroupUsage[]
}

export function aggregateAppAndDaemonUsage(
  appMetrics: ReadonlyArray<{ memory?: { workingSetSize?: number }; cpu?: { percentCPUUsage?: number } }>,
  daemonUsage: PtyDaemonResourceUsageResult | null
): AggregatedResourceUsage {
  const appProcesses = appMetrics.length
  const appMemoryBytes = appMetrics.reduce((sum, m) => sum + ((m.memory?.workingSetSize ?? 0) * 1024), 0)
  const appCpuPercent = Math.round(appMetrics.reduce((sum, m) => sum + (m.cpu?.percentCPUUsage ?? 0), 0) * 10) / 10

  const byKind = {
    app: { processes: appProcesses, memoryBytes: appMemoryBytes, cpuPercent: appCpuPercent },
    terminal: { processes: 0, memoryBytes: 0, cpuPercent: 0 },
    agent: { processes: 0, memoryBytes: 0, cpuPercent: 0 },
    mcp: { processes: 0, memoryBytes: 0, cpuPercent: 0 }
  }

  const groups = daemonUsage?.groups ?? []
  for (const g of groups) {
    const bucket = g.kind === 'terminal' ? byKind.terminal : g.kind === 'agent' ? byKind.agent : g.kind === 'mcp' ? byKind.mcp : null
    if (!bucket) continue
    bucket.processes += g.processCount
    bucket.memoryBytes += g.memoryBytes
    bucket.cpuPercent = Math.round((bucket.cpuPercent + g.cpuPercent) * 10) / 10
  }

  const daemonMemoryBytes = daemonUsage?.daemonMemoryBytes ?? 0
  return {
    source: daemonUsage ? 'rust-daemon' : 'electron-only',
    appProcesses,
    appMemoryBytes,
    appCpuPercent,
    daemonMemoryBytes,
    totalProcesses: appProcesses + (daemonUsage?.totalProcesses ?? 0),
    totalMemoryBytes: appMemoryBytes + (daemonUsage?.totalMemoryBytes ?? 0),
    totalCpuPercent: Math.round((appCpuPercent + (daemonUsage?.totalCpuPercent ?? 0)) * 10) / 10,
    byKind,
    groups
  }
}

export async function collectAggregatedResourceUsage(): Promise<AggregatedResourceUsage> {
  const appMetrics = typeof app?.getAppMetrics === 'function' ? app.getAppMetrics() : []
  const daemon = getActivePtyDaemonClient()
  let daemonUsage: PtyDaemonResourceUsageResult | null = null
  if (daemon) {
    try {
      // Aggregates use group totals only. Ask a capable daemon to omit unrelated OS processes.
      daemonUsage = await daemon.getResourceUsage(rustChatEnabled('resources') ? [] : undefined)
    } catch {
      daemonUsage = null
    }
  }
  return aggregateAppAndDaemonUsage(appMetrics, daemonUsage)
}

export async function killTrackedProcessGroup(groupId: string): Promise<{ terminated: boolean }> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return { terminated: false }
  return daemon.killGroup(groupId)
}

export interface NativeDiagnosticsResult {
  source: 'rust-daemon' | 'ts-fallback'
  report: PtyDaemonDiagnosticsReport
}

export interface NativeStripAnsiLogResult {
  source: 'rust-daemon' | 'ts-fallback'
  clean: string
  severity: string
}

export interface NativeResolveShellEnvResult {
  source: 'rust-daemon' | 'ts-fallback'
  env: Record<string, string>
  strippedKeys: string[]
}

const ANSI_ESCAPE_RE = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g
const SENSITIVE_ENV_KEY_RE = /(?:_KEY|_SECRET|_TOKEN|_PASSWORD|_PASSWD|_CREDENTIAL|API_KEY|PRIVATE_KEY|AUTH_TOKEN|ACCESS_KEY)$/i
const TS_DIAG_RE = /^(.+?)(?:\((\d+),(\d+)\)|:(\d+):(\d+))\s*[-:]\s*(error|warning|info)\s+([A-Z]+\d+)?\s*:?\s*(.+)$/i
const GENERIC_DIAG_RE = /^(error|warning)(?:\[([^\]]+)\])?:\s*(.+)$/i

function parseDiagnosticsFallback(output: string): PtyDaemonDiagnosticsReport {
  const diagnostics: NonNullable<PtyDaemonDiagnosticsReport['diagnostics']> = []
  let errorCount = 0
  let warningCount = 0

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue

    const tsMatch = TS_DIAG_RE.exec(line)
    if (tsMatch) {
      const severity = tsMatch[6].toLowerCase()
      if (severity === 'error') errorCount++
      else if (severity === 'warning') warningCount++
      diagnostics.push({
        file: tsMatch[1],
        line: Number(tsMatch[2] ?? tsMatch[4]),
        column: Number(tsMatch[3] ?? tsMatch[5]),
        ...(tsMatch[7] ? { code: tsMatch[7] } : {}),
        severity,
        message: tsMatch[8].trim()
      })
      continue
    }

    const genericMatch = GENERIC_DIAG_RE.exec(line)
    if (genericMatch) {
      const severity = genericMatch[1].toLowerCase()
      if (severity === 'error') errorCount++
      else if (severity === 'warning') warningCount++
      diagnostics.push({
        ...(genericMatch[2] ? { code: genericMatch[2] } : {}),
        severity,
        message: genericMatch[3].trim()
      })
    }
  }

  return { errorCount, warningCount, diagnostics }
}

/**
 * Parses compiler/linter diagnostic output using the Rust daemon when active,
 * falling back to a pure-TS parser when the daemon is unavailable.
 */
export async function parseDiagnosticsWithNative(
  output: string,
  tool?: string
): Promise<NativeDiagnosticsResult> {
  const native = await parseDiagnosticsNative(output, tool)
  if (native?.ok && native.report) {
    return { source: 'rust-daemon', report: native.report }
  }
  return { source: 'ts-fallback', report: parseDiagnosticsFallback(output) }
}

/**
 * Strips ANSI escape sequences and infers log severity using the Rust daemon when active,
 * falling back to pure-TS stripping when the daemon is unavailable.
 */
export async function stripAnsiLogWithNative(
  text: string,
  isStderr?: boolean
): Promise<NativeStripAnsiLogResult> {
  const native = await stripAnsiLogNative(text, isStderr)
  if (native?.ok && typeof native.clean === 'string') {
    return {
      source: 'rust-daemon',
      clean: native.clean,
      severity: native.severity ?? (isStderr ? 'error' : 'info')
    }
  }

  const clean = text.replace(ANSI_ESCAPE_RE, '')
  const severity = isStderr || /\b(?:error|fatal|exception|panic)\b/i.test(clean)
    ? 'error'
    : /\bwarn(?:ing)?\b/i.test(clean)
      ? 'warn'
      : 'info'

  return { source: 'ts-fallback', clean, severity }
}

/**
 * Resolves and merges shell environment variables (with optional sensitive-key stripping)
 * using the Rust daemon when active, falling back to pure-TS resolution when unavailable.
 */
export async function resolveShellEnvWithNative(
  base: Record<string, string>,
  overrides: Record<string, string> = {},
  opts?: { platform?: 'windows' | 'posix'; stripSensitive?: boolean }
): Promise<NativeResolveShellEnvResult> {
  const native = await resolveShellEnvNative(base, overrides, opts)
  if (native?.ok && native.env) {
    return {
      source: 'rust-daemon',
      env: native.env,
      strippedKeys: native.strippedKeys ?? []
    }
  }

  const isWindows = (opts?.platform ?? (process.platform === 'win32' ? 'windows' : 'posix')) === 'windows'
  const env: Record<string, string> = {}
  const keyLookup = new Map<string, string>()

  const put = (k: string, v: string): void => {
    if (isWindows) {
      const lower = k.toLowerCase()
      const existing = keyLookup.get(lower)
      if (existing && existing !== k) delete env[existing]
      keyLookup.set(lower, k)
    }
    env[k] = v
  }

  for (const [k, v] of Object.entries(base)) put(k, v)
  for (const [k, v] of Object.entries(overrides)) put(k, v)

  const strippedKeys: string[] = []
  if (opts?.stripSensitive) {
    for (const k of Object.keys(env)) {
      if (SENSITIVE_ENV_KEY_RE.test(k)) {
        delete env[k]
        strippedKeys.push(k)
      }
    }
  }

  return { source: 'ts-fallback', env, strippedKeys }
}
