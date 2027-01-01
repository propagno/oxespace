import { ParallelAgents } from './ParallelAgents'
import { ConversationHeaderSlot } from './ConversationHeaderSlot'
import { memo, Suspense, useContext, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Archive, ChevronDown, Code, Download, ExternalLink, GitBranch, GitFork, Info, MoreHorizontal, PanelsTopLeft, Pencil, Pin, Plug, Trash2, Type, Waypoints } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button, IconButton, Menu, type MenuEntry } from '../../ui'
import { threadProductName } from '../../../shared/threadProviders'
import type { ProviderAccountRecord } from '../../../shared/types/agentAuth'
import type { ThreadActivity } from '../../../shared/types/agents'
import type { ConversationThread } from '../../../shared/types/thread'
import type { Workspace } from '../../../shared/types/workspace'
import { workspaceColorAttrs } from '../../../shared/workspace-color'
import { chunk, lazyFrom } from '../../lib/chunk'
import { useAccountStore } from '../../store/account.store'
import { useOxeAgentsStore } from '../../store/oxe-agents.store'
import { SergipeMascot } from '../OxeAgents/mascots'
import { THREAD_FONT_DEFAULT, THREAD_FONT_MAX, THREAD_FONT_MIN, useThreadPrefs } from '../../store/thread-prefs.store'
import { THREAD_VIEW_MODES, useThreadViewModeStore } from '../../store/thread-view-mode.store'
import type { ThreadPanel } from '../../store/thread-workbench.store'
import { useThreadStore } from '../../store/thread.store'
import { useUIStore } from '../../store/ui.store'
import { WorkbenchPanelMenu, WorkbenchPanelToggle, type WorkbenchPanelItem } from '../Workbench/WorkbenchPanelMenu'
import { THREAD_BAR_PANELS, THREAD_MENU_PANELS, WORKBENCH_PANELS, panelTitle, type WorkbenchPanelId } from '../Workbench/panelCatalog'
import { parityState } from './parity'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { ThreadCellClose } from './ThreadCellClose'
import { continueThreadOnAccount, formatProviderAccountLabel, isDefaultProviderAccountId, threadAccountId } from './AccountRoutingCanvas'
import routingStyles from './AccountRoutingCanvas.module.css'
import { THREAD_MORE_ACTION_GROUPS, THREAD_MORE_ACTIONS, type NowLineAction, type OpenThreadInCodeTarget, type ThreadMoreActionId } from './threadMoreActions'
import './ThreadHeaderChrome.css'

const AnswerReader = lazyFrom(chunk(() => import('./ThreadAnswerReader')), module => module.ThreadAnswerReader)
const ClaudeArtifactGallery = lazyFrom(chunk(() => import('./ClaudeArtifactGallery')), module => module.ClaudeArtifactGallery)

/** The conversation's DockPanel each shared panel opens (the Browser is the conversation's preview). */
const THREAD_PANEL_OF: Partial<Record<WorkbenchPanelId, ThreadPanel>> = {
  session: 'session', terminal: 'terminal', changes: 'changes', browser: 'preview', git: 'git', files: 'files', search: 'search', background: 'background',
  httpCalls: 'network', queries: 'queries', containers: 'containers'
}

/** The badge's short count: none at 0, "99+" above 99 (OXC-4). */
function changesBadge(count: number): string | undefined {
  return count > 0 ? (count > 99 ? '99+' : String(count)) : undefined
}

/**
 * The quiet header of AG-10 §2.6 (OXE-167) with OXC-4's panels (OXE-169): the title, the conversation's own worktree
 * when it has one, then the four panel toggles of THREAD_BAR_PANELS, Mais
 * painéis, a separator and the ⋯ menu in four groups. The panels open to the right, one at a time. The agent ·
 * workspace?.name · access line and the NowLine strip are no longer drawn here: the sidebar and the composer say them,
 * the request and failure cards own their actions.
 */
