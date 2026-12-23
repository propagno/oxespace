import { Bone, Check, History, MoreHorizontal, Play } from 'lucide-react'
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { AgentProfile } from '../../../shared/types/agent'
import type { SessionSummary } from '../../../shared/types/session'
import type { WorkspacePane } from '../../../shared/types/workspace'
import { useAgentStore } from '../../store/agent.store'
import { findMemberForPane, useIntegrationStore } from '../../store/integration.store'

import { useTerminalStore } from '../../store/terminal.store'
import { useWorkspaceStore } from '../../store/workspace.store'
import { useResolvedTerminalPrefs, useTerminalPrefsStore } from '../../store/terminal-prefs.store'
import { TerminalView } from '../Terminal/TerminalView'
import { queueViewMount } from '../Terminal/viewMountQueue'
import { sharedWarmWebglPool } from '../Terminal/webglPool'
import { estimateTerminalGrid } from '../Terminal/terminalViewHelpers'
import { coldSpawnRank, sharedColdSpawnScheduler } from './coldSpawnScheduler'
// The pane's usage chips read quotas and context after the terminal is up; they load on their own.
// OXE-308: lazyFrom, so a chip whose chunk has arrived renders at once instead of holding the fallback.
const CopilotCreditsStatus = lazyFrom(chunk(() => import('../Terminal/CopilotCreditsStatus')), module => module.CopilotCreditsStatus)
const ContextUsageStatus = lazyFrom(chunk(() => import('../Terminal/ContextUsageStatus')), module => module.ContextUsageStatus)
import { ErrorBoundary } from '../common/ErrorBoundary'

import { Button, Dialog, EmptyState, ErrorState, LoadingState, TextField } from '../../ui'
import { humanizeError } from '../../utils/humanizeError'
import { chunk, lazyFrom } from '../../lib/chunk'
import { formatDateTime } from '../../utils/formatTime'
import { resolvePaneIdentity } from '../../utils/paneDisplay'
import { i18n } from '../../i18n'

const tc = i18n.getFixedT(null, 'code')
interface TerminalPaneProps {
  pane: WorkspacePane
  workspaceId: string
  workspaceRootPath: string
  autoStart: boolean
}

