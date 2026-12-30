import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { threadAgentName } from '../../../shared/threadProviders'
import type { ConversationThread } from '../../../shared/types/thread'
import { isSameRootPath } from '../../../shared/utils/path'
import { useWorkspaceStore } from '../../store/workspace.store'
import { Button, Dialog, ErrorState } from '../../ui'
import { NATIVE_SESSION_ID } from './threadCommandPanels'
import { openPaneInCode } from './ThreadTerminalTab'

type Target = { workspaceId: string; paneId: string }

const rootOf = (thread: ConversationThread) => thread.ownedWorktree?.path ?? thread.rootPath

async function codeWorkspace(thread: ConversationThread) {
  const root = rootOf(thread)
  const matches = (await window.oxe.workspace.list()).filter(workspace =>
    isSameRootPath(workspace.rootPath, root, window.oxe.app.platform))
  return matches.find(workspace => workspace.id === thread.workspaceId) ?? matches[0]
}

// An idle chat still owns its history. Only focus a live pane with a confirmed native
// session. The general Open in Code action can launch a second CLI if the pane exits.
async function liveTarget(thread: ConversationThread): Promise<Target | null> {
  const sessionId = thread.nativeSessionId
  if (!sessionId || !NATIVE_SESSION_ID.test(sessionId) || !rootOf(thread)?.trim() ||
    thread.status !== 'idle' || thread.cliActive || thread.queue?.length || thread.background?.running) return null
  const workspace = await codeWorkspace(thread)
  if (!workspace) return null
  const candidates = workspace.panes.filter(pane => pane.type === 'terminal' && pane.rowIndex >= 0 && pane.columnIndex >= 0 &&
    isSameRootPath(pane.rootPath ?? workspace.rootPath, rootOf(thread), window.oxe.app.platform))
  const matches = await Promise.all(candidates.map(async pane => {
    const status = await window.oxe.terminal.status(pane.id)
    const session = status.agentSession
    if (status.launchDirectory && !isSameRootPath(status.launchDirectory, rootOf(thread), window.oxe.app.platform)) return null
    if (!status.running || !session || (session.source !== 'launch' && session.source !== 'hook') ||
      session.agent !== thread.provider || session.sessionId.toLowerCase() !== sessionId.toLowerCase()) return null
    return { paneId: pane.id, workspaceId: workspace.id }
  }))
  const live = matches.filter(target => target !== null)
  return live.length === 1 ? live[0] : null
}

async function newTerminal(thread: ConversationThread): Promise<Target> {
  const store = useWorkspaceStore.getState()
  const existing = await codeWorkspace(thread)
  const workspace = existing ?? await store.createWorkspace({ rootPath: rootOf(thread), layoutPreset: 1, autoStart: true })
  if (existing && !store.workspaces.some(item => item.id === workspace.id)) await store.bootstrap()
  // Workspace creation may have returned an existing workspace. Never choose an agent
  // pane or a running terminal as the empty shell.
  const first = workspace.panes[0]
  const blank = !existing && workspace.panes.length === 1 && first.type === 'terminal' &&
    first.status === 'idle' && !first.agentProfileId && !first.originPaneId && !first.rootPath
  return { workspaceId: workspace.id, paneId: blank ? first.id : await store.createPane(workspace.id) }
}

export default function ThreadCommandTerminal({ name, thread, onClose, returnFocusTo }: {
  name: string
  thread: ConversationThread
  onClose: () => void
  returnFocusTo: () => HTMLElement | null
}) {
  const { t } = useTranslation('thread')
  const [target, setTarget] = useState<Target | null>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const active = useRef(false)
  useEffect(() => {
    active.current = true
    void liveTarget(thread).catch(() => null).then(value => { if (active.current) setTarget(value) })
    return () => { active.current = false }
  }, [thread])

  const open = async () => {
    if (busy || target === undefined) return
    setBusy(true)
    setError('')
    try {
      const next = target ? await liveTarget(thread).catch(() => null) : await newTerminal(thread)
      if (!active.current) return
      if (!next || target && (next.paneId !== target.paneId || next.workspaceId !== target.workspaceId)) {
        setTarget(null)
        setError(t('commandDialog.resumeUnavailable'))
        return
      }
      openPaneInCode(next)
      onClose()
    } catch {
      setError(t('sidebar.openInCodeFailed'))
    } finally { setBusy(false) }
  }
  const copy = async () => {
    setError('')
    try {
      await navigator.clipboard.writeText('/' + name)
      setCopied(true)
    } catch { setError(t('commandDialog.copyFailed')) }
  }
  const hint = target === undefined ? t('common.loading') : target
    ? t('commands.terminalSession')
    : t('commands.terminalEmpty')
  return <Dialog size="md" title={t('commands.notIntegrated', { name })} description={hint}
    returnFocusTo={returnFocusTo} closeLabel={t('common.close')} onClose={() => { if (!busy) onClose() }}
    actions={{
      extra: <Button disabled={busy} onClick={() => void copy()}>{copied ? t('markdown.copied') : t('prTab.copyCommand')}</Button>,
      cancel: { label: t('common.cancel'), disabled: busy },
      primary: { label: target ? t('terminalTab.open') : t('terminal.new'), loading: busy, disabled: target === undefined || !rootOf(thread)?.trim(), onClick: () => void open() }
    }}>
    <p>{threadAgentName(thread.provider)} · <code>/{name}</code></p>
    <p>{t('approvalDetails.directory', { path: rootOf(thread) })}</p>
    {error && <ErrorState compact title={error} />}
  </Dialog>
}
