import type { WebContents } from 'electron'
import { IPC_CHANNELS } from '../../../shared/types/ipc'
import type { ThreadStreamChunk } from '../../../shared/types/thread'

/** Only main frames admitted by the IPC sender guard may bind their two displayed threads. */
export class ThreadStreamTargets {
  private readonly active = new Map<WebContents, { threads: Map<string, string>; release: () => void }>()

  replace(sender: WebContents, targets: { id: string; workspaceId: string }[], workspaceOf: (id: string) => string): void {
    this.clear(sender)
    if (!targets.length || sender.isDestroyed()) return
    const threads = new Map<string, string>()
    for (const { id, workspaceId } of targets) {
      if (workspaceOf(id) !== workspaceId) throw Error('Thread workspace changed')
      threads.set(id, workspaceId)
    }
    const release = () => this.clear(sender)
    this.active.set(sender, { threads, release })
    sender.once('destroyed', release)
    sender.once('did-start-loading', release)
    sender.once('render-process-gone', release)
  }

  clear(sender: WebContents): void {
    const binding = this.active.get(sender)
    if (!binding) return
    this.active.delete(sender)
    sender.removeListener('destroyed', binding.release)
    sender.removeListener('did-start-loading', binding.release)
    sender.removeListener('render-process-gone', binding.release)
  }

  publish(threadId: string, chunks: ThreadStreamChunk[], workspaceOf: () => string, owner?: string): void {
    let workspaceId: string | undefined
    for (const [sender, binding] of this.active) {
      if (!binding.threads.has(threadId)) continue
      try {
        workspaceId ??= workspaceOf()
        if (sender.isDestroyed() || binding.threads.get(threadId) !== workspaceId) { this.clear(sender); continue }
        sender.send(IPC_CHANNELS.thread.onStream, { threadId, chunks, owner, sentAt: performance.timeOrigin + performance.now() })
      } catch { this.clear(sender) }
    }
  }

  stop(): void { for (const sender of this.active.keys()) this.clear(sender) }
}
