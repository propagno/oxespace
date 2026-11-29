import { parentPort } from 'node:worker_threads'
import { discoverPaneProviderSession, type PaneSessionDiscoveryInput } from '../services/agent-state/pane-session-resolver'

/**
 * OXE-548 · The agent-session look of a pane (Antigravity brain/, Claude projects/, Codex sessions/ and its state
 * database), off the main loop: the same synchronous scan, run here one request at a time. Read-only; the roots and the
 * folder come from main, never from a window.
 */
parentPort?.on('message', (message: { requestId: number; input: PaneSessionDiscoveryInput }) => {
  try {
    parentPort?.postMessage({ requestId: message.requestId, result: discoverPaneProviderSession(message.input) })
  } catch (error) {
    parentPort?.postMessage({ requestId: message.requestId, error: error instanceof Error ? error.message : 'Session discovery failed' })
  }
})
