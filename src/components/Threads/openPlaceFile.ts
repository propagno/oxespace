import { createElement, type ReactElement } from 'react'
import { i18n } from '../../i18n'
import { Dialog, toast } from '../../ui'
import type { ThreadSnapshot } from '../../../shared/types/thread'
import type { ThreadPlace } from '../../../shared/types/thread-places'
import { useEditorStore } from '../../store/editor.store'
import { useThreadStore } from '../../store/thread.store'
import { useThreadWorkbenchStore } from '../../store/thread-workbench.store'
import { threadWorkingRoot } from './threadChanges'
import { OutsideFileTab, placeApi, relativeToPlace } from './OutsideFileTab'

// Only contexts already registered for this project. Main verifies the root
// and canonical path again on read/reveal. Never infer a root from link text.
export function registeredFileRoot(workspaceId: string, path: string): string | undefined {
  const project = useThreadStore.getState().projects.find(item => 'thread:' + item.projectId === workspaceId)
  return project?.contexts.map(context => context.rootPath)
    .filter(root => relativeToPlace(root, path))
    .sort((a, b) => b.length - a.length)[0]
}

async function snapshotOf(threadId: string): Promise<ThreadSnapshot | null> {
  const state = useThreadStore.getState()
  const cached = state.snapshotCache[threadId] ?? (state.snapshot?.thread.id === threadId ? state.snapshot : null)
  if (cached) return cached
  try { return (await window.oxe?.thread?.read(threadId)) ?? null } catch { return null }
}

/** One read-only dialog at a time, mounted on its own root so any caller (a link, a menu item) can open it. */
let closeOpen: (() => void) | null = null
async function showReadOnly(relativePath: string, body: ReactElement): Promise<void> {
  const { createRoot } = await import('react-dom/client')
  closeOpen?.()
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const close = (): void => {
    if (closeOpen === close) closeOpen = null
    root.unmount()
    host.remove()
  }
  closeOpen = close
  const sheet = /\.(csv|tsv)$/i.test(relativePath)
  root.render(createElement(Dialog, {
    title: createElement('span', { title: relativePath }, relativePath),
    size: sheet ? 'xl' : 'lg', expandable: sheet, className: sheet ? 'thread-sheet-dialog' : undefined, onClose: close,
    onEscapeKeyDown: event => {
      if (sheet && event.target instanceof HTMLInputElement && event.target.type === 'search' && event.target.value) event.preventDefault()
    }
  }, body))
}

/**
 * A16/A17: opens a path main resolved. A file of the thread's own checkout or one of its worktrees opens in the
 * editor at its line; a file of an outside folder or another repository opens read only (A17), never in an editable
 * surface. Anything else says it could not be opened.
 */
export async function openPlaceFile(input: { threadId: string; path: string; placeId: string | null; line?: number }): Promise<void> {
  const { threadId, path, placeId, line } = input
  const api = placeApi()
  const places: ThreadPlace[] = api?.places ? ((await api.places(threadId).catch(() => null))?.places ?? []) : []
  const place = placeId === null ? undefined : places.find(entry => entry.id === placeId)
  if (place && (place.kind === 'outside' || place.kind === 'checkout')) {
    const relativePath = relativeToPlace(place.path, path)
    if (relativePath) return showReadOnly(relativePath, createElement(OutsideFileTab, { threadId, placeId: place.id, relativePath }))
  }
  const snapshot = await snapshotOf(threadId)
  if (snapshot) {
    const roots = [
      ...(place && (place.kind === 'root' || place.kind === 'worktree') ? [place.path] : []),
      threadWorkingRoot(snapshot.thread),
      snapshot.thread.rootPath
    ].filter((root): root is string => Boolean(root))
    // A report created in a registered sibling may not have a thread_place
    // (for example, output written by a shell command).
    const sibling = !roots.some(root => relativeToPlace(root, path)) && registeredFileRoot(snapshot.thread.workspaceId, path)
    if (sibling) roots.push(sibling)
    for (const root of roots) {
      const relativePath = relativeToPlace(root, path)
      if (!relativePath) continue
      // Editor tabs share a relative-path key. A report from a sibling worktree
      // must not reuse a tab (or unsaved draft) from a different checkout.
      const otherCheckout = root !== threadWorkingRoot(snapshot.thread)
      const report = otherCheckout && /\.(md|markdown|pdf|json|log|txt)$/i.test(relativePath)
      if (sibling || (!line && (report || /\.(csv|tsv|html?)$/i.test(relativePath)))) {
        const { ThreadDocument } = await import('./ThreadDocument')
        return showReadOnly(relativePath, createElement(ThreadDocument, { workspaceId: snapshot.thread.workspaceId, rootPath: root, relativePath }))
      }
      void useEditorStore.getState().openFile({ workspaceId: snapshot.thread.workspaceId, rootPath: root, relativePath, ...(line !== undefined ? { line } : {}) })
      useThreadWorkbenchStore.getState().setView(threadId, { panel: 'files' })
      return
    }
  }
  toast({ title: i18n.t('thread:inlinePath.notFound', { path }), intent: 'warning' })
}