export function TerminalPane({ autoStart, pane, workspaceId, workspaceRootPath }: TerminalPaneProps): ReactElement {
  // Subscribe only to this pane. Calling useTerminalStore() without a selector
  // made every TerminalPane rerender whenever any other terminal produced
  // output (up to 10 updates/s per pane).
  const state = useTerminalStore((s) => s.getStatus(pane.id))
  const hasPendingCommand = useTerminalStore((s) => Boolean(s.pendingCommands[pane.id]))
  const getStatus = useTerminalStore((s) => s.getStatus)
  const setStatus = useTerminalStore((s) => s.setStatus)
  const consumePendingCommand = useTerminalStore((s) => s.consumePendingCommand)
  const setLastIntent = useTerminalStore((s) => s.setLastIntent)
  const setPaneAgent = useWorkspaceStore((s) => s.setPaneAgent)
  const allProfiles = useAgentStore((s) => s.allProfiles)
  const workspaceThemeId = useWorkspaceStore((s) => s.workspaces.find((w) => w.id === workspaceId)?.themeId ?? 'midnight')
  const setTerminalOverride = useTerminalPrefsStore((s) => s.setOverride)
  const terminalPrefs = useResolvedTerminalPrefs(workspaceId)
  const isRunning = state.status === 'running' || state.status === 'starting'
  // OXE-355 · A failed process leaves its output on screen, read only. Only a non-zero exit records an error.
  const exitedWithFailure = state.status === 'exited' && Boolean(state.error)
  // OXE-503 · Back from the visited workspaces' eviction with its shell running: the view mounts after the switch paints, one per task.
  const [mountDeferred, setMountDeferred] = useState(() => state.detached && isRunning)
  useEffect(() => (mountDeferred ? queueViewMount(() => setMountDeferred(false)) : undefined), [mountDeferred])
  // Starting again mounts a new view and runs its attach handshake, as starting from the idle screen does.
  const [viewRun, setViewRun] = useState({ id: 0, failed: exitedWithFailure })
  if (viewRun.failed !== exitedWithFailure) {
    setViewRun({ id: exitedWithFailure ? viewRun.id : viewRun.id + 1, failed: exitedWithFailure })
  }
  // Copilot panes get the account-wide AI-Credits indicator in their status bar.
  const isCopilotPane = useMemo(() => {
    const profile = allProfiles.find((p) => p.agentProfileId === pane.agentProfileId)
    const providers = [profile?.provider, profile?.parentProvider]
    return providers.includes('copilot') || providers.includes('gh-copilot')
  }, [allProfiles, pane.agentProfileId])
  // Claude/Codex panes get the equivalent per-provider quota chip (weekly usage).
  const agentCreditsProvider = useMemo(() => {
    const profile = allProfiles.find((p) => p.agentProfileId === pane.agentProfileId)
    const providers = [profile?.provider, profile?.parentProvider]
    if (providers.includes('claude')) return 'claude' as const
    if (providers.includes('codex')) return 'codex' as const
    return null
  }, [allProfiles, pane.agentProfileId])
  // Live context-window % (/context meter) — providers that expose token data.
  const contextProvider = useMemo(() => {
    const profile = allProfiles.find((p) => p.agentProfileId === pane.agentProfileId)
    const providers = [profile?.provider, profile?.parentProvider]
    if (providers.includes('claude')) return 'claude' as const
    if (providers.includes('codex')) return 'codex' as const
    if (providers.includes('copilot') || providers.includes('gh-copilot')) return 'copilot' as const
    return null
  }, [allProfiles, pane.agentProfileId])
  const typedCommandRef = useRef('')
  const paneRef = useRef<HTMLDivElement | null>(null)
  // OXE-513 · Leaves the cold-spawn queue (or frees its slot) when the pane goes away before its shell settles.
  const coldSpawnCancelRef = useRef<(() => void) | null>(null)
  useEffect(() => () => { coldSpawnCancelRef.current?.() }, [])
  const measuredSizeRef = useRef<{ cols: number; rows: number } | null>(null)
  const resolveStartGeometry = useCallback((): { cols: number; rows: number } | undefined => {
    const measured = measuredSizeRef.current
    if (measured && measured.cols >= 2 && measured.rows >= 1) return measured
    const body = paneRef.current?.querySelector<HTMLElement>('.terminal-content, .terminal-idle') ?? null
    const prefsState = useTerminalPrefsStore.getState()
    const resolvedPrefs = { ...prefsState.global, ...(prefsState.overrides[workspaceId] ?? {}) }
    return estimateTerminalGrid(body, resolvedPrefs) ?? undefined
  }, [workspaceId])
  const effectiveRootPath = pane.rootPath ?? workspaceRootPath

  const resolveAgentInfo = useCallback((): { command: string | undefined; initialPrompt: string | undefined } => {
    const pending = consumePendingCommand(pane.id)
    if (pending) return { command: pending, initialPrompt: undefined }
    if (!pane.agentProfileId) return { command: undefined, initialPrompt: undefined }
    const profile = allProfiles.find((p) => p.agentProfileId === pane.agentProfileId)
    if (!profile) return { command: undefined, initialPrompt: undefined }
    if (profile.parentProvider) {
      const parent = allProfiles.find((p) => p.provider === profile.parentProvider)
      return { command: parent?.command, initialPrompt: profile.systemPrompt }
    }
    return { command: profile.command, initialPrompt: undefined }
  }, [consumePendingCommand, pane.id, pane.agentProfileId, allProfiles])

  /**
   * Async resolver that adds the integration context (if any) on top of the
   * agent's systemPrompt. Runs at `start`/`restart` time only — once the pane
   * is up, slash commands handle further injection. The integration check is
   * a synchronous store read; the IPC only fires when there's a member to
   * resolve, so panes outside any integration pay zero cost.
   */
  const resolveWithIntegrationContext = useCallback(async (): Promise<{ command: string | undefined; initialPrompt: string | undefined }> => {
    const base = resolveAgentInfo()
    const groups = useIntegrationStore.getState().groups
    const member = findMemberForPane(groups, workspaceId, pane.id)
    if (!member) return base
    try {
      const context = await useIntegrationStore.getState().buildContext(member.groupId, member.memberId)
      const prefix = `${context.text}\n\n---\n\n`
      return {
        ...base,
        initialPrompt: prefix + (base.initialPrompt ?? '')
      }
    } catch {
      // Build context failed (group deleted between mounts, IPC error, etc.)
      // — fall through to the base prompt rather than blocking the start.
      return base
    }
  }, [resolveAgentInfo, workspaceId, pane.id])

  // Pane startup deliberately does NOT auto-inject the OXESpace context
  // manifest anymore. Two reasons:
  //   1. It leaks into the agent's conversation as a visible "user" turn
  //      on CLIs like Claude Code — invasive UX.
  //   2. Different agents (Copilot CLI ≥ 1.0, Antigravity) handle initialPrompt
  //      inconsistently; some ignore it entirely.
  // Native MCP discovery via `.mcp.json` is the supported path: any MCP-aware
  // CLI reads the file, spawns the oxespace bridge, and surfaces tools through
  // standard tools/list. The buildPaneManifest service is kept in place for
  // on-demand callers (e.g. a future `/oxe-context` slash skill) but is no
  // longer fired by default. See plan: "MCP-only as native path".

  const start = useCallback(async (explicitRetry = false): Promise<void> => {
    // A pane returning from the MRU already has a live shell in main. Spawning
    // a second one would kill the first, reload the user's $PROFILE and show an
    // empty terminal — the multi-second cost this whole path exists to avoid.
    try {
      const existing = await window.oxe.terminal.status?.(pane.id)
      if (existing?.running) {
        setStatus(pane.id, 'running')
        return
      }
    } catch {
      // Status unavailable — fall through and start normally.
    }

    setStatus(pane.id, 'starting')
    try {
      if (pane.originPaneId) {
        const delegation = await window.oxe.delegation.status(workspaceId)
        const task = delegation.tasks.find(task => task.paneId === pane.id)
        if (!task) throw new Error(tc('terminalPane.taskMissing'))
        if (explicitRetry && ['failed', 'interrupted'].includes(task.state)) {
          await window.oxe.delegation.control(workspaceId, task.id, 'retry')
          // Provisioning is asynchronous; do not claim the PTY is running yet.
          setStatus(pane.id, 'starting')
          return
        }
        throw new Error(task.error || tc('terminalPane.taskPaused'))
      }
      const { command: agentCommand, initialPrompt } = await resolveWithIntegrationContext()
      // A sub-profile runs its parent's command, so inferring on a bound pane would replace it with the parent.
      const profile = pane.agentProfileId ? null : inferAgentProfile(agentCommand ?? '', allProfiles)
      if (profile) {
        if (!/^(thread|oxequery)-shell:/.test(pane.id)) void setPaneAgent(pane.id, profile.agentProfileId, { preserveSession: true })
      }

      let p = initialPrompt
      // A restored pane starts a fresh process after an app restart. Do not
      // submit a style prompt into that process before the user chooses the
      // provider session to resume; it can land in login/trust prompts.
      if (terminalPrefs.cavemanModeEnabled && explicitRetry) {
        const CAVEMAN_PROMPT = `Respond terse like smart caveman. All technical substance stay. Only fluff die. Drop articles, filler, pleasantries. Fragments OK. Technical terms exact. Code blocks unchanged. Errors quoted exact. Pattern: [thing] [action] [reason]. [next step]. Not: "Sure! I'd be happy to help you with that. The issue you're experiencing is likely caused by..." Yes: "Bug in auth middleware. Token expiry check use \`<\` not \`<=\`. Fix:"`
        p = p ? `${CAVEMAN_PROMPT}\n\n${p}` : CAVEMAN_PROMPT
      }

      const spawn = (): Promise<void> => window.oxe.terminal.start({ paneId: pane.id, workspaceId, agentCommand, initialPrompt: p, resumeAgent: !explicitRetry && terminalPrefs.resumeAgentSessions !== false, ...resolveStartGeometry() })
      // OXE-513 · A first spawn in an OxeCode workspace waits its turn (at most 2 new shells at once, the active
      // workspace's own never held); a start the person asked for goes at once.
      if (explicitRetry || !useWorkspaceStore.getState().workspaces.some((w) => w.id === workspaceId)) await spawn()
      else {
        const inActiveWorkspace = (): boolean => useWorkspaceStore.getState().activeWorkspaceId === workspaceId
        const ticket = sharedColdSpawnScheduler().schedule({ paneId: pane.id, workspaceId, inActiveWorkspace, rank: () => coldSpawnRank(paneRef.current, inActiveWorkspace()), run: spawn })
        coldSpawnCancelRef.current = ticket.cancel
        const outcome = await ticket.done
        if (outcome.cancelled) { setStatus(pane.id, 'idle'); return }
      }
      setStatus(pane.id, 'running')
    } catch (error) {
      setStatus(pane.id, 'error', toMessage(error))
    }
  }, [allProfiles, pane.agentProfileId, pane.id, pane.originPaneId, resolveStartGeometry, resolveWithIntegrationContext, setPaneAgent, setStatus, terminalPrefs.cavemanModeEnabled, terminalPrefs.resumeAgentSessions, workspaceId])

  useEffect(() => {
    if (!pane.originPaneId) return
    let live = true
    const off = window.oxe.delegation.onChanged(event => {
      if (event.workspaceId !== workspaceId) return
      void window.oxe.delegation.status(workspaceId).then(async snapshot => {
        const task = snapshot.tasks.find(task => task.paneId === pane.id)
        const terminal = await window.oxe.terminal.status(pane.id)
        if (!live || !task) return
        if (terminal.running) setStatus(pane.id, 'running')
        else if (['failed', 'interrupted'].includes(task.state)) setStatus(pane.id, 'error', task.error || tc('terminalPane.taskInterrupted'))
      }).catch(() => {})
    })
    return () => { live = false; off() }
  }, [pane.id, pane.originPaneId, workspaceId, setStatus])

  const inEscapeRef = useRef(false)
  const identifyAgentFromInput = useCallback((data: string): void => {
    for (let i = 0; i < data.length; i++) {
      const char = data[i]
      if (inEscapeRef.current) {
        if ((char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z') || char === '~') {
          inEscapeRef.current = false
        }
        continue
      }
      if (char === '\x1b') {
        inEscapeRef.current = true
        continue
      }
      if (char === '\u0003') {
        typedCommandRef.current = ''
        continue
      }
      if (char === '\b' || char === '\x7f') {
        typedCommandRef.current = typedCommandRef.current.slice(0, -1)
        continue
      }
      if (char === '\r' || char === '\n') {
        const command = typedCommandRef.current.trim()
        typedCommandRef.current = ''
        const runtimeAgent = state.agentName ?? getStatus(pane.id).agentName
        const hasBoundAgent = Boolean(pane.agentProfileId) || resolvePaneIdentity({ pane, profile: null, agent: runtimeAgent }).key !== 'shell'
        const matchedProfile = hasBoundAgent ? null : inferAgentProfile(command, allProfiles)
        if (matchedProfile && matchedProfile.agentProfileId !== pane.agentProfileId) {
          if (!/^(thread|oxequery)-shell:/.test(pane.id)) void setPaneAgent(pane.id, matchedProfile.agentProfileId, { preserveSession: true })
        } else if (command) {
          setLastIntent(pane.id, command)
        }
        continue
      }
      if (char >= ' ') typedCommandRef.current += char
    }
  }, [allProfiles, getStatus, pane, setPaneAgent, setLastIntent, state.agentName])

  useEffect(() => {
    if ((!autoStart && !hasPendingCommand) || state.status !== 'idle') return
    // Restore-time race: workspaces hydrate before agent profiles. If this pane
    // has an agent binding persisted but profiles aren't loaded yet,
    // resolveAgentInfo() returns no command and terminal.service falls back to
    // shell_profile_id — which on the first pane is 'builtin-claude' and ends
    // up launching Claude instead of the persisted Copilot/Codex/etc. Wait for
    // profiles before auto-starting bound panes.
    if (pane.agentProfileId && allProfiles.length === 0 && !hasPendingCommand) return
    const frame = window.requestAnimationFrame(() => { void start() }); return () => window.cancelAnimationFrame(frame)
  }, [autoStart, hasPendingCommand, start, state.status, pane.agentProfileId, allProfiles.length])

  const restart = useCallback(async (): Promise<void> => {
    setStatus(pane.id, 'starting')
    try {
      if (pane.originPaneId) {
        await window.oxe.terminal.stop({ paneId: pane.id })
        await start(true)
        return
      }
      const { command: agentCommand, initialPrompt } = await resolveWithIntegrationContext()
      const profile = pane.agentProfileId ? null : inferAgentProfile(agentCommand ?? '', allProfiles)
      if (profile) {
        if (!/^(thread|oxequery)-shell:/.test(pane.id)) void setPaneAgent(pane.id, profile.agentProfileId, { preserveSession: true })
      }
      await window.oxe.terminal.stop({ paneId: pane.id })
      await window.oxe.terminal.start({ paneId: pane.id, workspaceId, agentCommand, initialPrompt, ...resolveStartGeometry() })
      setStatus(pane.id, 'running')
    } catch (error) {
      setStatus(pane.id, 'error', toMessage(error))
    }
  }, [allProfiles, pane.agentProfileId, pane.id, pane.originPaneId, resolveStartGeometry, resolveWithIntegrationContext, setPaneAgent, setStatus, workspaceId, start])

  useEffect(() => {
    const handler = (e: Event): void => {
      const { paneId: targetId } = (e as CustomEvent<{ paneId: string }>).detail
      if (targetId !== pane.id) return

      const s = getStatus(pane.id).status
      if (s === 'running' || s === 'starting') return

      void start(true)
    }
    window.addEventListener('oxe:start-pane', handler)
    return () => window.removeEventListener('oxe:start-pane', handler)
  }, [pane.id, getStatus, start])

  // Header chrome (PaneContainer) dispatches this for search/clear/new-session
  // tools that used to live on the terminal topbar. Keep restart/start logic
  // here so agent resolution + integration context stay in one place.
  useEffect(() => {
    const handler = (e: Event): void => {
      const { paneId: targetId } = (e as CustomEvent<{ paneId: string }>).detail
      if (targetId !== pane.id) return
      if (getStatus(pane.id).status === 'starting') return
      const s = getStatus(pane.id).status
      void (s === 'running' ? restart() : start(true))
    }
    window.addEventListener('oxe:terminal-new-session', handler)
    return () => window.removeEventListener('oxe:terminal-new-session', handler)
  }, [pane.id, getStatus, restart, start])

  const statusDotClass = state.status === 'running' ? 'green'
    : state.status === 'starting' ? 'yellow'
    : state.status === 'error' ? 'red'
    : ''

  const [moreOpen, setMoreOpen] = useState(false)
  // 1.5.0 · A phone that has this terminal open sizes it for its own screen; the pane says so and can take it back.
  // The lease is kept with the pane it was read for, so another pane shows none until its own arrives (OXE-319).
  const [leased, setLeased] = useState<{ paneId: string; lease: { cols: number; rows: number } | null } | null>(null)
  const sizeLease = leased?.paneId === pane.id ? leased.lease : null
  useEffect(() => {
    let live = true
    const paneId = pane.id
    measuredSizeRef.current = null
    void window.oxe?.terminal?.sizeLease?.(paneId).then(lease => { if (live) setLeased({ paneId, lease }) }).catch(() => undefined)
    const off = window.oxe?.terminal?.onSizeLeaseChanged?.(paneId, event => setLeased({ paneId, lease: event.lease }))
    return () => { live = false; off?.() }
  }, [pane.id])
  const [restoreOpen, setRestoreOpen] = useState(false)
  const [restoreBusy, setRestoreBusy] = useState(false)
  const [restoreError, setRestoreError] = useState('')
  const [restoreQuery, setRestoreQuery] = useState('')
  const [savedSessions, setSavedSessions] = useState<SessionSummary[]>([])
  const openRestore = useCallback(async () => {
    if (!agentCreditsProvider) return
    setMoreOpen(false); setRestoreOpen(true); setRestoreBusy(true); setRestoreError('')
    try {
      const sessions = await window.oxe.session.list({ workspaceId, workspaceRootPath: effectiveRootPath, provider: agentCreditsProvider })
      setSavedSessions(sessions.sort((a, b) => b.lastUpdatedMs - a.lastUpdatedMs))
    } catch (cause) { setRestoreError(humanizeError(cause, tc('terminalPane.restoreListFailed'))) }
    finally { setRestoreBusy(false) }
  }, [agentCreditsProvider, effectiveRootPath, workspaceId])
  const restoreSession = useCallback(async (sessionId: string) => {
    if (!agentCreditsProvider || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(sessionId)) return
    setRestoreBusy(true); setRestoreError('')
    try {
      const command = allProfiles.find(profile => profile.agentProfileId === pane.agentProfileId)?.command || agentCreditsProvider
      await window.oxe.terminal.stop({ paneId: pane.id })
      await window.oxe.terminal.start({ paneId: pane.id, workspaceId, agentCommand: command,
        agentArgs: agentCreditsProvider === 'claude' ? ['--resume', sessionId] : ['resume', sessionId, '--no-alt-screen'],
        ...resolveStartGeometry() })
      setStatus(pane.id, 'running'); setRestoreOpen(false)
    } catch (cause) { setStatus(pane.id, 'error', humanizeError(cause, tc('terminalPane.resumeFailed'))); setRestoreError(humanizeError(cause, tc('terminalPane.resumeFailed'))) }
    finally { setRestoreBusy(false) }
  }, [agentCreditsProvider, allProfiles, pane.agentProfileId, pane.id, resolveStartGeometry, setStatus, workspaceId])
  const moreRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!moreOpen) return
    const onDoc = (e: MouseEvent): void => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setMoreOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [moreOpen])

  return (
    <div ref={paneRef} className="terminal-pane" data-testid="terminal-pane" data-pane-id={pane.id}>
      {exitedWithFailure ? (
        <div className="terminal-error-bar terminal-exit-bar" role="status">
          <span>{state.error}</span>
          <Button size="sm" icon={<Play size={12} aria-hidden="true" />} aria-label={tc('terminalPane.start')} onClick={() => void start(true)}>
            {tc('terminalPane.startButton')}
          </Button>
        </div>
      ) : state.error ? <div className="terminal-error-bar">{state.error}</div> : null}
      {isRunning && sizeLease ? (
        <div className="terminal-size-lease" role="status" data-testid="terminal-size-lease">
          <span>{tc('terminalPane.sizeLease.label', { cols: sizeLease.cols, rows: sizeLease.rows })}</span>
          <button type="button" className="terminal-size-lease-take" onClick={() => { void window.oxe?.terminal?.sizeLease?.(pane.id, true) }}>
            {tc('terminalPane.sizeLease.takeBack')}
          </button>
        </div>
      ) : null}

      {isRunning || exitedWithFailure ? (
        <div className="terminal-content">
          <ErrorBoundary id="terminal" label={tc('terminalPane.boundary')}>
          {mountDeferred ? null : <TerminalView
            key={viewRun.id}
            paneId={pane.id}
            workspaceId={workspaceId}
            isRunning={isRunning}
            themeId={workspaceThemeId}
            prefs={terminalPrefs}
            fixedSize={sizeLease}
            warmPool={sharedWarmWebglPool}
            onInput={(data) => {
              if (!isRunning) return
              identifyAgentFromInput(data)
              void window.oxe.terminal.write({ paneId: pane.id, data })
            }}
            onResize={(cols, rows) => {
              measuredSizeRef.current = { cols, rows }
              if (isRunning) void window.oxe.terminal.resize({ paneId: pane.id, cols, rows })
            }}
            onExit={(exitCode) => {
              // Only attach an error message for a NON-zero exit. A clean exit
              // (code 0) must leave `error` empty so deriveStatusTone resolves to
              // the gray 'exited' tone instead of the red 'error' tone (which
              // checks `entry.error` first). exitCode 0 is falsy → undefined.
              setStatus(pane.id, 'exited', exitCode ? tc('terminalPane.exitedWith', { code: exitCode }) : undefined)
            }}
          />}
          </ErrorBoundary>
        </div>
      ) : (
        <div className="terminal-idle">
          <button
            type="button"
            className="btn-start-terminal"
            aria-label={tc('terminalPane.start')}
            onClick={() => void start(true)}
            disabled={state.status === 'starting'}
          >
            <Play size={14} aria-hidden="true" />
            {/* A pane that starts on its own says so from its first frame: the start runs one frame later, after
                OXE-513's queue, and "Start terminal" flashed in between (latencia.mp4, f034). */}
            {state.status === 'starting' || (autoStart && state.status === 'idle' && !state.error) ? tc('terminalPane.starting') : tc('terminalPane.startButton')}
          </button>
        </div>
      )}

      <div
        className="terminal-statusbar"
        data-testid="terminal-statusbar"
        data-compact={state.status === 'running' && !contextProvider && !isCopilotPane && !agentCreditsProvider ? 'true' : undefined}
        data-open={moreOpen ? 'true' : undefined}
      >
        <span className={`statusbar-dot ${statusDotClass}`} aria-hidden="true" />
        {/* The header says what the terminal is doing; the footer names the process only when it is not simply running. */}
        <span className={`statusbar-text${state.status === 'running' ? ' sr-only' : ''}`} data-testid="terminal-status-label">{tc(`terminalPane.status.${state.status}`)}</span>

        {/* BRD-14: no command-line footer; the terminal itself takes the input, and Ctrl+/ opens the commands. */}
        <div className="terminal-statusbar-spacer" />

        <Suspense fallback={null}>
          {contextProvider ? <ContextUsageStatus provider={contextProvider} rootPath={effectiveRootPath} paneId={contextProvider === 'claude' || contextProvider === 'codex' ? pane.id : undefined} /> : null}
          {isCopilotPane ? <CopilotCreditsStatus /> : null}
          {/* The plan usage is in the status bar once, not in every pane (1.5.2). */}
        </Suspense>

        <div className="statusbar-more" ref={moreRef}>
          <button
            type="button"
            className={`statusbar-icon-btn${moreOpen ? ' open' : ''}`}
            aria-label={tc('terminalPane.tools')}
            aria-expanded={moreOpen}
            title={tc('terminalPane.tools')}
            data-testid="btn-terminal-more"
            onClick={() => setMoreOpen((v) => !v)}
          >
            <MoreHorizontal size={12} aria-hidden="true" />
          </button>
          {moreOpen ? (
            <div className="statusbar-more-menu" role="menu" data-testid="terminal-more-menu">
              {agentCreditsProvider && <button type="button" role="menuitem" onClick={() => void openRestore()}><History size={12} aria-hidden="true" /><span className="statusbar-more-label">{tc('terminalPane.restoreOpen')}</span></button>}
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={terminalPrefs.cavemanModeEnabled}
                data-testid="menu-toggle-caveman"
                title={tc('terminalPane.cavemanTitle')}
                onClick={() => {
                  setTerminalOverride(workspaceId, 'cavemanModeEnabled', !terminalPrefs.cavemanModeEnabled)
                }}
              >
                <Bone size={12} aria-hidden="true" />
                <span className="statusbar-more-label">Caveman<small className="statusbar-more-hint">{tc('terminalPane.cavemanHint')}</small></span>
                {terminalPrefs.cavemanModeEnabled ? <Check size={12} className="statusbar-more-check" aria-hidden="true" /> : null}
              </button>
            </div>
          ) : null}
        </div>
      </div>
      {restoreOpen && <Dialog size="md" title={tc('terminalPane.restoreTitle')} description={tc('terminalPane.restoreDescription', { agent: agentCreditsProvider === 'claude' ? 'Claude' : 'Codex' })} onClose={() => { if (!restoreBusy) setRestoreOpen(false) }}>
        <div className="terminal-restore-dialog"><label>{tc('terminalPane.searchSessions')}<TextField aria-label={tc('terminalPane.searchSaved')} value={restoreQuery} onChange={event => setRestoreQuery(event.target.value)} placeholder={tc('terminalPane.searchPlaceholder')} /></label>
        {restoreError && <ErrorState compact title={tc('terminalPane.resumeFailed')} message={restoreError} />}
        <div className="terminal-restore-list">
          {restoreBusy && !savedSessions.length && <LoadingState label={tc('terminalPane.loadingSessions')} />}
          {!restoreBusy && !savedSessions.length && <EmptyState compact title={tc('terminalPane.noSessions')} />}
          {savedSessions.filter(session => `${session.firstMessagePreview ?? ''} ${session.modelId ?? ''} ${session.sessionId}`.toLowerCase().includes(restoreQuery.toLowerCase())).map(session => <button type="button" key={session.sessionId} disabled={restoreBusy} onClick={() => void restoreSession(session.sessionId)}><strong>{session.firstMessagePreview || tc('terminalPane.session', { agent: agentCreditsProvider })}</strong><span>{formatDateTime(session.lastUpdatedMs)} · {session.modelId || tc('terminalPane.noModel')} · {tc('terminalPane.requests', { count: session.requestCount })}</span><small>{session.sessionId}</small></button>)}
        </div></div>
      </Dialog>}
    </div>
  )
}

function toMessage(error: unknown): string {
  return humanizeError(error, tc('terminalPane.error'))
}

export function inferAgentProfile(command: string, profiles: AgentProfile[]): AgentProfile | null {
  if (!command) return null
  const match = command.match(/^(?:&\s*)?(?:"([^"]+)"|'([^']+)'|([^\s]+))/)
  const first = match?.[1] ?? match?.[2] ?? match?.[3] ?? ''
  const normalized = first.replace(/\\/g, '/').split('/').pop()?.replace(/\.(cmd|exe|bat|ps1)$/i, '').toLowerCase()
  if (!normalized) return null

  return profiles.find((profile) => {
    const profileCommand = profile.command.trim().split(/\s+/)[0]
    if (!profileCommand) return false
    const profileExecutable = profileCommand.replace(/\\/g, '/').split('/').pop()?.replace(/\.(cmd|exe|bat|ps1)$/i, '').toLowerCase()
    return profileExecutable === normalized
  }) ?? null
}
