import { Check, ChevronDown, ChevronRight, CircleHelp, Copy, Globe, History, Info, Keyboard, LayoutGrid, Maximize2, MessageSquare, Minimize2, MoreHorizontal, PanelBottom, PanelRight, Pencil, RotateCcw, Search, SquareTerminal, X } from 'lucide-react'
import { Suspense, useEffect, useId, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import type { AgentProfile, AgentProvider } from '../../../shared/types/agent'
import type { TerminalStatusResult } from '../../../shared/types/ipc'
import type { Workspace, WorkspacePane } from '../../../shared/types/workspace'
import { useTerminalStore } from '../../store/terminal.store'
import { useUIStore } from '../../store/ui.store'
import { useWorkspaceStore } from '../../store/workspace.store'
import { formatPortChip } from '../Terminal/localPortDetector'
import { workspaceColorAttrs } from '../../../shared/workspace-color'
import { derivePaneDisplayState, resolvePaneIdentity } from '../../utils/paneDisplay'
import { EnableResumeMenuItem, PaneHooksNotice, PaneResumeMarker, PaneResumeOutcome, StartFreshMenuItem, usePaneResume } from '../AgentSessions/PaneResume'
import { PaneContent } from '../Panes/PaneContent'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { PaneBranchBadge } from '../Panes/PaneBranchBadge'
import { Badge, Button, Dialog, IconButton, Notice, PaneHeader, StatusSignal } from '../../ui'
import { copyText } from '../../ui/clipboard'
import paneMenu from './PaneMenu.module.css'
import { fitPaneMenuPlacement, paneMenuAtPointer, paneMenuPlacement, statusBarFloor, type PaneMenuPlacement } from './paneMenuPlacement'
import { DetailList } from '../Navigation/DetailList'
import { formatDateTime } from '../../utils/formatTime'
import { i18n } from '../../i18n'
import { PanePhoneHeaderMark, PanePhoneMenuItems } from './PanePhoneWrite'
import { isAutoFocusingTerminal } from '../../keyboard/terminalFocus'

import { chunk, lazyFrom } from '../../lib/chunk'

const tc = i18n.getFixedT(null, 'code')
const detailRows = (items: Array<[string, ReactNode]>): Array<{ label: string; detail: ReactNode }> => items.map(([label, detail]) => ({ label, detail }))
// Opened on request only, so they stay out of the startup bundle.
export const STATUS_EXPLAIN_DIALOG_CHUNK = chunk(() => import('./StatusExplainDialog'))
export const TERMINAL_FOCUS_MENU_ITEMS_CHUNK = chunk(() => import('./TerminalFocusMenuItems'))
const StatusExplainDialog = lazyFrom(STATUS_EXPLAIN_DIALOG_CHUNK, module => module.StatusExplainDialog)
const TerminalFocusMenuItems = lazyFrom(TERMINAL_FOCUS_MENU_ITEMS_CHUNK, module => module.TerminalFocusMenuItems)

interface PaneContainerProps {
  pane: WorkspacePane
  workspace: Workspace
  agentProfile: AgentProfile | null
  autoStart: boolean
  isMaximized: boolean
  isActive?: boolean
  onToggleMaximize: (paneId: string) => void
  onClose?: (paneId: string) => void
  onSplitVertical?: (paneId: string) => void
  onSplitHorizontal?: (paneId: string) => void
  onActivate?: (paneId: string) => void
  onArrange?: (position: 'right' | 'bottom' | 'balance') => void
  /** False on the first pane: the two "previous pane" moves have nowhere to go, and say so. */
  hasPreviousPane?: boolean
}

const EMPTY_TERMINAL_STATE = {
  status: 'idle' as const,
  error: null,
  lastActivityAt: null,
  lastOutput: null,
  lastIntent: null,
  lastIntentAt: null,
  isWorking: false,
  hasUnread: false,
  shellCommand: null,
  detectedUrl: null
}

/** How long the agent has been in its state, short: 45s, 12m, 1h 05m. */
function elapsedLabel(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}

/** Compact distinguishable label (e.g. "T1", "T3") for ultra-narrow split headers where "Terminal N" would collapse to "Ter...". */
export function compactTerminalPaneTitle(title: string): string | null {
  const match = /^terminal\s+(\d+)$/i.exec(title.trim())
  return match ? `T${match[1]}` : null
}

/**
 * A named group of the ⋯ menu (BRD-16): its trigger is one item; the group opens under it as its own role=menu, so the
 * menu keeps at most 8 items of its own. Never a "More" bucket: each group is named for what it holds.
 */
function PaneSubmenu({ id, label, icon, open, onToggle, children }: { id: string; label: string; icon: ReactNode; open: boolean; onToggle: (id: string) => void; children: ReactNode }): ReactElement {
  const listId = useId()
  return <>
    <Button variant="ghost" role="menuitem" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? listId : undefined} className={paneMenu.item} data-testid={`pane-menu-group-${id}`}
      onClick={event => { event.stopPropagation(); onToggle(id) }}
      onKeyDown={event => { if ((event.key === 'ArrowRight' && !open) || (event.key === 'ArrowLeft' && open)) { event.preventDefault(); onToggle(id) } }}>
      {icon}<span className={paneMenu.label}>{label}</span>{open ? <ChevronDown size={14} className={paneMenu.chevron} aria-hidden="true" /> : <ChevronRight size={14} className={paneMenu.chevron} aria-hidden="true" />}
    </Button>
    {open ? <div id={listId} role="menu" aria-label={label} className={paneMenu.submenu}>{children}</div> : null}
  </>
}

