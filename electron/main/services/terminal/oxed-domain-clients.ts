import { getActivePtyDaemonClient } from './daemon-pty-module'
import type {
  PtyDaemonCronEvalResult,
  PtyDaemonDockerContainersResult,
  PtyDaemonParsedSseBatchResult,
  PtyDaemonRemoteScrubResult
} from './pty-daemon-protocol'

/** Native oxed-runtime helpers (Docker socket, Cron evaluator, SSE batch parser). */
export async function evaluateCronNative(
  expression: string,
  fromMs = Date.now(),
  count = 5
): Promise<PtyDaemonCronEvalResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonCronEvalResult>(
      { type: 'evaluateCron', expression, fromMs, count },
      2_000
    )
  } catch {
    return null
  }
}

export async function listDockerContainersNative(
  all = false,
  socketPath?: string
): Promise<PtyDaemonDockerContainersResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonDockerContainersResult>(
      { type: 'listDockerContainers', all, ...(socketPath ? { socketPath } : {}) },
      4_000
    )
  } catch {
    return null
  }
}

export async function parseSseBatchNative(chunk: string): Promise<PtyDaemonParsedSseBatchResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonParsedSseBatchResult>({ type: 'parseSseBatch', chunk }, 2_000)
  } catch {
    return null
  }
}

export async function scrubRemoteTextNative(text: string, roots: string[]): Promise<PtyDaemonRemoteScrubResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonRemoteScrubResult>({ type: 'scrubRemoteText', text, roots }, 2_000)
  } catch {
    return null
  }
}
