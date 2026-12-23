import type { IPty, IPtyForkOptions, IWindowsPtyForkOptions } from 'node-pty'
import { agentProgram } from '../agent-state/agent-full-access'
import { assertProviderAllowed } from '../policy'
import type { ManagedTerminalStart, SessionStartHost } from './session-start'

export type TerminalForkOptions = (IPtyForkOptions | IWindowsPtyForkOptions) & { daemonPaneId?: string }

export interface PtyModule {
  restorePane?(
    paneId: string, cwd: string, signal: AbortSignal, validate: (processName?: string) => void
  ): Promise<{ pty: IPty; replay: string; startedAt: number } | undefined>
  spawn(file: string, args: string[], options: TerminalForkOptions): IPty
}

/** node-pty rejects non-positive or non-integer geometry. */
export function clampDimension(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) return fallback
  return Math.min(1000, Math.floor(value))
}

/** An abort or a live pane consumes the start. Only a missing PTY permits a fresh spawn. */
export async function restoreCodePane(
  host: SessionStartHost, input: ManagedTerminalStart, cwd: string, workspaceRoot: string, signal: AbortSignal
): Promise<boolean> {
  const live = await host.pty.restorePane?.(input.paneId, cwd, signal, processName => {
    const actual = agentProgram(processName)
    const requested = agentProgram(input.agentCommand?.trim().split(/\s+/)[0])
    for (const provider of new Set([actual, requested])) {
      if (provider === 'claude' || provider === 'codex') assertProviderAllowed(provider, workspaceRoot)
    }
  })
  if (signal.aborted) return true
  if (!live) return false
  const { pty, replay, startedAt } = live
  const cols = clampDimension(input.cols, pty.cols)
  const rows = clampDimension(input.rows, pty.rows)
  if (pty.cols !== cols || pty.rows !== rows) pty.resize(cols, rows)
  // Never submit initial input or mint new provider credentials on a surviving PTY.
  host.agentResumes.delete(input.paneId)
  host.started({
    input, ptyProcess: pty, cwd, executable: pty.process, cols, rows,
    command: input.agentCommand ?? pty.process, replay, startedAt
  })
  return true
}