export function PaneContainer({ agentProfile, autoStart, hasPreviousPane = true, isActive, isMaximized, onActivate, onArrange, onClose, onSplitHorizontal, onSplitVertical, onToggleMaximize, pane, workspace }: PaneContainerProps): ReactElement {
  const terminalState = useTerminalStore((s) => s.panes[pane.id] ?? EMPTY_TERMINAL_STATE)
  const shellProfiles = useWorkspaceStore((s) => s.shellProfiles)
  const shellProfileName = useMemo(() => {
    const id = pane.shellProfileId ?? workspace.defaultShellProfileId
    return shellProfiles.find((p) => p.id === id)?.name ?? null
  }, [pane.shellProfileId, shellProfiles, workspace.defaultShellProfileId])
  // Stable creation-order numbering so splitting a pane never silently renumbers existing Terminal N panes.
  const paneIndex = useMemo(() => {
    const gridPanes = workspace.panes
      .filter((p) => p.type === pane.type && p.rowIndex >= 0 && p.columnIndex >= 0)
      .map((p, idx) => ({ p, idx }))
      .sort((a, b) => {
        if (typeof a.p.createdAt === 'number' && typeof b.p.createdAt === 'number' && a.p.createdAt !== b.p.createdAt) {
          return a.p.createdAt - b.p.createdAt
        }
        return a.idx - b.idx
      })
    return Math.max(0, gridPanes.findIndex(({ p }) => p.id === pane.id))
  }, [pane.id, pane.type, workspace.panes])
  const display = derivePaneDisplayState({
    pane,
    workspace,
    terminal: terminalState,
    profile: agentProfile,
    paneIndex,
    shellProfileName
  })
  const updatePaneName = useWorkspaceStore((s) => s.updatePaneName)
  const isTerminalPane = pane.type === 'terminal'
  // F32: what main did with this pane's earlier Claude/Codex session when the app reopened (B17).
  const identity = resolvePaneIdentity({ pane, profile: agentProfile, shellProfileName })
  const identityKey = identity.key
  const resumeAgent = identityKey === 'claude' || identityKey === 'codex' ? identityKey : null
  // OXE-565 · Notices name the pane as the sidebar does: the agent, then the pane's own title when it says more.
  const resumeName = display.title === identity.label ? display.title : `${identity.label} · ${display.title}`
  const resume = usePaneResume(pane.id, resumeName, isTerminalPane && terminalState.status === 'running', resumeAgent, terminalState.agentState)
  const terminalCanMutate = terminalState.status === 'running'
  // BRD-14: the focused pane's header is the primitive's `focused`; the grid says which, else the terminal store.
  const storeActive = useTerminalStore((s) => s.activePaneId === pane.id)
  const focused = isActive ?? storeActive
  // Start and cwd changes are tracked by main. Refresh a previously mounted
  // pane on focus so polling terminal health can stay side-effect free.
  const wasFocused = useRef(focused)
  useEffect(() => {
    const gainedFocus = focused && !wasFocused.current
    wasFocused.current = focused
    if (isTerminalPane && gainedFocus) void window.oxe?.terminal?.branch?.(pane.id).catch(() => undefined)
  }, [focused, isTerminalPane, pane.id])
  // OXE-272: plain shell panes track command duration & exit outcome via OSC 633/133; agent panes omit header elapsed timers (OXE-428).
  const hasAgent = Boolean(pane.agentProfileId || agentProfile)
  const setShellCommand = useTerminalStore((s) => s.setShellCommand)
  useEffect(() => {
    if (!isTerminalPane || hasAgent) return
    let live = true
    if (terminalState.status === 'running' && window.oxe?.terminal?.status) {
      void Promise.resolve(window.oxe.terminal.status(pane.id)).then(status => {
        if (live && status?.command) setShellCommand(pane.id, status.command)
      }).catch(() => undefined)
    }
    const off = window.oxe?.terminal?.onActivity?.(pane.id, event => {
      if (live && event.command) setShellCommand(pane.id, event.command)
    })
    return () => { live = false; off?.() }
  }, [hasAgent, isTerminalPane, pane.id, setShellCommand, terminalState.status])
  const shellCommand = !hasAgent ? (terminalState.shellCommand ?? null) : null
  const shellCommandRunning = Boolean(shellCommand?.running)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!shellCommandRunning) return
    // The first tick right away, from a timer (OXE-310: no state set synchronously in the effect).
    const tick = (): void => setNow(Date.now())
    const first = setTimeout(tick, 0)
    const timer = setInterval(tick, 1_000)
    return () => { clearTimeout(first); clearInterval(timer) }
  }, [shellCommandRunning])
  const shellDuration = shellCommand
    ? elapsedLabel((shellCommand.running ? now : (shellCommand.finishedAt ?? shellCommand.startedAt)) - shellCommand.startedAt)
    : null
  const shellOutcome: 'running' | 'success' | 'failure' | 'finished' | null = !shellCommand
    ? null
    : shellCommand.running
      ? 'running'
      : shellCommand.exitCode === 0
        ? 'success'
        : typeof shellCommand.exitCode === 'number'
          ? 'failure'
          : 'finished'
  const shellLabel = !shellOutcome || !shellDuration
    ? ''
    : shellOutcome === 'running'
      ? tc('pane.commandRunning', { duration: shellDuration })
      : shellOutcome === 'success'
        ? tc('pane.commandSucceeded', { duration: shellDuration })
        : shellOutcome === 'failure'
          ? tc('pane.commandFailed', { code: shellCommand!.exitCode, duration: shellDuration })
          : tc('pane.commandFinished', { duration: shellDuration })
  const headerMeta = shellCommand && shellOutcome && shellDuration
    ? (
      <span
        className="pane-command-meta"
        data-ui="pane-running-time"
        data-testid="pane-command-status"
        data-state={shellOutcome}
        data-exit-code={typeof shellCommand.exitCode === 'number' ? String(shellCommand.exitCode) : undefined}
        title={shellLabel}
        aria-label={shellLabel}
      >
        {shellOutcome === 'success' ? <Check size={12} aria-hidden="true" /> : shellOutcome === 'failure' ? <X size={12} aria-hidden="true" /> : null}
        {shellDuration}
      </span>
    )
    : null
  const terminalCanRestart = terminalState.status !== 'starting'


  // Inline rename state for the pane's title. The sidebar no longer exposes
  // per-pane rows, so renaming lives in the header where the user already
  // looks for the pane's identity. Double-click or click the pencil to edit.
  const [renaming, setRenaming] = useState(false)
  const [draftName, setDraftName] = useState('')
  const renameInputRef = useRef<HTMLInputElement | null>(null)
  const titleButtonRef = useRef<HTMLButtonElement | null>(null)
  const commitGuardRef = useRef(false)

  // Overflow menu (⋯) holds secondary actions so the header stays compact:
  // only Search + Expand stay visible; clear/session/split/close live here.
  const [menuOpen, setMenuOpen] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [explainOpen, setExplainOpen] = useState(false)
  const [copiedSessionId, setCopiedSessionId] = useState<string | null>(null)
  const copyResetRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const needsDecision = display.statusTone === 'needs-decision'
  // OXE-128 CA-5: the header wears the attention ring while the pane waits, until the first key pressed in the pane;
  // leaving the state and entering it again starts a new wait, with the ring back.
  const [ringDismissed, setRingDismissed] = useState(false)
  const [ringWasWaiting, setRingWasWaiting] = useState(needsDecision)
  if (ringWasWaiting !== needsDecision) {
    setRingWasWaiting(needsDecision)
    if (!needsDecision) setRingDismissed(false)
  }
  const showAttentionRing = needsDecision && !ringDismissed
  // The status in words, with where it comes from (UX-07): the dot's tooltip and the header's screen-reader text.
  const statusText = display.originLabel ? `${display.statusLabel} · ${display.originLabel}` : display.statusLabel
  const [sessionDetails, setSessionDetails] = useState<TerminalStatusResult | null>(null)
  const [readError, setReadError] = useState('')
  // Each opening of the details (and a terminal that changed state while open) reads again from nothing: reset while
  // rendering (OXE-310), not in the effect that reads.
  const detailsKey = detailsOpen ? `${pane.id} ${terminalState.status}` : null
  const [shownDetailsKey, setShownDetailsKey] = useState(detailsKey)
  if (shownDetailsKey !== detailsKey) {
    setShownDetailsKey(detailsKey)
    if (detailsKey !== null) { setSessionDetails(null); setReadError('') }
    setCopiedSessionId(null)
  }
  const sessionDetailsError = detailsOpen && !window.oxe?.terminal?.status ? tc('paneMenu.detailsUnavailable') : readError
  const isAiAgentPane = Boolean(agentProfile || display.providerKey !== 'shell')
  const capturedAgentSession = sessionDetails?.agentSession && sessionDetails.agentSession.source !== 'notFound' ? sessionDetails.agentSession : null
  const shouldRefreshSessionId = detailsOpen && terminalState.status === 'running' && isAiAgentPane && !capturedAgentSession && !sessionDetailsError
  useEffect(() => {
    if (!detailsOpen || !window.oxe?.terminal?.status) return
    let active = true
    void window.oxe.terminal.status(pane.id).then(value => { if (active) setSessionDetails(value) }).catch(() => { if (active) setReadError(tc('paneMenu.detailsFailed')) })
    return () => { active = false }
  }, [detailsOpen, pane.id, terminalState.status])
  useEffect(() => {
    if (!shouldRefreshSessionId || !window.oxe?.terminal?.status) return
    let active = true
    const timer = setInterval(() => {
      void window.oxe.terminal.status(pane.id).then(value => { if (active) setSessionDetails(value) }).catch(() => undefined)
    }, 2500)
    return () => { active = false; clearInterval(timer) }
  }, [pane.id, shouldRefreshSessionId])
  useEffect(() => () => { if (copyResetRef.current) clearTimeout(copyResetRef.current) }, [])
  async function copyProviderSessionId(sessionId: string): Promise<void> {
    const ok = await copyText(sessionId, tc('paneMenu.providerSessionId'), tc('paneMenu.sessionIdCopiedToast'))
    if (!ok) return
    setCopiedSessionId(sessionId)
    if (copyResetRef.current) clearTimeout(copyResetRef.current)
    copyResetRef.current = setTimeout(() => setCopiedSessionId(null), 1800)
  }
  // Fixed placement so the menu is not clipped by the pane it belongs to, and kept above the status bar.
  const [menuPlacement, setMenuPlacement] = useState<PaneMenuPlacement>({ top: 0, right: 0, maxHeight: 440 })
  const menuRef = useRef<HTMLDivElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const menuButtonRef = useRef<HTMLButtonElement | null>(null)
  const menuAnchorRef = useRef<{ kind: 'button' } | { kind: 'pointer'; x: number; y: number }>({ kind: 'button' })

  // CODE-8: a right click (or Shift+F10, the context-menu key) on the header opens the ⋯ actions at the pointer.
  // The rename field keeps its own menu (cut, copy, paste).
  function openMenuFromContext(event: React.MouseEvent<HTMLElement>): void {
    const target = event.target as HTMLElement | null
    if (target?.closest('input, textarea, [contenteditable="true"]')) return
    event.preventDefault()
    event.stopPropagation()
    const viewport = { width: window.innerWidth, height: window.innerHeight }
    const fromKeyboard = event.clientX === 0 && event.clientY === 0
    const button = menuButtonRef.current
    if (fromKeyboard && button) {
      menuAnchorRef.current = { kind: 'button' }
      setMenuPlacement(paneMenuPlacement(button.getBoundingClientRect(), viewport, statusBarFloor()))
    } else {
      menuAnchorRef.current = { kind: 'pointer', x: event.clientX, y: event.clientY }
      setMenuPlacement(paneMenuAtPointer({ x: event.clientX, y: event.clientY }, viewport, statusBarFloor()))
    }
    setMenuOpen(true)
  }

  useEffect(() => {
    if (renaming) {
      setTimeout(() => {
        renameInputRef.current?.focus()
        renameInputRef.current?.select()
      }, 0)
    }
  }, [renaming])

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false)
      }
    }
    const popover = popoverRef.current
    const itemsIn = (menu: HTMLElement) => [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled):not([aria-disabled="true"])')]
      .filter(item => item.closest('[role="menu"]') === menu)
    if (popover) itemsIn(popover)[0]?.focus()
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
      const target = event.target instanceof HTMLElement ? event.target : null
      const menu = target?.closest<HTMLElement>('[role="menu"]')
      if (menu && popover?.contains(menu)) {
        if (menu !== popover && (event.key === 'ArrowLeft' || event.key === 'Escape')) {
          event.preventDefault()
          setSubmenu(null)
          if (menu.previousElementSibling instanceof HTMLElement) menu.previousElementSibling.focus()
          return
        }
        if (['Home', 'End', 'ArrowDown', 'ArrowUp'].includes(event.key)) {
          const items = itemsIn(menu)
          if (!items.length) return
          event.preventDefault()
          const next = items.findIndex(item => item === target) + (event.key === 'ArrowDown' ? 1 : -1)
          const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (next + items.length) % items.length
          items[index].focus()
          return
        }
        if (event.key === 'Tab') {
          setMenuOpen(false)
          menuButtonRef.current?.focus()
          return
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setMenuOpen(false)
        menuButtonRef.current?.focus()
      }
    }
    // Capture phase so we close even if a pane stops propagation on bubble.
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  function startRename(event?: React.MouseEvent): void {
    if (event) {
      event.stopPropagation()
      event.preventDefault()
    }
    // Pre-fill with the current custom name (if any), not the dynamic
    // title — the user wants to set/replace their own label, not edit the
    // last terminal output preview.
    setDraftName(pane.displayName ?? '')
    commitGuardRef.current = false
    setRenaming(true)
  }

  async function commitRename(): Promise<void> {
    if (commitGuardRef.current) return
    commitGuardRef.current = true
    setRenaming(false)
    const next = draftName.trim()
    // Empty input clears the custom name → display falls back to dynamic
    // intent/output/agent fallback chain in `derivePaneDisplayState`.
    try {
      await updatePaneName(pane.id, next || null)
    } catch (err) {
      console.warn('[pane] rename failed', err)
    }
  }

  function cancelRename(): void {
    commitGuardRef.current = true
    setRenaming(false)
    setDraftName('')
  }

  function renameFromKey(event: React.KeyboardEvent): void {
    if ((event.key !== 'Enter' && event.key !== 'F2') || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    // Stopped here: on the title F2 renames, elsewhere it is the split-layout shortcut.
    event.preventDefault()
    event.stopPropagation()
    if (showAttentionRing) setRingDismissed(true)
    startRename()
  }

  // The field unmounts when a key closes it; focus goes back to the title instead of the page.
  function focusTitle(): void {
    setTimeout(() => titleButtonRef.current?.focus(), 0)
  }

  function runMenuAction(action: () => void): void {
    setMenuOpen(false)
    action()
  }

  // BRD-16: one named group open at a time; the menu opens with all of them closed.
  const [submenu, setSubmenu] = useState<string | null>(null)
  // A closed menu forgets its open group, adjusted while rendering (OXE-310).
  if (!menuOpen && submenu !== null) setSubmenu(null)
  const toggleSubmenu = (id: string): void => setSubmenu(current => current === id ? null : id)
  useEffect(() => {
    if (submenu) popoverRef.current?.querySelector<HTMLElement>(':scope [role="menu"] [role^="menuitem"]:not(:disabled):not([aria-disabled="true"])')?.focus()
  }, [submenu])
  // OXE-427: recompute placement when a submenu expands/collapses or lazy items load so "Close pane" is never clipped.
  useEffect(() => {
    if (!menuOpen) return
    const adjust = (): void => {
      const popover = popoverRef.current
      if (!popover) return
      const viewport = { width: window.innerWidth, height: window.innerHeight }
      const floor = statusBarFloor()
      const anchor = menuAnchorRef.current
      const base = anchor.kind === 'pointer'
        ? paneMenuAtPointer(anchor, viewport, floor)
        : menuButtonRef.current
          ? paneMenuPlacement(menuButtonRef.current.getBoundingClientRect(), viewport, floor)
          : null
      if (!base) return
      const next = fitPaneMenuPlacement(base, popover.scrollHeight, viewport.height, floor)
      setMenuPlacement(current =>
        current.top === next.top &&
        current.bottom === next.bottom &&
        current.right === next.right &&
        current.left === next.left &&
        current.maxHeight === next.maxHeight
          ? current
          : next
      )
    }
    const frame = requestAnimationFrame(adjust)
    const observer = typeof ResizeObserver === 'function' && popoverRef.current ? new ResizeObserver(adjust) : null
    if (observer && popoverRef.current) observer.observe(popoverRef.current)
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
    }
  }, [menuOpen, submenu])
  // At most 8 top-level items (BRD-16): Rename always stays top-level; secondary terminal controls fold cleanly into a submenu when Arrange is shown.
  const renameItem = <Button variant="ghost" role="menuitem" className={paneMenu.item} onClick={event => { event.stopPropagation(); runMenuAction(() => startRename()) }}><Pencil size={14} aria-hidden="true" />{tc('paneMenu.rename')}</Button>
  const canOpenInChat = Boolean(capturedAgentSession || resumeAgent || identityKey === 'antigravity' ||
    ['claude', 'codex', 'antigravity'].includes(display.providerKey))
  const openChatItem = canOpenInChat && <Button variant="ghost" role="menuitem" className={paneMenu.item} onClick={event => {
    event.stopPropagation()
    runMenuAction(() => { void import('../../app/openPaneInChat').then(({ openPaneInChat }) =>
      openPaneInChat(pane.id, pane.rootPath ?? workspace.rootPath, terminalState.agentState === 'working')) })
  }}><MessageSquare size={14} aria-hidden="true" />{tc('paneMenu.openSessionChat')}</Button>
  const newSessionItem = <Button variant="ghost" role="menuitem" className={paneMenu.item} onClick={event => { event.stopPropagation(); runMenuAction(() => { window.dispatchEvent(new CustomEvent('oxe:terminal-new-session', { detail: { paneId: pane.id } })) }) }}><RotateCcw size={14} aria-hidden="true" />{tc('paneMenu.newSession')}</Button>

  const providerIconKey: AgentProvider | null =
    display.providerKey !== 'shell' && display.providerKey !== 'local'
      ? (display.providerKey as AgentProvider)
      : null
  const shortTitle = isTerminalPane
    ? compactTerminalPaneTitle(display.title) ?? (/^(?:PS>|PS|PowerShell|pwsh|bash|zsh|cmd)$/i.test(display.title.trim()) ? 'T' + (paneIndex + 1) : null)
    : null

  return (
    <section className={`pane-container${isActive ? ' active' : ''}`} data-testid="pane-container" data-pane-id={pane.id} data-tone={display.statusTone} tabIndex={-1} onFocus={() => { if (!isAutoFocusingTerminal()) onActivate?.(pane.id) }} onPointerDown={() => onActivate?.(pane.id)} onKeyDown={() => { if (showAttentionRing) setRingDismissed(true) }}>
      <PaneHeader
        className="pane-header"
        focused={focused}
        {...workspaceColorAttrs(workspace)}
        data-attention={showAttentionRing ? 'true' : undefined}
        onContextMenu={openMenuFromContext}
        status={<>
          <span
            className={`pane-provider-mark provider-${display.providerKey}`}
            title={display.subtitle || display.providerLabel}
            data-testid="pane-provider-chip"
            data-provider={display.providerKey}
          >
            {providerIconKey ? (
              <AgentProviderIcon provider={providerIconKey} size={14} />
            ) : <SquareTerminal size={14} aria-hidden="true" />}
          </span>
          <span className="sr-only" data-testid="pane-status-text">{statusText}</span>
          {/* Polite and once: the text appears when the pane enters the state and stays while it holds. */}
          <span className="sr-only" role="status" data-testid="pane-decision-live">{needsDecision ? tc('pane.decisionAnnounce', { agent: display.providerLabel, reason: display.attentionReason ?? display.statusLabel }) : ''}</span>
        </>}
        provider={<>
          {needsDecision && (
            <span className="pane-decision-chip" title={display.attentionReason ? `${display.attentionReason} · ${statusText}` : statusText} data-testid="pane-decision-chip" aria-hidden="true">
              <StatusSignal state="needs-you" label="" size={12} />
              {display.statusLabel}
            </span>
          )}
          {isTerminalPane && <PanePhoneHeaderMark paneId={pane.id} />}
          {isTerminalPane && terminalState.status === 'running' && resume && <PaneResumeMarker paneId={pane.id} outcome={resume} />}
        </>}
        branch={isTerminalPane ? <PaneBranchBadge paneId={pane.id} workspace={workspace} pane={pane} /> : null}
        meta={headerMeta}
        title={renaming ? (
            <input
              ref={renameInputRef}
              type="text"
              autoFocus
              className="pane-intent pane-intent-input"
              value={draftName}
              placeholder={display.title}
              onChange={(e) => setDraftName(e.currentTarget.value)}
              onClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.key === 'Enter') { e.preventDefault(); void commitRename(); focusTitle() }
                if (e.key === 'Escape') { e.preventDefault(); cancelRename(); focusTitle() }
              }}
              onBlur={() => void commitRename()}
              aria-label={tc('paneMenu.rename')}
            />
          ) : (
            <Button
              variant="ghost"
              size="sm"
              ref={titleButtonRef}
              className="pane-intent pane-intent-button"
              data-short-title={shortTitle ?? undefined}
              aria-label={display.title}
              onKeyDown={renameFromKey}
              title={tc('paneMenu.titleHint', { title: display.lastCommand ? `${display.title} · ${display.lastCommand}` : display.title })}
              onDoubleClick={(e) => startRename(e)}
              onClick={(e) => e.stopPropagation()}
            >
              <span className="pane-intent-text">{display.title}</span>
              <Pencil size={12} className="pane-intent-edit-hint" aria-hidden="true" />
            </Button>
          )}
      >
        <div className="pane-actions">
          {isTerminalPane && terminalCanMutate && terminalState.detectedUrl ? (
            <Button
              size="sm"
              variant="ghost"
              data-ui="pane-detected-port"
              aria-label={tc('pane.openDetectedUrl', { url: terminalState.detectedUrl })}
              title={tc('pane.openDetectedUrl', { url: terminalState.detectedUrl })}
              onClick={(e) => {
                e.stopPropagation()
                const url = terminalState.detectedUrl
                if (!url) return
                const ui = useUIStore.getState()
                ui.setPendingWebPreview(workspace.id, url)
                ui.openWebPreview(workspace.id)
                window.dispatchEvent(new CustomEvent('oxe:open-web-preview', { detail: { workspaceId: workspace.id, url } }))
              }}
            >
              <Globe size={11} aria-hidden="true" />
              <span>{formatPortChip(terminalState.detectedUrl)}</span>
            </Button>
          ) : null}
          {isTerminalPane ? (
            <IconButton
              size="sm"
              className="tile-btn pane-search-btn"
              label={tc('paneMenu.search')}
              icon={<Search size={14} aria-hidden="true" />}
              title={tc('paneMenu.searchTitle')}
              disabled={!terminalCanMutate}
              onClick={(e) => {
                e.stopPropagation()
                window.dispatchEvent(new CustomEvent('oxe:terminal-open-search', { detail: { paneId: pane.id } }))
              }}
            />
          ) : null}
          <IconButton
            size="sm"
            className="tile-btn"
            label={isMaximized ? tc('paneMenu.restore') : tc('paneMenu.maximize')}
            icon={isMaximized ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
            title={isMaximized ? tc('paneMenu.restore') : tc('paneMenu.maximize')}
            onClick={(e) => {
              e.stopPropagation()
              onToggleMaximize(pane.id)
            }}
          />
          <div className="pane-actions-menu" ref={menuRef}>
            <IconButton
              size="sm"
              ref={menuButtonRef}
              className={`tile-btn${menuOpen ? ' active' : ''}`}
              label={tc('paneMenu.more')}
              icon={<MoreHorizontal size={14} aria-hidden="true" />}
              onKeyDown={event => {
                if (event.key !== 'ArrowDown' || menuOpen) return
                event.preventDefault()
                event.currentTarget.click()
              }}
              title={tc('paneMenu.more')}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={(e) => {
                e.stopPropagation()
                const trigger = e.currentTarget.getBoundingClientRect()
                menuAnchorRef.current = { kind: 'button' }
                setMenuPlacement(paneMenuPlacement(trigger, { width: window.innerWidth, height: window.innerHeight }, statusBarFloor()))
                setMenuOpen((open) => !open)
              }}
            />
            {menuOpen ? (
              <div ref={popoverRef} className="pane-actions-popover" role="menu" aria-label={tc('paneMenu.more')} data-testid="pane-actions-menu" data-placement={menuPlacement.bottom === undefined ? 'below' : 'above'} style={{ position: 'fixed', top: menuPlacement.top ?? 'auto', bottom: menuPlacement.bottom ?? 'auto', right: menuPlacement.right ?? 'auto', left: menuPlacement.left ?? 'auto', maxHeight: menuPlacement.maxHeight, overflowY: 'auto', width: 'min(292px, 80vw)', maxWidth: 'calc(100vw - 32px)' }}>
                {isTerminalPane ? <>
                  <Button variant="ghost" role="menuitem" className={paneMenu.item} onClick={event => { event.stopPropagation(); runMenuAction(() => setDetailsOpen(true)) }}><Info size={14} aria-hidden="true" />{tc('paneMenu.details')}</Button>
                  <Button variant="ghost" role="menuitem" className={paneMenu.item} data-testid="pane-why-status" onClick={event => { event.stopPropagation(); runMenuAction(() => setExplainOpen(true)) }}><CircleHelp size={14} aria-hidden="true" />{tc('paneMenu.whyStatus')}</Button>
                  <div role="separator" className="pane-actions-popover-sep" />
                  {/* BRD-16: what is unavailable is hidden, never shown disabled. Clear terminal is in the terminal's own right-click menu. */}
                  {(resume?.outcome === 'resumed' || (!onArrange && canOpenInChat)) ? <PaneSubmenu id="session" label={tc('paneMenu.sessionGroup')} icon={<History size={14} aria-hidden="true" />} open={submenu === 'session'} onToggle={toggleSubmenu}>
                    {openChatItem}
                    {terminalCanRestart ? newSessionItem : null}
                    {resumeAgent && <EnableResumeMenuItem agent={resumeAgent} onDone={runMenuAction} />}
                    {resume?.outcome === 'resumed' && <StartFreshMenuItem paneId={pane.id} agent={resume.agent} onDone={runMenuAction} />}
                    {onArrange ? <>
                      <Suspense fallback={null}><TerminalFocusMenuItems paneId={pane.id} onDone={() => setMenuOpen(false)} /></Suspense>
                      <PanePhoneMenuItems paneId={pane.id} onDone={runMenuAction} />
                    </> : null}
                  </PaneSubmenu> : onArrange ? <PaneSubmenu id="keys" label={tc('paneMenu.keysGroup')} icon={<Keyboard size={14} aria-hidden="true" />} open={submenu === 'keys'} onToggle={toggleSubmenu}>
                    {openChatItem}
                    {terminalCanRestart ? newSessionItem : null}
                    {resumeAgent && <EnableResumeMenuItem agent={resumeAgent} onDone={runMenuAction} />}
                    <Suspense fallback={null}><TerminalFocusMenuItems paneId={pane.id} onDone={() => setMenuOpen(false)} /></Suspense>
                    <PanePhoneMenuItems paneId={pane.id} onDone={runMenuAction} />
                  </PaneSubmenu> : terminalCanRestart ? newSessionItem : null}
                  {!onArrange ? <PaneSubmenu id="keys" label={tc('paneMenu.keysGroup')} icon={<Keyboard size={14} aria-hidden="true" />} open={submenu === 'keys'} onToggle={toggleSubmenu}>
                    <Suspense fallback={null}><TerminalFocusMenuItems paneId={pane.id} onDone={() => setMenuOpen(false)} /></Suspense>
                    <PanePhoneMenuItems paneId={pane.id} onDone={runMenuAction} />
                  </PaneSubmenu> : null}
                  <div role="separator" className="pane-actions-popover-sep" />
                </> : null}
                {renameItem}
                <Button variant="ghost" role="menuitem" className={paneMenu.item} onClick={event => { event.stopPropagation(); runMenuAction(() => onSplitVertical?.(pane.id)) }}><PanelRight size={14} aria-hidden="true" />{tc('paneMenu.splitRight')}</Button>
                <Button variant="ghost" role="menuitem" className={paneMenu.item} onClick={event => { event.stopPropagation(); runMenuAction(() => onSplitHorizontal?.(pane.id)) }}><PanelBottom size={14} aria-hidden="true" />{tc('paneMenu.splitDown')}</Button>
                {onArrange ? <PaneSubmenu id="arrange" label={tc('paneMenu.arrange')} icon={<LayoutGrid size={14} aria-hidden="true" />} open={submenu === 'arrange'} onToggle={toggleSubmenu}>
                  {hasPreviousPane ? <Button variant="ghost" role="menuitem" className={paneMenu.item} onClick={event => { event.stopPropagation(); runMenuAction(() => onArrange('bottom')) }}><PanelBottom size={14} aria-hidden="true" />{tc('paneMenu.moveBelow')}</Button> : null}
                  {hasPreviousPane ? <Button variant="ghost" role="menuitem" className={paneMenu.item} onClick={event => { event.stopPropagation(); runMenuAction(() => onArrange('right')) }}><PanelRight size={14} aria-hidden="true" />{tc('paneMenu.moveRight')}</Button> : null}
                  <Button variant="ghost" role="menuitem" className={paneMenu.item} onClick={event => { event.stopPropagation(); runMenuAction(() => onArrange('balance')) }}><RotateCcw size={14} aria-hidden="true" />{tc('paneMenu.balance')}</Button>
                </PaneSubmenu> : null}
                {onClose ? <>
                  <div role="separator" className="pane-actions-popover-sep" />
                  <Button variant="ghost" role="menuitem" className={`${paneMenu.item} ${paneMenu.danger} pane-actions-popover-item danger`} onClick={event => { event.stopPropagation(); runMenuAction(() => onClose(pane.id)) }}><X size={14} aria-hidden="true" />{tc('paneMenu.close')}</Button>
                </> : null}
              </div>
            ) : null}
          </div>
        </div>
      </PaneHeader>
      {/* F32: the status-hooks question for this pane's agent, without taking the terminal's focus. */}
      {isTerminalPane && <PaneHooksNotice paneId={pane.id} />}
      <div style={{ display: 'contents' }}>
        <PaneContent pane={pane} workspaceId={workspace.id} workspaceRootPath={workspace.rootPath} autoStart={autoStart} />
      </div>
      {detailsOpen && <Dialog size="md" title={tc('paneMenu.detailsTitle')} description={tc('paneMenu.detailsDescription')} returnFocusTo={() => menuButtonRef.current} onClose={() => setDetailsOpen(false)}>
        <div className="terminal-details-shell">
          <section className="terminal-session-hero" data-testid="pane-agent-session">
            <header className="terminal-session-hero-head">
              <div className="terminal-session-hero-identity">
                {(capturedAgentSession?.agent ?? (display.providerKey !== 'shell' ? display.providerKey : null))
                  ? <AgentProviderIcon provider={(capturedAgentSession?.agent ?? display.providerKey) as AgentProvider} size={18} />
                  : <SquareTerminal size={18} aria-hidden="true" />}
                <div className="terminal-session-hero-titles">
                  <strong>{agentProfile?.name ?? (capturedAgentSession?.agent === 'antigravity' ? 'Antigravity' : capturedAgentSession?.agent === 'codex' ? 'Codex' : capturedAgentSession?.agent === 'claude' ? 'Claude' : display.providerKey !== 'shell' ? display.providerLabel : display.title)}</strong>
                  <span>{shellProfileName ?? tc('paneMenu.workspaceDefault')}</span>
                </div>
              </div>
              <Badge intent={terminalState.status === 'running' ? 'success' : terminalState.status === 'error' ? 'danger' : 'neutral'}>
                {tc(`paneMenu.state.${terminalState.status}`)}
              </Badge>
            </header>

            {capturedAgentSession ? (
              <>
                <span className="terminal-session-id-label">{tc('agentResume.details.label')}</span>
                <div className="terminal-resume-command-row">
                  <code className="terminal-resume-command" title={capturedAgentSession.resumeCommand}>{capturedAgentSession.resumeCommand}</code>
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<Copy size={13} aria-hidden="true" />}
                    onClick={() => void copyText(capturedAgentSession.resumeCommand, tc('agentResume.details.command'), tc('agentResume.details.copied'))}
                  >
                    {tc('agentResume.details.copy')}
                  </Button>
                </div>
                <div className="terminal-session-id-strip" data-testid="terminal-provider-session">
                  <div className="terminal-provider-session-value">
                    <span className="terminal-session-id-label">{tc('paneMenu.providerSessionId')}</span>
                    <code className="terminal-provider-session-id" data-testid="terminal-provider-session-id" title={capturedAgentSession.sessionId}>
                      {capturedAgentSession.sessionId}
                    </code>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="terminal-provider-session-copy"
                      data-testid="terminal-provider-session-copy"
                      aria-label={tc('paneMenu.copySessionIdAria')}
                      onClick={() => void copyProviderSessionId(capturedAgentSession.sessionId)}
                    >
                      {copiedSessionId === capturedAgentSession.sessionId ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                      {copiedSessionId === capturedAgentSession.sessionId ? tc('paneMenu.copied') : tc('paneMenu.copy')}
                    </Button>
                  </div>
                  <span className="terminal-provider-session-meta" data-testid="terminal-provider-session-source">
                    {tc(`agentResume.details.sources.${capturedAgentSession.source}`)}
                  </span>
                </div>
              </>
            ) : (isAiAgentPane || Boolean(sessionDetails?.agentSession)) ? (
              <div className="terminal-session-pending-row">
                <span className="terminal-provider-session-status" data-testid="terminal-provider-session-status">
                  {sessionDetails === null && !sessionDetailsError ? tc('paneMenu.detectingSession') : tc('paneMenu.sessionNotReported')}
                </span>
              </div>
            ) : null}

            <PaneResumeOutcome resume={sessionDetails?.agentResume ?? resume} />

            <div className="terminal-context-strip">
              <span className="terminal-context-label">{tc('workspace.shell.directory')}</span>
              <code className="terminal-context-path" title={pane.rootPath ?? workspace.rootPath}>{pane.rootPath ?? workspace.rootPath}</code>
            </div>
          </section>

          {terminalState.error && <Notice intent="danger">{terminalState.error}</Notice>}

          <details className="terminal-technical-details">
            <summary>{tc('paneMenu.internal')}</summary>
            <DetailList rows={detailRows([
              [tc('panels.terminal'), display.title],
              [tc('paneMenu.activity'), terminalState.status === 'running' ? terminalState.isWorking ? tc('paneMenu.working') : tc('paneMenu.noActivity') : '—'],
              [tc('paneMenu.ptyId'), sessionDetails?.sessionId ?? (sessionDetailsError || (sessionDetails ? tc('paneMenu.noSession') : tc('paneMenu.reading')))],
              [tc('paneMenu.paneId'), pane.id],
              [tc('paneMenu.workspaceId'), workspace.id],
              ...(sessionDetails?.launchDirectory ? [[tc('paneMenu.startDirectory'), sessionDetails.launchDirectory] as [string, ReactNode]] : []),
              ...(pane.rootPath && pane.rootPath !== workspace.rootPath ? [[tc('paneMenu.workspacePath'), workspace.rootPath] as [string, ReactNode]] : []),
              ...(sessionDetails?.executable ? [[tc('workspace.shell.executable'), sessionDetails.executable] as [string, ReactNode]] : []),
              ...(sessionDetails?.pid ? [[tc('paneMenu.pid'), String(sessionDetails.pid)] as [string, ReactNode]] : []),
              ...(sessionDetails?.startedAt ? [[tc('paneMenu.startedAt'), formatDateTime(sessionDetails.startedAt)] as [string, ReactNode]] : [])
            ])} />
          </details>
        </div>
      </Dialog>}
      {explainOpen && <Suspense fallback={null}><StatusExplainDialog paneId={pane.id} display={display} onClose={() => setExplainOpen(false)} /></Suspense>}
    </section>
  )
}
