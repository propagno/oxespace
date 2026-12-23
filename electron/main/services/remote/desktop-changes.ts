/**
 * OXE-518 · "The desktop changed a workspace": a pane renamed, created, closed or moved, a workspace added, removed or
 * reordered, from the window (workspace IPC) or from an agent (the internal MCP). The phone's `workspaces` topic
 * listens here, so a desktop change reaches the phone at once instead of on its 2 s read. Kept apart from the gateway
 * so the main entry carries only these few lines; nothing listens until a phone subscribes.
 */
const listeners = new Set<() => void>()

export function desktopWorkspacesChanged(): void {
  for (const listener of [...listeners]) { try { listener() } catch { /* a closed subscription */ } }
}

export function onDesktopWorkspacesChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
