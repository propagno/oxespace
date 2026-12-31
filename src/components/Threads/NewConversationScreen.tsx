import { FactoryEntry } from '../Factory/FactoryEntry'
import { resumeConversation, resumeFromProject } from '../../app/resumeConversation'
import { liveBackgroundCount } from '../../../shared/threadBackground'
import { ArrowRight, ArrowUp, Bot, Bug, Check, ChevronDown, Compass, FolderGit2, FolderPlus, GitBranch, GitPullRequestDraft, History, Paperclip, Settings, Shield, Sparkles, X } from 'lucide-react'
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { THREAD_ACCESS_LEVELS } from '../../../shared/threadAccess'
import { THREAD_PROVIDERS, threadAgentName } from '../../../shared/threadProviders'
import { parseThreadWorktreeError, threadWorktreeFailureAdvice, type ThreadWorktreeErrorCode } from '../../../shared/threadWorktree'
import { validAttachment } from './composerRecovery'
import type { ConversationThread, ThreadApi, ThreadAttachment, ThreadProvider, ThreadSnapshot } from '../../../shared/types/thread'
import type { ThreadActiveWriter } from '../../../shared/types/thread-places'
import { workspaceColorAttrs } from '../../../shared/workspace-color'
import { MARK_PATH, MARK_VIEWBOX } from '../../design/brand'
import { formatThemeEasterEgg, getThemeIdentity, isSignatureTheme } from '../../design/themeIdentity'
import { runSpatialTransition } from '../../design/themeTransition'
import { i18n } from '../../i18n'
import { useColorScheme } from '../../design/useColorMode'
import { useSettingsStore } from '../../store/settings.store'
import { useThreadStore } from '../../store/thread.store'
import { useWorkspaceStore } from '../../store/workspace.store'
import { useNewConversationTarget } from '../../store/new-conversation-target.store'
import { useOxeAgentsStore, type OxePersonalAgentView } from '../../store/oxe-agents.store'
import { useUIStore } from '../../store/ui.store'
import { useGitBranch } from '../../hooks/useGitBranch'
import { Badge, Button, ErrorState, IconButton, Kbd, Menu, Notice, Popover, TextField, cx, toast } from '../../ui'
import { toThreadMode, useCustomAgents } from './useCustomAgents'
import { errorText, humanizeError } from '../../utils/humanizeError'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { SergipeHorizonBackdrop } from '../Branding/SergipeHorizonBackdrop'
import { SergipeMascot } from '../OxeAgents/mascots'
import { consumePendingNewDraft, newProjectDraftKey, normalizePathForMatch } from '../Terminal/terminalToChat'
import { consumeIsolatedNewConversationHandoff, type IsolatedNewConversationHandoff } from '../Terminal/threadDraftBridge'
import { loadResumeData, type ThreadPanelState } from './threadCommandPanels'
import { threadError } from './threadError'
import { modelSourceThread, NewConversationModelPicker, type NewConversationModelChoice } from './NewConversationModelPicker'
import { threadStarters } from './ThreadEmptyState'
import { displayThreadTitle } from './threadTitle'
import { readThreadWorktreePref, writeThreadWorktreePref } from './threadWorktreePref'
import styles from './NewConversationScreen.module.css'

const ThreadCommandDialog = lazy(() => import('./ThreadCommandDialog'))

type Access = Awaited<ReturnType<NonNullable<ThreadApi['newConversationAccess']>>>
interface ProjectChoice { rootPath: string; projectId: string; projectName: string }

const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
const STARTER_ICONS = {
  tour: Compass,
  review: GitPullRequestDraft,
  bugs: Bug,
  next: Sparkles
} as const

/** What new conversations start with (Settings › Access): null until read, and never guessed when the read fails. */
function useNewConversationAccess() {
  const [attempt, setAttempt] = useState(0)
  const [access, setAccess] = useState<Access | 'unreadable' | null>(null)
  useEffect(() => {
    let live = true
    async function readAccess() {
      try {
        const value = await window.oxe?.thread?.newConversationAccess?.()
        if (live) setAccess(value ?? 'unreadable')
      } catch {
        if (live) setAccess('unreadable')
      }
    }
    void readAccess()
    return () => { live = false }
  }, [attempt])
  return { access, retry: () => { setAccess(null); setAttempt(value => value + 1) } }
}

/** The agents that can be picked. Only 'missing' is not installed; until a read answers, or when it fails, all are. */
function useInstalledAgents(): readonly ThreadProvider[] {
  const [missing, setMissing] = useState<readonly string[]>([])
  useEffect(() => {
    let live = true
    void Promise.resolve(window.oxe?.agent?.getReadiness?.())
      .then(list => { if (live && list) setMissing(list.filter(item => item.status === 'missing').map(item => item.provider)) })
      .catch(() => undefined)
    return () => { live = false }
  }, [])
  return useMemo(() => THREAD_PROVIDERS.filter(id => !missing.includes(id)), [missing])
}

/** Active writers (running conversations with write access or working Code panes) editing `folder` (AG-07, OXE-189). */
function fallbackActiveWriters(folder: string, threads: readonly ConversationThread[]): ThreadActiveWriter[] {
  const target = normalizePathForMatch(folder)
  if (!target) return []
  return threads
    .filter(thread => {
      if (thread.archived) return false
      const working = thread.status === 'running' || liveBackgroundCount(thread, Date.now()) > 0
      if (!working) return false
      if (thread.access === 'read-only' || (thread.access as string | undefined) === 'readonly') return false
      const activeFolder = thread.observedLocation?.sameRepository && thread.observedLocation.checkoutRoot
        ? thread.observedLocation.checkoutRoot
        : (thread.ownedWorktree?.path || thread.rootPath)
      return normalizePathForMatch(activeFolder) === target
    })
    .map(thread => ({ id: thread.id, title: thread.title, kind: 'thread' as const }))
}

