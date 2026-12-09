/**
 * PTY mode router (`appPtyOption`), decoupled from legacy `HostedPty` (`utility-pty.ts`)
 * so that when the Rust `oxe-pty-daemon` is active, main-process boot never loads
 * `utility-pty.ts` or `node-pty`. `utility-pty.ts` is lazy-loaded only when
 * `mode === 'utility'` or when the detached PTY daemon is unavailable.
 */
import type { DaemonPtyModule } from './daemon-pty'
import type { UtilityPtyModule } from './utility-pty'
import { ptyHostMode } from './pty-host-protocol'

/**
 * The TerminalManager option electron/main/bootstrap/core-services.ts spreads:
 * the detached Rust PTY daemon by default (falling back to the utility PTY host
 * worker at `entry`), or nothing (`node-pty` in main) when `OXESPACE_PTY_HOST=main`.
 */
export async function appPtyOption(
  env: NodeJS.ProcessEnv,
  entry: string,
  warn: (message: string) => void,
  daemonOptions?: { daemonEntry?: string; userDataPath: string }
): Promise<{ pty?: UtilityPtyModule | DaemonPtyModule; utilityPty?: UtilityPtyModule; daemon?: DaemonPtyModule }> {
  const mode = ptyHostMode(env)
  if (mode === 'main') return {}
  if ((mode === 'daemon' || mode === 'rust-daemon') && daemonOptions) {
    try {
      const { connectOrStartPtyDaemon, createDaemonPtyModule, resolveRustDaemonExecutable } = await import('./daemon-pty')
      const rustExecutable = resolveRustDaemonExecutable(env)
      if (!rustExecutable && !daemonOptions.daemonEntry) {
        warn('[terminal] Rust PTY daemon binary unavailable and no fallback daemon entry configured, falling back to utility host')
      } else {
        const client = await connectOrStartPtyDaemon({
          userDataPath: daemonOptions.userDataPath,
          entryPath: daemonOptions.daemonEntry ?? '',
          rustExecutable: mode === 'rust-daemon' ? rustExecutable : (rustExecutable ?? undefined),
          preferRust: true
        })
        const daemon = createDaemonPtyModule(client)
        return { pty: daemon, daemon }
      }
    } catch (error) {
      warn(`[terminal] detached PTY daemon unavailable, falling back to utility host: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const { appPtyHost } = await import('./utility-pty')
  const utilityPty = await appPtyHost(entry, warn)
  return { pty: utilityPty, utilityPty }
}