export const ThreadHeader = memo(function ThreadHeader({
  thread,
  workspace,
  pending,
  running,
  agentSnapshot,
  hasExecution = false,
  activePanel,
  changesCount = 0,
  toolPanels = [],
  cell,
  onTogglePanel,
  onCommand,
  onExport,
  onDelegate,
  onPin,
  onOpenInCode,
  hasPullRequest = false,
  personalSpace = false,
  onNowAction,
  onCloseCell
}: {
  thread?: ConversationThread
  workspace?: Workspace
  branch?: string
  moved?: string | null
  activity?: ThreadActivity | null
  irreversible?: boolean
  hasPullRequest?: boolean
  /** Lean header mode for personal space conversations (`~/.oxespace/agents/<slug>`): omits Git/worktree/diff/PR controls. */
  personalSpace?: boolean
  pending: boolean
  running: boolean
  agentSnapshot?: import('../../../shared/types/thread').ThreadSnapshot
  hasExecution?: boolean
  activePanel?: ThreadPanel | null
  /** The files the Changes panel lists: the own worktree's diff, or the files the turns changed in a shared folder. */
  changesCount?: number
  /** The tool tabs main lists for the conversation (Queries, Containers): Mais painéis offers them after its own (OXC-4). */
  toolPanels?: readonly WorkbenchPanelId[]
  cell?: 'primary' | 'secondary'
  onTogglePanel: (panel: ThreadPanel, keepOpen?: boolean) => void
  onCommand: (command: string) => void
  onExport?: () => void
  onImport?: () => void
  onDelegate: () => void
  onPin: () => void
  /** Opens the conversation's folder and native session in OxeCode: its own worktree, else its root. */
  onOpenInCode?: (target: OpenThreadInCodeTarget) => void | Promise<void>
  onNowAction?: (action: NowLineAction) => void
  /** The pending request's own buttons are on screen. */
  requestInView?: boolean
  onCloseCell?: () => void
}) {
  const { t } = useTranslation('thread')
  const moreRef = useRef<HTMLButtonElement>(null)
  const [gallery, setGallery] = useState<typeof agentSnapshot>()
  const [reading, setReading] = useState<{ first: string; second?: string }>()
  const readingHere = useThreadStore(state => !!reading && state.selectedId === reading.first &&
    (!reading.second || state.secondaryId === reading.second))
  useEffect(() => {
    if (reading && !readingHere) setReading(undefined)
  }, [reading, readingHere])
  const headingRef = useRef<HTMLHeadingElement>(null)
  const threadFontSize = useThreadPrefs(state => state.fontSize)
  const setThreadFontSize = useThreadPrefs(state => state.setFontSize)
  const previousLevel = useRef<'normal' | 'summary'>('normal')
  const viewMode = useThreadViewModeStore(state => state.mode)
  const accounts = useAccountStore(state => state.accounts)
  const personalAgents = useOxeAgentsStore(state => state.agents)
  const linkedPersonalAgent = useMemo(() => {
    if (!thread) return null
    const slug = thread.projectId?.startsWith('oxeagent:')
      ? thread.projectId.slice('oxeagent:'.length)
      : thread.customAgentId?.startsWith('personal:')
        ? thread.customAgentId.slice('personal:'.length)
        : null
    if (!slug) return null
    return personalAgents.find(item => item.slug === slug || item.id === slug) ?? null
  }, [thread, personalAgents])
  const linkedAgentLiveState = thread?.status === 'approval' ? 'needs-you' : running ? 'working' : 'idle'
  const [switchingAccount, setSwitchingAccount] = useState(false)
  const [renamingTitle, setRenamingTitle] = useState(false)
  const [draftTitle, setDraftTitle] = useState('')
  const renameButtonRef = useRef<HTMLButtonElement>(null)
  const renameFromButton = useRef(false)
  const commitGuardRef = useRef(false)
  const canRenameInline = Boolean(thread && !pending)

  useEffect(() => {
    setRenamingTitle(false)
    setGallery(undefined)
    setReading(undefined)
  }, [thread?.id])

  const startInlineRename = (fromButton = false): void => {
    if (!canRenameInline) return
    renameFromButton.current = fromButton
    commitGuardRef.current = false
    setDraftTitle(thread?.title?.trim() ?? '')
    setRenamingTitle(true)
  }

  const restoreRenameFocus = (): void => {
    requestAnimationFrame(() => {
      if (renameFromButton.current && renameButtonRef.current) renameButtonRef.current.focus({ preventScroll: true })
      else headingRef.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions)
    })
  }

  const commitInlineRename = (restoreFocus = false): void => {
    if (commitGuardRef.current) return
    commitGuardRef.current = true
    const next = draftTitle.trim()
    setRenamingTitle(false)
    if (next && next !== (thread?.title?.trim() ?? '')) {
      onCommand(`/rename ${next}`)
    }
    if (restoreFocus) restoreRenameFocus()
  }

  const cancelInlineRename = (): void => {
    commitGuardRef.current = true
    setRenamingTitle(false)
    restoreRenameFocus()
  }

  const currentAccountId = threadAccountId(thread)
  const providerAccounts = thread ? accounts.filter(acc => acc.provider === thread.provider) : []
  const otherProviderAccounts = thread ? accounts.filter(acc => acc.provider !== thread.provider) : []
  const hasCustomAccount = Boolean(thread && !isDefaultProviderAccountId(currentAccountId, thread.provider))
  const showAccountChip = Boolean(thread && (providerAccounts.length > 1 || hasCustomAccount))
  const activeAccount = thread
    ? providerAccounts.find(acc => acc.id === currentAccountId)
      ?? providerAccounts.find(acc => acc.isDefault)
      ?? providerAccounts[0]
    : undefined
  const activeAccountLabel = activeAccount
    ? formatProviderAccountLabel(activeAccount, t)
    : currentAccountId ?? t('accounts.multi.defaultName')

  const handleSwitchAccount = async (target: ProviderAccountRecord): Promise<void> => {
    if (!thread || switchingAccount) return
    setSwitchingAccount(true)
    try {
      await continueThreadOnAccount({ threadId: thread.id, account: target, t, toastSource: 'header' })
    } finally {
      setSwitchingAccount(false)
    }
  }

  const buildAccountMenuItems = (): MenuEntry[] => {
    if (!thread) return []
    const items: MenuEntry[] = []
    if (providerAccounts.length > 0) {
      items.push({ type: 'label', label: t('accounts.multi.sameProviderGroup', { provider: threadProductName(thread.provider) }) })
      for (const acc of providerAccounts) {
        const isCurrent = activeAccount ? acc.id === activeAccount.id : acc.id === currentAccountId
        items.push({
          type: 'check',
          label: formatProviderAccountLabel(acc, t),
          icon: <AgentProviderIcon provider={acc.provider} size={14} />,
          checked: isCurrent,
          disabled: isCurrent || pending || running || switchingAccount,
          onSelect: () => { void handleSwitchAccount(acc) }
        })
      }
    }
    if (otherProviderAccounts.length > 0) {
      if (items.length > 0) items.push({ type: 'separator' })
      items.push({ type: 'label', label: t('accounts.multi.otherProvidersGroup') })
      for (const acc of otherProviderAccounts) {
        items.push({
          label: `${threadProductName(acc.provider)} · ${formatProviderAccountLabel(acc, t)}`,
          icon: <AgentProviderIcon provider={acc.provider} size={14} />,
          disabled: pending || running || switchingAccount,
          onSelect: () => { void handleSwitchAccount(acc) }
        })
      }
    }
    return items
  }

  useEffect(() => {
    if (thread?.id && document.activeElement === document.body) {
      // OXE-534: a focus the app moves here is no keyboard step of the person's, so it draws no ring (Chromium's
      // focusVisible option; FocusOptions in lib.dom does not list it yet).
      headingRef.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions)
    }
  }, [thread?.id])

  const iconFor = (id: ThreadMoreActionId) => {
    switch (id) {
      case 'rename': return <Pencil size={14} aria-hidden="true" />
      case 'pin': return <Pin size={14} aria-hidden="true" />
      case 'delegate': return <Waypoints size={14} aria-hidden="true" />
      case 'mcp': return <Plug size={14} aria-hidden="true" />
      case 'text-size': return <Type size={14} aria-hidden="true" />
      // A checkable entry has no icon: its left column is the check (OXE-13).
      case 'show-every-tool-call': return undefined
      case 'details': return <Info size={14} aria-hidden="true" />
      case 'fork': return <GitFork size={14} aria-hidden="true" />
      case 'export': return <Download size={14} aria-hidden="true" />
      case 'archive': return <Archive size={14} aria-hidden="true" />
      case 'delete': return <Trash2 size={14} aria-hidden="true" />
    }
  }

  const buildMenuItems = (): MenuEntry[] => {
    if (!thread) {
      return [{
        label: t('moreActions.mcp'),
        icon: <Plug size={14} aria-hidden="true" />,
        onSelect: () => useUIStore.getState().openMcpPanel()
      }]
    }
    const forkParity = parityState({ manifest: thread.capabilities, provider: thread.provider }, 'fork')
    const toEntry = (entry: { id: string; label: string }): MenuEntry => {
      const id = entry.id as ThreadMoreActionId
      switch (id) {
        case 'rename':
          return { label: entry.label, icon: iconFor(id), disabled: pending, onSelect: () => onCommand('/rename') }
        case 'pin':
          return { label: thread.pinned ? t('moreActions.unpin') : entry.label, icon: iconFor(id), disabled: pending, onSelect: onPin }
        case 'delegate':
          return { label: entry.label, icon: iconFor(id), disabled: pending || running, onSelect: onDelegate }
        case 'mcp':
          return { label: entry.label, icon: iconFor(id), onSelect: () => useUIStore.getState().openMcpPanel() }
        case 'text-size': {
          const textSizeLabel = `${t('header.textSize')} · ${threadFontSize} px`
          return {
            type: 'submenu',
            label: textSizeLabel,
            icon: iconFor(id),
            testId: 'thread-text-size-submenu',
            items: [
              {
                label: t('header.larger'),
                keepOpen: true,
                disabled: threadFontSize >= THREAD_FONT_MAX,
                onSelect: () => setThreadFontSize(Math.min(THREAD_FONT_MAX, threadFontSize + 1))
              },
              {
                label: t('header.smaller'),
                keepOpen: true,
                disabled: threadFontSize <= THREAD_FONT_MIN,
                onSelect: () => setThreadFontSize(Math.max(THREAD_FONT_MIN, threadFontSize - 1))
              },
              {
                label: t('header.resetSize'),
                shortcut: `${THREAD_FONT_DEFAULT} px`,
                keepOpen: true,
                disabled: threadFontSize === THREAD_FONT_DEFAULT,
                onSelect: () => setThreadFontSize(THREAD_FONT_DEFAULT)
              }
            ]
          }
        }
        case 'show-every-tool-call':
          return {
            type: 'check',
            label: entry.label,
            checked: viewMode === 'verbose' || viewMode === 'debug',
            onSelect: () => {
              const store = useThreadViewModeStore.getState()
              if (store.mode === 'summary' || store.mode === 'normal') {
                previousLevel.current = store.mode
                store.setMode('verbose')
              } else store.setMode(previousLevel.current)
            }
          }
        case 'details':
          return { label: activePanel === 'session' ? t('workbench.close') : entry.label, icon: iconFor(id), onSelect: () => onTogglePanel('session') }
        case 'fork':
          return {
            label: entry.label,
            icon: iconFor(id),
            disabled: pending || !forkParity.enabled,
            onSelect: () => onCommand('/fork')
          }
        case 'export':
          return { label: entry.label, icon: iconFor(id), disabled: !onExport || pending, onSelect: () => onExport?.() }
        // Archive is reversible (neutral); Delete is the sole destructive action, isolated last (U7 / BRD-21).
        case 'archive':
          return { label: entry.label, icon: iconFor(id), disabled: pending, onSelect: () => onCommand('/archive') }
        case 'delete':
          return { label: entry.label, icon: iconFor(id), danger: true, disabled: pending, onSelect: () => onCommand('/delete') }
      }
    }
    const byId = new Map(THREAD_MORE_ACTIONS.map((entry): [string, MenuEntry] => [entry.id, toEntry(entry)]))
    const openPath = thread.ownedWorktree?.path ?? thread.rootPath
    const openInCode: MenuEntry = {
      label: thread.ownedWorktree ? t('moreActions.openWorktreeInCode') : t('moreActions.openInCode'),
      icon: <Code size={14} aria-hidden="true" />,
      disabled: !onOpenInCode || !openPath,
      onSelect: () => {
        if (!openPath) return
        void onOpenInCode?.({
          path: openPath,
          provider: thread.provider,
          nativeSessionId: thread.nativeSessionId ?? null,
          title: thread.title ?? null
        })
      }
    }
    const presentation: MenuEntry = {
      type: 'submenu', label: t('presentation.title'),
      items: [{
        type: 'radio', value: viewMode,
        options: THREAD_VIEW_MODES.map(mode => ({ value: mode, label: t(`presentation.${mode}`) })),
        onValueChange: value => {
          const mode = THREAD_VIEW_MODES.find(item => item === value)
          if (mode) useThreadViewModeStore.getState().setMode(mode)
        }
      }]
    }
    const openPullRequest: MenuEntry[] = !personalSpace && hasPullRequest && onNowAction
      ? [{ label: t('nowLine.actions.openPr'), icon: <ExternalLink size={14} aria-hidden="true" />, onSelect: () => onNowAction('open-pr') }]
      : []
    const read: MenuEntry = {
      label: t(cell ? 'header.compareAnswers' : 'header.focusAnswer'),
      icon: <PanelsTopLeft size={14} aria-hidden="true" />,
      onSelect: () => {
        const { selectedId, secondaryId, snapshot } = useThreadStore.getState()
        if (!selectedId || selectedId !== snapshot?.thread.id || thread.id !== (cell === 'secondary' ? secondaryId : selectedId)) return
        if (cell && !secondaryId) return
        setReading({ first: selectedId, second: cell ? secondaryId ?? undefined : undefined })
      }
    }
    return THREAD_MORE_ACTION_GROUPS.flatMap((group, index): MenuEntry[] => [
      ...(index > 0 ? [{ type: 'separator' } as MenuEntry] : []),
      ...(index === 0 && agentSnapshot?.thread.id === thread.id ? [read] : []),
      ...group.flatMap(id => {
        if (id === 'show-every-tool-call' && (hasExecution || running || viewMode === 'debug')) return [byId.get(id)!, presentation]
        if (id === 'details' && thread.provider === 'claude' && agentSnapshot?.thread.id === thread.id) {
          return [byId.get(id)!, {
            label: t('gallery.title'), icon: <PanelsTopLeft size={14} aria-hidden="true" />,
            onSelect: () => setGallery(agentSnapshot)
          }]
        }
        if (id === 'open-in-code') return [openInCode]
        if (id === 'open-pull-request') return openPullRequest
        return byId.has(id) ? [byId.get(id)!] : []
      })
    ])
  }

  /** One shared panel as this conversation's toggle or menu entry; the Changes one carries its file count. */
  const panelItem = (id: WorkbenchPanelId): WorkbenchPanelItem[] => {
    const panel = THREAD_PANEL_OF[id]
    if (!panel) return []
    const counted = id === 'changes' && changesCount > 0
    return [{
      id,
      label: counted ? t('panels.changesCount', { count: changesCount }) : WORKBENCH_PANELS[id].label,
      title: id === 'changes' ? panelTitle(id) + ' · ' + t('header.countScope')
        : id === 'browser' ? panelTitle(id) + ' · ' + t('header.browserRetention') : panelTitle(id),
      active: activePanel === panel,
      onToggle: () => onTogglePanel(panel),
      badge: id === 'changes' ? changesBadge(changesCount) : undefined
    }]
  }

  // A conversation gets its title from its first message; until then its title is empty and the heading said nothing.
  const hostControls = useContext(ConversationHeaderSlot)
  const heading = thread?.title?.trim() || (thread ? t('view.newConversation') : workspace ? t('header.projectConversations') : 'Chat')

  return (
    <header className="thread-heading" data-ui="chat-header" {...(workspace ? workspaceColorAttrs(workspace) : {})}>
      {hostControls}
      <div className="thread-heading-identity">
        <div className="thread-heading-title-row" data-empty={!thread || undefined}>
          <div className="thread-heading-title-main">
            {hostControls ? null : linkedPersonalAgent ? (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  className="thread-heading-agent-hero"
                  data-testid="thread-header-agent-pill"
                  style={{ '--agent-pill-tint': linkedPersonalAgent.face.color } as CSSProperties}
                  title={linkedPersonalAgent.role ? `${linkedPersonalAgent.name} · ${linkedPersonalAgent.role}` : linkedPersonalAgent.name}
                  onClick={() => useUIStore.getState().openAgentInStudio({ kind: 'personal', id: linkedPersonalAgent.id })}
                >
                  <span className="thread-heading-agent-medallion" aria-hidden="true">
                    <SergipeMascot face={linkedPersonalAgent.face} size={20} state={linkedAgentLiveState} interactive decorative />
                  </span>
                  <span className="thread-heading-agent-name">{linkedPersonalAgent.name}</span>
                </Button>
                <span className="thread-heading-agent-sep" aria-hidden="true">/</span>
              </>
            ) : thread?.provider ? (
              <span
                className="thread-heading-provider-mark"
                data-testid="thread-header-provider-icon"
                data-provider={thread.provider}
              >
                <AgentProviderIcon provider={thread.provider} size={16} />
              </span>
            ) : null}
            {renamingTitle ? (
              <input
                type="text"
                autoFocus
                onFocus={event => event.currentTarget.select()}
                className="thread-heading-rename-input"
                aria-label={t('moreActions.rename')}
                value={draftTitle}
                placeholder={heading}
                onChange={event => setDraftTitle(event.currentTarget.value)}
                onKeyDown={event => {
                  event.stopPropagation()
                  if (event.nativeEvent.isComposing) return
                  if (event.key === 'Enter') { event.preventDefault(); commitInlineRename(true) }
                  if (event.key === 'Escape') { event.preventDefault(); cancelInlineRename() }
                }}
                onBlur={() => commitInlineRename(false)}
              />
            ) : (
              <div className="thread-heading-title-group">
                <h1
                  ref={headingRef}
                  tabIndex={-1}
                  data-truncate-tip
                  title={heading}
                  data-ui="chat-title"
                  className={[canRenameInline ? 'is-renamable' : '', linkedPersonalAgent ? 'is-agent-subtopic' : ''].filter(Boolean).join(' ') || undefined}
                  onDoubleClick={() => startInlineRename()}
                  onKeyDown={event => {
                    if (canRenameInline && event.key === 'F2') { event.preventDefault(); startInlineRename() }
                  }}
                >
                  <span className="thread-heading-title-text">{heading}</span>
                </h1>
                {canRenameInline && (
                  <IconButton ref={renameButtonRef} size="sm" label={t('moreActions.rename')} aria-keyshortcuts="F2"
                    className="thread-heading-edit-hint" icon={<Pencil size={13} aria-hidden="true" />}
                    onClick={() => startInlineRename(true)}
                    onKeyDown={event => {
                      if (event.key === 'F2') { event.preventDefault(); startInlineRename(true) }
                    }}
                  />
                )}
              </div>
            )}
            {showAccountChip && (
              <Menu
                label={t('accounts.multi.switchAccountAria', { label: activeAccountLabel })}
                align="start"
                items={buildAccountMenuItems()}
                trigger={
                  <Button
                    size="sm"
                    variant="ghost"
                    className={routingStyles.headerAccountChip}
                    data-ui="thread-account-chip"
                    disabled={pending || running || switchingAccount}
                    aria-label={t('accounts.multi.switchAccountAria', { label: activeAccountLabel })}
                    title={t('accounts.multi.switchAccountTitle', { label: activeAccountLabel })}
                  >
                    <span className={routingStyles.headerChipDot} aria-hidden="true" />
                    <span className={routingStyles.headerChipLabel}>{activeAccountLabel}</span>
                    <ChevronDown size={12} aria-hidden="true" />
                  </Button>
                }
              />
            )}
            {!personalSpace && thread?.ownedWorktree && (
              <span className="thread-heading-worktree" data-ui="chat-worktree" title={thread.ownedWorktree.path}>
                <GitBranch size={12} aria-hidden="true" />
                <span>{thread.ownedWorktree.branch}</span>
              </span>
            )}
          </div>
          <div className="thread-heading-actions">
            {agentSnapshot && <ParallelAgents key={agentSnapshot.thread.id} snapshot={agentSnapshot} />}
            {thread && THREAD_BAR_PANELS.filter(id => !personalSpace || id !== 'changes').flatMap(panelItem).map(item => (
              <WorkbenchPanelToggle key={item.id} ui="panel-toggle" iconOnly className="thread-header-panel" item={item} />
            ))}
            {thread && <WorkbenchPanelMenu items={[...new Set([...THREAD_MENU_PANELS, ...toolPanels])].filter(id => !personalSpace || id !== 'git').flatMap(panelItem)} />}
            {thread && <span className="thread-heading-separator" aria-hidden="true" />}
            <Menu
              label={t('header.moreActions')}
              compact
              align="end"
              items={buildMenuItems()}
              trigger={
                <IconButton
                  size="md"
                  className="thread-icon-action"
                  ref={moreRef}
                  label={t('header.moreActions')}
                  title={t('header.moreActions')}
                  icon={<MoreHorizontal size={16} aria-hidden="true" />}
                />
              }
            />
            {(cell === 'secondary' || onCloseCell) && <ThreadCellClose cell={cell ?? 'secondary'} onClose={onCloseCell} />}
          </div>
        </div>
      </div>
      {reading && readingHere && <Suspense fallback={null}>
        <AnswerReader {...reading} onClose={() => setReading(undefined)} returnFocusTo={() => moreRef.current} />
      </Suspense>}
      {gallery && gallery.thread.id === thread?.id && <Suspense fallback={null}>
        <ClaudeArtifactGallery snapshot={gallery} trigger={moreRef} onClose={() => setGallery(undefined)} />
      </Suspense>}
    </header>
  )
})