function useActiveWriters(folder: string): readonly ThreadActiveWriter[] {
  const [remote, setRemote] = useState<{ folder: string; writers: readonly ThreadActiveWriter[] } | null>(null)
  const hasRemoteLookup = typeof window.oxe?.thread?.activeWriters === 'function'
  const writerSignature = useThreadStore(state => fallbackActiveWriters(folder, state.threads).map(w => `${w.id}:${w.title}`).join('\n'))
  const fallback = useMemo(
    () => (hasRemoteLookup ? [] : fallbackActiveWriters(folder, useThreadStore.getState().threads)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- writerSignature captures the active writers slice of threads for this folder
    [hasRemoteLookup, folder, writerSignature]
  )

  useEffect(() => {
    const api = window.oxe?.thread
    if (!folder || typeof api?.activeWriters !== 'function') return
    let live = true
    const load = (): void => {
      void Promise.resolve(api.activeWriters!(folder))
        .then(list => { if (live) setRemote({ folder, writers: Array.isArray(list) ? list : [] }) })
        .catch(() => { if (live) setRemote({ folder, writers: [] }) })
    }
    load()
    const off = api.onChanged?.(() => load())
    return () => { live = false; off?.() }
  }, [folder, writerSignature])

  return hasRemoteLookup ? (remote?.folder === folder ? remote.writers : []) : fallback
}

/**
 * The message, with what a terminal selection left waiting for this project or folder (AG-08). Only sending clears the
 * waiting text from the store, so leaving the screen does not lose it; only what is new is added to the message.
 */
function useMessage(projectId: string, rootPath: string, initialDraft = '') {
  const [draft, setDraft] = useState(initialDraft)
  const shown = useRef(new Map<string, string>())
  useEffect(() => {
    const folder = normalizePathForMatch(rootPath)
    const take = (): void => {
      for (const [key, value] of Object.entries(useThreadStore.getState().drafts)) {
        if (!key.startsWith('new:')) continue
        const forProject = projectId !== '' && key === newProjectDraftKey(projectId)
        if (!forProject && (!folder || normalizePathForMatch(key.slice(4)) !== folder)) continue
        const before = shown.current.get(key) ?? ''
        if (value === before) continue
        shown.current.set(key, value)
        const added = value.startsWith(before) ? value.slice(before.length) : value
        if (added.trim()) setDraft(current => current.trim() ? `${current.trimEnd()}\n\n${added.trimStart()}` : added)
      }
    }
    take()
    return useThreadStore.subscribe(take)
  }, [projectId, rootPath])
  /** Call when sending starts; the function it returns drops what that message carried, and only that. */
  const carried = (): (() => void) => {
    const sent = [...shown.current]
    return () => {
      for (const [key, value] of sent) {
        const { drafts, setDraft: store } = useThreadStore.getState()
        const now = drafts[key] ?? ''
        if (value && now.startsWith(value)) store(key, now.slice(value.length))
      }
    }
  }
  return { draft, setDraft, carried }
}

/** Project picker: every project folder with its color and full path, a filter, and Add project. */
function ProjectPicker({ choices, selected, branchLabel, disabled, locked = false, onPick, onAdd }: { choices: ProjectChoice[]; selected?: ProjectChoice; branchLabel?: string | null; disabled: boolean; locked?: boolean; onPick: (choice: ProjectChoice) => void; onAdd?: () => void }): ReactElement {
  const { t } = useTranslation('thread')
  const workspaces = useWorkspaceStore(state => state.workspaces)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const change = (next: boolean): void => { setOpen(next); if (!next) setQuery('') }
  const found = choices.filter(choice => `${choice.projectName} ${choice.rootPath}`.toLowerCase().includes(query.trim().toLowerCase()))
  return <Popover label={t('dialogs.chooseProject')} open={open} onOpenChange={change}
    trigger={<Button data-ui="context-picker" data-picker-kind="select" className={cx(styles.picker, styles.selectPicker)} title={selected?.rootPath} disabled={disabled} icon={<FolderGit2 size={14} aria-hidden="true" />}>
      <span><bdi>{selected?.projectName ?? t('dialogs.noProject')}</bdi>{branchLabel && <> · <bdi>{branchLabel}</bdi></>}</span>
      {!locked && <ChevronDown size={12} className={styles.chevron} aria-hidden="true" />}
    </Button>}>
    <div className={styles.projects}>
      <TextField aria-label={t('dialogs.filterProjects')} placeholder={t('dialogs.filterProjects')} value={query} onChange={event => setQuery(event.target.value)} />
      <div className={styles.options}>
        {found.length > 0 ? found.map(choice => {
          const color = workspaces.find(workspace => workspace.rootPath === choice.rootPath)?.color ?? null
          const current = choice.rootPath === selected?.rootPath
          return <Button key={choice.rootPath} variant="ghost" className={styles.option} aria-pressed={current} onClick={() => { onPick(choice); change(false) }}>
            <span data-ui="project-dot" className={styles.dot} aria-hidden="true" {...workspaceColorAttrs({ id: choice.projectId, color: typeof color === 'string' ? null : color })} />
            <span className={styles.optionText}><strong>{choice.projectName}</strong><code>{choice.rootPath}</code></span>
            {current && <Check size={14} aria-hidden="true" />}
          </Button>
        }) : <p className={styles.noMatch}>{t('dialogs.noProjectMatch')}</p>}
      </div>
      {onAdd && <div className={styles.addFooter}>
        <Button variant="ghost" className={styles.addOption} icon={<FolderPlus size={14} aria-hidden="true" />} onClick={() => { change(false); onAdd() }}>{t('dialogs.add')}</Button>
      </div>}
    </div>
  </Popover>
}

/**
 * A new conversation, in place (OXC-3, OXE-168): where the agent works (project, agent, an isolated worktree, access),
 * the composer and the starters. Nothing exists until the first message: sending it creates the conversation with these
 * choices and sends the text to it. It replaces the NewThreadDialog and keeps its data and its worktree answers.
 * With `parentThreadId` it starts a parallel chat of that conversation's session (OXC-5, OXE-170): headed by the parent,
 * the project locked on the parent's and the worktree on the session's, the agent still free; the first message creates
 * the chat with createChat on the parent, never thread.create, and sends the text to it.
 */
export function NewConversationScreen({ projectId, rootPath, parentThreadId, onCreated, onAddProject, onOpenIsolated }: { projectId: string; rootPath?: string; parentThreadId?: string; onCreated?: (threadId: string) => void; onAddProject?: () => void; onOpenIsolated?: (handoff: IsolatedNewConversationHandoff) => void }): ReactElement {
  const { t } = useTranslation('thread')
  const titleId = useId()
  const [initialHandoff] = useState<IsolatedNewConversationHandoff | null>(() => parentThreadId ? null : consumeIsolatedNewConversationHandoff(projectId, rootPath))
  const [detachedParallel, setDetachedParallel] = useState(false)
  const effectiveParentId = detachedParallel ? undefined : parentThreadId
  const projects = useThreadStore(state => state.projects)
  const parent = useThreadStore(state => (effectiveParentId ? state.threads.find(thread => thread.id === effectiveParentId) : undefined))
  const parallel = Boolean(effectiveParentId)
  const choices = useMemo(() => {
    const all: ProjectChoice[] = projects.filter(project => !project.hidden).flatMap(project => project.contexts.map(context => ({ rootPath: context.rootPath, projectId: project.projectId, projectName: project.displayName })))
    return all.filter((choice, index) => all.findIndex(other => other.rootPath === choice.rootPath) === index)
  }, [projects])
  const [picked, setPicked] = useState<string | null>(null)
  // A folder that is no project is offered to be added; another project is never used in its place.
  // A parallel chat stays in its parent's project: no pick, no folder of its own.
  const context = parallel
    ? choices.find(choice => choice.projectId === (parent?.projectId ?? projectId))
    : choices.find(choice => choice.rootPath === picked)
    ?? choices.find(choice => rootPath ? normalizePathForMatch(choice.rootPath) === normalizePathForMatch(rootPath) : choice.projectId === projectId)
    ?? (rootPath ? undefined : choices[0])
  const installed = useInstalledAgents()
  const [chosenAgent, setChosenAgent] = useState<ThreadProvider | null>(() => initialHandoff?.provider ?? null)
  const provider: ThreadProvider | undefined = chosenAgent && installed.includes(chosenAgent) ? chosenAgent : installed[0]
  const { access, retry: retryAccess } = useNewConversationAccess()
  const [chosenAccess, setChosenAccess] = useState<Access | null>(null)
  const effectiveAccess: Access | 'unreadable' | null = chosenAccess ?? access
  const accessOverride: Access | undefined = chosenAccess !== null && chosenAccess !== access ? chosenAccess : undefined
  // OXE-538: the model and effort the first message starts with. A choice belongs to its agent and folder: changing
  // either brings back the provider's default.
  const [modelChoice, setModelChoice] = useState<{ key: string; value: NewConversationModelChoice }>({ key: '', value: {} })
  const modelKey = `${provider ?? ''}:${parallel ? effectiveParentId ?? '' : context?.rootPath ?? rootPath ?? ''}`
  const chosenModel = modelChoice.key === modelKey ? modelChoice.value : {}
  const modelSourceRootPath = context?.rootPath ?? rootPath
  const modelSource = useThreadStore(state => modelSourceThread(state.threads, provider, modelSourceRootPath))
  // Off until the person turns it on, then remembered for the project, as the dialog did.
  const [chosenWorktree, setChosenWorktree] = useState<boolean | null>(() => (initialHandoff ? true : null))
  // A parallel chat works in the session's folder or worktree and never owns one (OXE-170 RN-2).
  const inWorktree = !parallel && (chosenWorktree ?? readThreadWorktreePref(context?.projectId))
  const [branch, setBranch] = useState(''), [baseRef, setBaseRef] = useState('')
  const { draft, setDraft, carried } = useMessage(context?.projectId ?? projectId, context?.rootPath ?? rootPath ?? '', initialHandoff?.draft ?? '')
  const [pending, setPending] = useState(false), [error, setError] = useState('')
  const [resumePanel, setResumePanel] = useState<ThreadPanelState | null>(null)
  // A refusal the person can act on; working in the project folder instead is offered, never done on its own.
  const [failure, setFailure] = useState<{ code: ThreadWorktreeErrorCode; detail: string } | null>(null)
  const [dismissedWarningKey, setDismissedWarningKey] = useState<string | null>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const imageInput = useRef<HTMLInputElement>(null)
  const [images, setImages] = useState<File[]>([])
  const [imageError, setImageError] = useState('')
  const addImages = (files: File[]) => {
    if (pending || !files.length) return
    // Match the Chat composer and the main process attachment limits. The
    // main process still validates the actual bytes when the thread exists.
    if (images.length + files.length > 8) { setImageError(t('opening.imageLimit')); return }
    for (const file of files) {
      if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
        setImageError(t('view.unsupportedImage', { name: file.name }))
        return
      }
      if (!file.size || file.size > 10 * 1024 * 1024) { setImageError(t('opening.imageSize', { name: file.name })); return }
    }
    setImageError('')
    setImages(current => [...current, ...files])
  }
  const agent = threadAgentName(provider ?? THREAD_PROVIDERS[0])
  // A worktree of its own is named by its branch: its folder carries a random suffix nobody chose.
  const folder = inWorktree && branch.trim() ? branch.trim() : folderName(context?.rootPath ?? rootPath ?? '')
  const targetFolder = parallel
    ? (parent?.ownedWorktree?.path || parent?.rootPath || context?.rootPath || rootPath || '')
    : (context?.rootPath ?? rootPath ?? '')
  const activeWriters = useActiveWriters(targetFolder)
  const branchStatus = useGitBranch(context?.projectId ?? 'new-conversation', targetFolder || null, Boolean(targetFolder))
  const activeBranchLabel = inWorktree && branch.trim() ? branch.trim() : (branchStatus?.branch ?? branchStatus?.shortSha ?? null)
  const personalAgents = useOxeAgentsStore(state => state.agents)
  const personalAgentsLoaded = useOxeAgentsStore(state => state.loaded)
  const loadPersonalAgents = useOxeAgentsStore(state => state.load)
  const composerAgentId = useOxeAgentsStore(state => state.composerAgentId)
  const setComposerAgentId = useOxeAgentsStore(state => state.setComposerAgentId)
  const customAgents = useCustomAgents(targetFolder || undefined)
  const workspaceAgents = useMemo(() => customAgents.filter(item => item.source !== 'personal'), [customAgents])
  const [agentPopoverOpen, setAgentPopoverOpen] = useState(false)
  const manualProviderOverrideRef = useRef(false)
  const manualModelOverrideRef = useRef(false)
  useEffect(() => { if (!personalAgentsLoaded) void loadPersonalAgents() }, [personalAgentsLoaded, loadPersonalAgents])

  const selectedPersonalAgent: OxePersonalAgentView | null = useMemo(() => {
    if (!composerAgentId?.startsWith('personal:')) return null
    const slug = composerAgentId.slice('personal:'.length)
    return personalAgents.find(item => item.slug === slug) ?? null
  }, [composerAgentId, personalAgents])

  const selectedWorkspaceAgent = useMemo(() => {
    if (!composerAgentId || composerAgentId.startsWith('personal:')) return null
    return workspaceAgents.find(item => item.id === composerAgentId) ?? null
  }, [composerAgentId, workspaceAgents])

  const activeAgentName = selectedPersonalAgent?.name ?? selectedWorkspaceAgent?.name ?? null
  const activeCustomAgentId = selectedPersonalAgent
    ? `personal:${selectedPersonalAgent.slug}`
    : selectedWorkspaceAgent?.id ?? null

  const applyAgentSelection = (nextId: string | null, personal?: OxePersonalAgentView | null, workspaceModel?: string): void => {
    setComposerAgentId(nextId)
    setAgentPopoverOpen(false)
    if (personal) {
      let nextProvider = provider
      if (!manualProviderOverrideRef.current && personal.provider && installed.includes(personal.provider as ThreadProvider)) {
        nextProvider = personal.provider as ThreadProvider
        setChosenAgent(nextProvider)
      }
      if (!manualModelOverrideRef.current && personal.model) {
        const nextKey = `${nextProvider ?? ''}:${parallel ? effectiveParentId ?? '' : context?.rootPath ?? rootPath ?? ''}`
        setModelChoice({ key: nextKey, value: { model: personal.model } })
      }
    } else if (workspaceModel && !manualModelOverrideRef.current) {
      setModelChoice({ key: modelKey, value: { model: workspaceModel } })
    }
  }

  const renderSelectedAgentIcon = (): ReactElement => {
    if (selectedPersonalAgent?.face?.shape) {
      return <SergipeMascot face={selectedPersonalAgent.face} size={14} state="idle" decorative />
    }
    return <Bot size={14} aria-hidden="true" />
  }
  // OXE-563: the status bar shows the folder the picker shows, from this one value, while the screen is open.
  useEffect(() => {
    useNewConversationTarget.getState().setRootPath(targetFolder || null)
    return () => useNewConversationTarget.getState().setRootPath(null)
  }, [targetFolder])
  const warningKey = parallel ? `parallel:${effectiveParentId ?? ''}:${targetFolder}` : `folder:${targetFolder}`
  const showFolderWarning = !parallel && !inWorktree && activeWriters.length > 0 && dismissedWarningKey !== warningKey
  const showParallelWarning = parallel && activeWriters.length > 0 && dismissedWarningKey !== warningKey
  const api = window.oxe?.thread

  const openIsolated = (): void => {
    const nextProjectId = context?.projectId ?? parent?.projectId ?? projectId
    const nextRootPath = parent?.ownedWorktree?.projectRoot ?? context?.rootPath ?? rootPath
    setDetachedParallel(true)
    if (nextRootPath) setPicked(nextRootPath)
    setChosenWorktree(true)
    if (provider) setChosenAgent(provider)
    setDismissedWarningKey(null)
    setFailure(null)
    if (onOpenIsolated) {
      onOpenIsolated({ projectId: nextProjectId, rootPath: nextRootPath, provider, draft })
      return
    }
    window.dispatchEvent(new CustomEvent('oxe:open-thread-draft', {
      detail: {
        threadId: null,
        projectId: nextProjectId,
        rootPath: nextRootPath,
        isolated: { provider, draft }
      }
    }))
  }

  const syntheticSnapshot = useMemo<ThreadSnapshot | null>(() => {
    if (!context || !provider) return null
    const now = Date.now()
    return {
      thread: {
        id: '',
        workspaceId: `thread:${context.projectId}`,
        projectId: context.projectId,
        rootPath: targetFolder || context.rootPath,
        provider,
        nativeSessionId: null,
        title: '',
        pinned: false,
        status: 'idle',
        createdAt: now,
        updatedAt: now
      },
      events: []
    }
  }, [context, provider, targetFolder])

  const openResumeDialog = async (): Promise<void> => {
    if (!syntheticSnapshot || pending) return
    setPending(true); setError('')
    setResumePanel({
      kind: 'panel',
      surface: 'sessions',
      title: t('commandDialog.resume'),
      resume: { tasks: [], notice: '', nativeSessions: [], nativeNotice: '', loading: true }
    })
    try {
      const resume = await loadResumeData(syntheticSnapshot.thread)
      setResumePanel(current => current ? { kind: 'panel', surface: 'sessions', title: t('commandDialog.resume'), resume } : null)
    } catch (cause) {
      setResumePanel(null)
      setError(threadError(cause))
    } finally {
      setPending(false)
    }
  }

  const runResumeCommand = async (commandText: string): Promise<void> => {
    if (!context || !api || !provider) return
    const target = commandText.trim().replace(/^\/resume\s+/i, '').trim()
    if (!target) { await openResumeDialog(); return }
    const existing = useThreadStore.getState().threads.find(item => item.id === target)
    const destination = existing
      ? await resumeConversation(api, existing.id, existing.id)
      : await resumeFromProject(api, { projectId: context.projectId, rootPath: targetFolder || context.rootPath, provider, ...(accessOverride ? { access: accessOverride } : {}) }, target)
    useThreadStore.getState().adopt(destination)
    setResumePanel(null)
    setDraft('')
    onCreated?.(destination.thread.id)
  }

  const runDialogAction = async (run: () => Promise<unknown>): Promise<void> => {
    if (pending) return
    setPending(true); setError('')
    try { await run() } catch (cause) { setError(threadError(cause)) } finally { setPending(false) }
  }

  const starting = useRef(false)
  const start = async (useWorktree: boolean, allowDirtyBase = false): Promise<void> => {
    const text = draft.trim()
    if (!context || !api || !provider || pending || starting.current || !text || (parallel && !api.createChat)) return
    const resumeMatch = !parallel ? text.match(/^\/resume(?:\s+([\s\S]+))?$/i) : null
    if (resumeMatch) {
      if (images.length) { setImageError(t('opening.resumeImages')); return }
      const arg = resumeMatch[1]?.trim()
      if (!arg) {
        setDraft('')
        await openResumeDialog()
        return
      }
      await runDialogAction(() => runResumeCommand(`/resume ${arg}`))
      return
    }
    const dropCarried = carried()
    starting.current = true
    setPending(true); setError(''); setFailure(null)
    const worktree = useWorktree ? { ...(branch.trim() ? { branch: branch.trim() } : {}), ...(baseRef.trim() ? { baseRef: baseRef.trim() } : {}), ...(allowDirtyBase ? { allowDirtyBase } : {}) } : undefined
    let threadId: string, revision: number
    try {
      const snapshot = effectiveParentId
        ? await api.createChat!(effectiveParentId, { provider })
        : await api.create({
            projectId: context.projectId,
            rootPath: context.rootPath,
            provider,
            ...(selectedPersonalAgent?.accountId ? { accountId: selectedPersonalAgent.accountId } : {}),
            ...(accessOverride ? { access: accessOverride } : {}),
            ...(worktree ? { worktree } : {})
          })
      // Falling back to the project folder is a one-time answer; it does not change what is remembered.
      if (!parallel && useWorktree === inWorktree) writeThreadWorktreePref(context.projectId, inWorktree)
      threadId = snapshot.thread.id
      revision = snapshot.thread.configurationRevision ?? 0
      useThreadStore.getState().adopt(snapshot)
      dropCarried()
      // A selection that arrived while the conversation was being created waits in its composer.
      consumePendingNewDraft({ threadId, projectId: context.projectId, rootPath: context.rootPath })
    } catch (cause) {
      // A worktree refusal names its cause (branch exists, not a repository…); show it instead of a generic line.
      const parsed = worktree ? parseThreadWorktreeError(cause instanceof Error ? cause.message : String(cause)) : null
      if (parsed) setFailure({ code: parsed.code, detail: parsed.message })
      else setError(worktree ? (errorText(cause) ? humanizeError(cause) : t('dialogs.worktreeFailed')) : parallel && errorText(cause) ? humanizeError(cause) : t('dialogs.createFailed'))
      starting.current = false
      setPending(false)
      return
    }
    // The conversation exists now; a failed send leaves the text in its composer and explains why (OXE-407). The chosen
    // model, effort and (for parallel chats) access are set first (OXE-538), so the first answer already uses them.
    try {
      const selectedMode = selectedPersonalAgent?.mode ?? selectedWorkspaceAgent?.mode
      const configurePatch: Record<string, unknown> = {
        ...(chosenModel.model ? { model: chosenModel.model } : {}),
        ...(chosenModel.reasoningEffort ? { reasoningEffort: chosenModel.reasoningEffort } : {}),
        ...(activeCustomAgentId ? { customAgentId: activeCustomAgentId } : {}),
        ...(selectedMode ? { mode: toThreadMode(selectedMode) } : {}),
        ...(effectiveParentId && accessOverride ? { access: accessOverride } : {})
      }
      if (Object.keys(configurePatch).length > 0 && api.configure) {
        const configured = await api.configure(threadId, configurePatch, revision)
        useThreadStore.getState().adopt(configured)
      }
      const ids: string[] = []
      if (images.length) {
        if (!api.attach) throw Error(t('view.attachFailed'))
        for (const image of images) {
          const attachment = await api.attach(threadId, {
            name: image.name,
            mimeType: image.type as ThreadAttachment['mimeType'],
            data: await image.arrayBuffer()
          })
          if (!validAttachment(attachment)) throw Error(t('view.attachFailed'))
          useThreadStore.getState().addAttachment(threadId, attachment)
          ids.push(attachment.id)
        }
      }
      const attachments: [string[]] | [] = ids.length ? [ids] : []
      await api.send(threadId, text, ...attachments)
      for (const id of ids) useThreadStore.getState().removeAttachment(threadId, id)
    } catch (cause) {
      const waiting = useThreadStore.getState().drafts[threadId]
      useThreadStore.getState().setDraft(threadId, waiting ? `${text}\n\n${waiting}` : text)
      const reason = threadError(cause)
      setError(reason)
      toast({ title: reason, intent: 'warning' })
    }
    starting.current = false
    setPending(false)
    runSpatialTransition(() => onCreated?.(threadId))
  }
  const advice = failure ? threadWorktreeFailureAdvice(failure.code) : null
  const pickProject = (choice: ProjectChoice): void => { setPicked(choice.rootPath); setChosenWorktree(null); setFailure(null); setDismissedWarningKey(null) }
  const domScheme = useColorScheme()
  const storeScheme = useSettingsStore(state => state.colorScheme)
  const activeScheme = isSignatureTheme(domScheme) ? domScheme : storeScheme
  const activeIdentity = getThemeIdentity(activeScheme)
  const originPlace = i18n.language.startsWith('en') ? activeIdentity?.originEn : activeIdentity?.origin
  const [mascotSmiling, setMascotSmiling] = useState(false)
  const verseIndexRef = useRef(0)

  const handleOriginClick = (): void => {
    if (!activeIdentity) return
    const egg = activeIdentity.easterEggs[verseIndexRef.current % activeIdentity.easterEggs.length]
    verseIndexRef.current += 1
    setMascotSmiling(true)
    window.setTimeout(() => setMascotSmiling(false), 1400)
    toast({ title: `${activeIdentity.title} · ${originPlace}`, description: formatThemeEasterEgg(egg, i18n.language), intent: 'info' })
  }

  return <section className={styles.screen} aria-labelledby={titleId} data-testid="new-conversation">
    {isSignatureTheme(activeScheme) && <SergipeHorizonBackdrop scheme={activeScheme} />}
    <div className={styles.column}>
      <div className={styles.hero}>
        <div className={styles.heroTop}>
          <svg className={styles.mark} viewBox={MARK_VIEWBOX} width={20} height={20} aria-hidden="true" focusable="false"><path d={MARK_PATH} fill="currentColor" /></svg>
          {activeIdentity && (
            <Button
              variant="ghost"
              size="sm"
              data-ui="sergipe-origin-chip"
              className={styles.originChip}
              onClick={handleOriginClick}
              onMouseEnter={() => setMascotSmiling(true)}
              onMouseLeave={() => setMascotSmiling(false)}
              title={`${activeIdentity.title} · ${originPlace}`}
            >
              <SergipeMascot face={{ shape: activeIdentity.mascotShape }} size={16} state={mascotSmiling ? 'done' : 'idle'} decorative />
              <span className={styles.originPlace}>{originPlace}</span>
            </Button>
          )}
        </div>
        <h2 id={titleId} data-ui="new-conversation-title" className={styles.title}>
          {parallel
            ? t('parallel.title', { title: displayThreadTitle(parent?.title) })
            : activeAgentName
              ? t('personas.cockpitTitle', { persona: activeAgentName, folder })
              : t('opening.title', { agent, folder })}
        </h2>
      </div>
      <div className={styles.cockpit} data-ui="composer-cockpit">
        {showFolderWarning && <div className={styles.cockpitNotice}><Notice intent="warning" className={styles.collisionNotice} actions={<>
          <Button size="sm" variant="primary" disabled={pending} onClick={() => { setChosenWorktree(true); setFailure(null) }}>{t('collision.createWorktree')}</Button>
          <Button size="sm" variant="secondary" disabled={pending} onClick={() => setDismissedWarningKey(warningKey)}>{t('collision.continueHere')}</Button>
        </>}>
          {t('collision.editingFolder', { conversation: displayThreadTitle(activeWriters[0]?.title), interpolation: { escapeValue: false } })}
        </Notice></div>}
        {showParallelWarning && <div className={styles.cockpitNotice}><Notice intent="warning" className={styles.collisionNotice} actions={<>
          <Button size="sm" variant="primary" disabled={pending} onClick={openIsolated}>{t('collision.openIsolated')}</Button>
          <Button size="sm" variant="secondary" disabled={pending} onClick={() => setDismissedWarningKey(warningKey)}>{t('collision.continueHere')}</Button>
        </>}>
          {t('collision.parallelEditing')}
        </Notice></div>}
        <form data-ui="composer" className={styles.composer} aria-busy={pending} onSubmit={event => { event.preventDefault(); void start(inWorktree) }}>
          {api?.attach && <input ref={imageInput} type="file" hidden multiple accept="image/png,image/jpeg,image/webp,image/gif"
            onChange={event => { addImages(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = '' }} />}
          {images.length > 0 && <ul className={styles.images} aria-label={t('composer.attachments')}>
            {images.map((image, index) => <li key={image.name + index}>
              <span title={image.name}>{image.name}</span>
              <IconButton size="sm" label={t('composer.remove', { name: image.name })} icon={<X size={12} aria-hidden="true" />}
                disabled={pending} onClick={() => {
                  setImages(items => items.filter((_, i) => i !== index))
                  setImageError('')
                  textarea.current?.focus()
                }} />
            </li>)}
          </ul>}
          {imageError && <Notice intent="warning">{imageError}</Notice>}
          <textarea ref={textarea} aria-describedby={titleId + '-keys'} data-thread-composer="true" className={styles.message} rows={3} aria-label={t('composer.message')} placeholder={t('opening.label')} value={draft} disabled={pending} autoFocus
            onPaste={event => {
              if (!api?.attach || !event.clipboardData.files.length) return
              event.preventDefault()
              addImages(Array.from(event.clipboardData.files))
            }}
            onChange={event => { setDraft(event.target.value); if (imageError) setImageError('') }}
            onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); void start(inWorktree) } }} />
          <div className={styles.actions}>
            <div role="group" aria-label={t('opening.context')} className={styles.pickers}>
              {context && !parallel && window.oxe?.factory && <FactoryEntry workspaceId={'thread:' + context.projectId} rootPath={context.rootPath} />}
              <ProjectPicker choices={choices} selected={context} branchLabel={activeBranchLabel} disabled={pending || parallel} locked={parallel} onPick={pickProject} onAdd={onAddProject} />
              <Popover
                label={t('oxeAgents.sidebar.composerSelectLabel')}
                open={agentPopoverOpen}
                onOpenChange={setAgentPopoverOpen}
                trigger={
                  <Button
                    data-ui="persona-picker"
                    data-picker-kind="select"
                    data-testid="cockpit-persona-picker"
                    title={activeAgentName ?? t('oxeAgents.sidebar.composerSelectLabel')}
                    className={cx(styles.picker, activeAgentName ? styles.personaPicker : styles.selectPicker)}
                    disabled={pending}
                    icon={renderSelectedAgentIcon()}
                  >
                    <span>{activeAgentName ?? t('oxeAgents.sidebar.composerNoAgent')}</span>
                    <ChevronDown size={12} className={styles.chevron} aria-hidden="true" />
                  </Button>
                }
              >
                <div className={styles.agentPopover} data-testid="composer-agent-popover">
                  {activeAgentName && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className={styles.agentOption}
                      icon={<Bot size={14} aria-hidden="true" />}
                      onClick={() => applyAgentSelection(null)}
                    >
                      <span className={styles.agentOptionCopy}>
                        <strong>{t('oxeAgents.sidebar.composerNoneOption')}</strong>
                      </span>
                    </Button>
                  )}

                  <div className={styles.agentGroup}>
                    <span className={styles.agentGroupLabel}>{t('oxeAgents.sidebar.myAgents')}</span>
                    {personalAgents.length === 0 ? (
                      <p className={styles.noMatch}>{t('oxeAgents.sidebar.emptyPersonal')}</p>
                    ) : (
                      personalAgents.map(item => {
                        const id = `personal:${item.slug}`
                        const isSelected = activeCustomAgentId === id
                        return (
                          <Button
                            key={item.id}
                            variant="ghost"
                            size="sm"
                            className={styles.agentOption}
                            aria-pressed={isSelected}
                            icon={<SergipeMascot face={item.face} size={16} state="idle" decorative />}
                            onClick={() => applyAgentSelection(id, item)}
                          >
                            <span className={styles.agentOptionCopy}>
                              <strong>{item.name}</strong>
                              {item.role && <span>{item.role}</span>}
                            </span>
                            {isSelected && <Check size={14} aria-hidden="true" />}
                          </Button>
                        )
                      })
                    )}
                  </div>

                  {workspaceAgents.length > 0 && (
                    <div className={styles.agentGroup}>
                      <span className={styles.agentGroupLabel}>{t('oxeAgents.sidebar.workspaceAgents')}</span>
                      {workspaceAgents.map(item => {
                        const isSelected = activeCustomAgentId === item.id
                        return (
                          <Button
                            key={item.id}
                            variant="ghost"
                            size="sm"
                            className={styles.agentOption}
                            aria-pressed={isSelected}
                            icon={<Bot size={14} aria-hidden="true" />}
                            onClick={() => applyAgentSelection(item.id, null, item.model)}
                          >
                            <span className={styles.agentOptionCopy}>
                              <strong>{item.name}</strong>
                              {item.description && <span>{item.description}</span>}
                            </span>
                            <Badge intent="neutral">{`.${item.source}`}</Badge>
                            {isSelected && <Check size={14} aria-hidden="true" />}
                          </Button>
                        )
                      })}
                    </div>
                  )}

                  <div className={styles.agentPopoverFooter}>
                    <Button
                      variant="ghost"
                      size="sm"
                      className={styles.agentManageBtn}
                      data-testid="composer-manage-studio-btn"
                      icon={<Settings size={14} aria-hidden="true" />}
                      onClick={() => {
                        setAgentPopoverOpen(false)
                        const target = selectedPersonalAgent
                          ? ({ kind: 'personal', id: selectedPersonalAgent.id } as const)
                          : selectedWorkspaceAgent
                            ? ({ kind: 'workspace', id: selectedWorkspaceAgent.id } as const)
                            : personalAgents[0]
                              ? ({ kind: 'personal', id: personalAgents[0].id } as const)
                              : ({ kind: 'create' } as const)
                        useUIStore.getState().openAgentInStudio(target)
                      }}
                    >
                      <span>{t('oxeAgents.sidebar.manageInStudio')}</span>
                      <ArrowRight size={13} aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              </Popover>
              <Menu label={t('dialogs.agent')} items={installed.map(id => ({ label: threadAgentName(id), icon: <AgentProviderIcon provider={id} size={14} />, shortcut: id === provider ? <Check size={14} aria-hidden="true" /> : undefined, onSelect: () => { manualProviderOverrideRef.current = true; setChosenAgent(id) } }))}
                trigger={<Button data-ui="context-picker" data-picker-kind="select" className={cx(styles.picker, styles.selectPicker)} disabled={pending || !provider} icon={provider && <AgentProviderIcon provider={provider} size={14} />}>
                  <span>{provider ? agent : t('opening.noAgent')}</span>
                  <ChevronDown size={12} className={styles.chevron} aria-hidden="true" />
                </Button>} />
              <div className={styles.scope}>
                {parallel
                  ? <span data-ui="context-picker" data-picker-kind="status" className={cx(styles.picker, styles.statusTag)} data-locked="true"><GitBranch size={14} aria-hidden="true" />{t('parallel.locked')}</span>
                  : <Button data-ui="context-picker" data-picker-kind="toggle" variant="ghost" className={cx(styles.picker, styles.togglePicker)} role="switch" aria-checked={inWorktree} aria-label={t('dialogs.inWorktree')} disabled={pending}
                    icon={<GitBranch size={14} aria-hidden="true" />} onClick={() => { setChosenWorktree(!inWorktree); setFailure(null) }}>
                    <span>{t('dialogs.inWorktreeShort')}</span>
                    <span className={styles.toggleTrack} aria-hidden="true"><span className={styles.toggleThumb} /></span>
                  </Button>}
                <Menu label={t('config.permissions')} items={[
                  ...(effectiveAccess === 'unreadable' && api?.newConversationAccess
                    ? [{ label: t('common.tryAgain'), onSelect: retryAccess }, { type: 'separator' as const }] : []),
                  { type: 'radio' as const, value: effectiveAccess && effectiveAccess !== 'unreadable' ? effectiveAccess : '', onValueChange: value => setChosenAccess(value as Access), options: THREAD_ACCESS_LEVELS.map(level => ({ value: level, label: t(`opening.access.${level}`) })) }]}
                  trigger={<Button data-ui="context-picker" data-picker-kind="select" className={cx(styles.picker, styles.selectPicker)} data-access={effectiveAccess ?? undefined} aria-busy={effectiveAccess === null} disabled={pending} icon={<Shield size={14} aria-hidden="true" />}>
                    <span>{effectiveAccess === 'unreadable' ? t('opening.accessUnreadable') : effectiveAccess && t(`opening.access.${effectiveAccess}`)}</span>
                    <ChevronDown size={12} className={styles.chevron} aria-hidden="true" />
                  </Button>} />
              </div>
            </div>
            <span className={styles.trailing}>
              {api?.attach && <IconButton size="sm" label={t('composer.attach')} title={t('composer.attach')}
                icon={<Paperclip size={15} aria-hidden="true" />} disabled={pending || images.length >= 8}
                onClick={() => imageInput.current?.click()} />}
              {!parallel && <Button variant="ghost" size="sm" data-ui="new-conversation-resume" disabled={pending || images.length > 0 || !context || !provider} icon={<History size={14} aria-hidden="true" />} title={t('conversationActions.resume')} onClick={() => void openResumeDialog()}><span className="sr-only">{t('queue.resume')}</span></Button>}
              <NewConversationModelPicker provider={provider} installedProviders={installed} onProviderChange={id => { manualProviderOverrideRef.current = true; setChosenAgent(id) }} sourceId={modelSource} rootPath={targetFolder || context?.rootPath || rootPath} value={chosenModel} disabled={pending} onChange={value => { manualModelOverrideRef.current = true; setModelChoice({ key: modelKey, value }) }} />
              <IconButton type="submit" variant="primary" className={styles.sendButton} label={t('composer.send')} title={t('composer.sendTitle', { key: t('opening.keyEnter') })} icon={<ArrowUp size={16} aria-hidden="true" />} disabled={pending || !draft.trim() || !context || !api || !provider || (parallel && !api.createChat)} />
            </span>
          </div>
            <span id={titleId + '-keys'} className={styles.composerHint} data-ui="composer-hint">
              <span className={styles.hintItem}><Kbd>{t('opening.keyEnter')}</Kbd><span>{t('opening.hintSend')}</span></span>
              <span className={styles.hintSeparator} aria-hidden="true">·</span>
              <span className={styles.hintItem}><Kbd>{t('opening.keyShiftEnter')}</Kbd><span>{t('opening.hintNewLine')}</span></span>
            </span>
        </form>
        {parallel && <div className={styles.cockpitNotice}><Notice intent="info">{t('parallel.notice')}</Notice></div>}
        {!parallel && !context && onAddProject && <div className={cx(styles.unregistered, styles.cockpitNotice)}>
          {rootPath && <code>{rootPath}</code>}
          <Button icon={<FolderPlus size={14} aria-hidden="true" />} onClick={onAddProject}>{t('dialogs.add')}</Button>
        </div>}
        {inWorktree && <div className={styles.worktree}>
          <p className={styles.hint}>{t('dialogs.inWorktreeHint')}</p>
          <div className={styles.fields}>
            <TextField label={t('dialogs.branch')} mono value={branch} placeholder={t('dialogs.branchPlaceholder')} onChange={event => setBranch(event.target.value)} disabled={pending} />
            <TextField label={t('dialogs.startFrom')} mono value={baseRef} placeholder={t('dialogs.startFromPlaceholder')} onChange={event => setBaseRef(event.target.value)} disabled={pending} />
          </div>
        </div>}
        {error && <div className={styles.cockpitNotice}><ErrorState compact title={error} /></div>}
        {failure && advice && <div className={styles.cockpitNotice}><Notice intent={advice.canContinue ? 'warning' : 'danger'}
          title={t(`dialogs.worktreeError.${failure.code}`, { branch: branch.trim(), base: baseRef.trim(), detail: failure.detail })}
          actions={<>
            {advice.canContinue && <Button size="sm" disabled={pending} onClick={() => void start(true, true)}>{t('dialogs.worktreeContinue')}</Button>}
            <Button size="sm" disabled={pending} onClick={() => void start(false)}>{t('dialogs.worktreeUseProject')}</Button>
          </>}>
          {t(`dialogs.worktreeAdvice.${failure.code}`)}
        </Notice></div>}
      </div>
      {resumePanel && <Suspense fallback={null}>
        <ThreadCommandDialog panel={resumePanel} snapshot={syntheticSnapshot} pending={pending} error={error} onClose={() => setResumePanel(null)} onError={setError} action={runDialogAction} runCommand={runResumeCommand} />
      </Suspense>}
      <div className={styles.starters} role="group" aria-label={t('opening.starters')}>
        {threadStarters().map(starter => {
          const StarterIcon = STARTER_ICONS[starter.id]
          return (
            <Button key={starter.id} data-ui="starter" variant="ghost" className={styles.starter} title={starter.prompt} aria-description={starter.prompt} disabled={pending}
              onClick={() => { setDraft(starter.prompt); requestAnimationFrame(() => textarea.current?.focus()) }}>
              <span className={styles.starterIcon} aria-hidden="true"><StarterIcon size={14} /></span>
              <span className={styles.starterCopy}>
                <strong>{starter.label}</strong>
              </span>
            </Button>
          )
        })}
      </div>
    </div>
  </section>
}
