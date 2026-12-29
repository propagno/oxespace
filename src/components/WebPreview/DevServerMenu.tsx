import { Server } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { detectDevServers, launchAutoVerify, packageManagerFor, urlFromOutput, type DevServerConfig } from '../../../shared/dev-server'
import { selectJobs, useBackgroundStore } from '../../store/background.store'
import { isSameRootPath } from '../../../shared/utils/path'
import { useSessionRevision } from './useSessionRevision'
import { IconButton, Menu, type MenuEntry } from '../../ui'
import { humanizeError } from '../../utils/humanizeError'
import { runInThreadShell, stopThreadShell, threadShellPane, THREAD_SHELL_SLOTS } from '../../lib/threadShell'

interface Project { id: string; rootPath: string }

/** The label of the background job of a dev server: how the Browser finds the job it started, also after a reload. */
export const devServerJobLabel = (config: Pick<DevServerConfig, 'name'>): string => `dev server: ${config.name}`

/**
 * In a conversation the server runs in a terminal of the conversation's project (background jobs belong to OxeCode
 * workspaces): the last of the eight a conversation has, so the person finds it in the Terminal tab.
 */
const THREAD_DEV_SLOT = THREAD_SHELL_SLOTS
const threadDevPane = (threadId: string): string => threadShellPane(threadId, THREAD_DEV_SLOT)
/** The server a conversation's terminal is running, and what it printed. Kept while the app runs: the panel closes and reopens. */
interface ThreadRun { owner: string; configId: string; output: string; startedAt: number }
const threadRuns = new Map<string, ThreadRun>()
/** Restarting the terminal ends the shell that was there: that end, arriving late, is not the end of the server just started. */
const RESTART_GRACE_MS = 2000
const MAX_OUTPUT = 20_000
/** Job IDs change on restart. Never reuse a previous process's address by script name. */
const jobUrls = new Map<string, string>()
const NO_SERVERS: DevServerConfig[] = []

const DEV_SERVER_CONFIG_PATHS = ['.claude/launch.json', 'package.json'] as const

const joinPath = (root: string, relative: string): string => `${root.replace(/[\\/]+$/, '')}${root.includes('\\') ? '\\' : '/'}${root.includes('\\') ? relative.replace(/\//g, '\\') : relative}`

async function readDevServerConfigs(project: Project): Promise<[string | null, string | null]> {
  const fsApi = window.oxe?.fs
  if (!fsApi || typeof fsApi.readFile !== 'function') return [null, null]
  const readOptional = (relativePath: string): Promise<string | null> =>
    fsApi.readFile({ workspaceId: project.id, rootPath: project.rootPath, relativePath }).then(file => file.content, () => null)
  let shouldRead: [boolean, boolean] = [true, true]
  if (typeof fsApi.probePaths === 'function') {
    try {
      const kinds = await fsApi.probePaths({
        workspaceId: project.id,
        rootPath: project.rootPath,
        relativePaths: [...DEV_SERVER_CONFIG_PATHS]
      })
      if (Array.isArray(kinds) && kinds.length === DEV_SERVER_CONFIG_PATHS.length) {
        shouldRead = [kinds[0] === 'file', kinds[1] === 'file']
      }
    } catch {
      return [null, null]
    }
  }
  return Promise.all([
    shouldRead[0] ? readOptional(DEV_SERVER_CONFIG_PATHS[0]) : Promise.resolve(null),
    shouldRead[1] ? readOptional(DEV_SERVER_CONFIG_PATHS[1]) : Promise.resolve(null)
  ])
}

export interface DevServers {
  servers: DevServerConfig[]
  /** `autoVerify` of `.claude/launch.json`; null when the project has no launch file. */
  autoVerify: boolean | null
  isRunning: (config: DevServerConfig) => boolean
  /** Where the server answers: the address it printed when it was started from here, else the expected one. */
  urlOf: (config: DevServerConfig) => string
  /** The server just started from here, until its page is shown: the address it printed, when it printed one. */
  starting: { name: string; url: string; since: number; printedUrl: string | null } | null
  /** The page of the started server is on screen (or was given up on): nothing more to wait for. */
  settle: () => void
  /** False for a server the person runs themselves (a launch entry with only an address): there is nothing to start. */
  start: (config: DevServerConfig) => Promise<boolean>
  stop: (config: DevServerConfig) => Promise<void>
  refresh: () => void
}

/**
 * What the project can run to put its page up, read from `.claude/launch.json` and `package.json`, and the running of
 * it: a background job in OxeCode, a terminal of the project in a conversation.
 */
export function useDevServers(project: Project, threadId?: string): DevServers {
  const owner = JSON.stringify([project.id, project.rootPath, threadId])
  const [discovery, setDiscovery] = useState<{ owner: string; servers: DevServerConfig[]; autoVerify: boolean | null }>()
  const [stamp, setStamp] = useState(0)
  const context = useMemo(() => ({ owner }), [owner])
  const beginLaunch = useSessionRevision()
  useEffect(() => () => { beginLaunch() }, [context, beginLaunch])
  const [pending, setStarted] = useState<{ context: typeof context; config: DevServerConfig; since: number; jobId?: string; run?: ThreadRun } | null>(null)
  const [, setTick] = useState(0)
  const jobs = useBackgroundStore(selectJobs(project.id))
  const findJob = useCallback((config: DevServerConfig) => {
    const cwd = config.cwd ? joinPath(project.rootPath, config.cwd) : project.rootPath
    return jobs.find(job => job.workspaceId === project.id && job.label === devServerJobLabel(config) &&
      job.command === config.command && (job.status === 'running' || job.status === 'pending') &&
      isSameRootPath(job.cwd, cwd, window.oxe.app?.platform ?? 'linux'))
  }, [jobs, project.id, project.rootPath])
  const run = threadId ? threadRuns.get(threadId) : undefined
  const started = pending?.context === context && (threadId
    ? !!run && pending.run === run
    : !!pending.jobId && findJob(pending.config)?.id === pending.jobId) ? pending : null
  const jobOutput = useBackgroundStore(state => started?.jobId ? state.outputByJob[started.jobId] : undefined)
  useEffect(() => {
    let cancelled = false
    if (!project.rootPath) return
    const listFiles = typeof window.oxe?.fs?.listTree === 'function'
      ? window.oxe.fs.listTree({ workspaceId: project.id, rootPath: project.rootPath }).then(nodes => nodes.filter(node => node.type !== 'directory').map(node => node.name), () => [] as string[])
      : Promise.resolve([] as string[])
    void Promise.all([
      readDevServerConfigs(project),
      listFiles
    ]).then(([[launchJson, packageJson], files]) => {
      if (cancelled) return
      setDiscovery({ owner, servers: detectDevServers({ launchJson, packageJson, packageManager: packageManagerFor(files) }),
        autoVerify: launchAutoVerify(launchJson) })
    })
    if (!threadId) void useBackgroundStore.getState().loadJobs(project.id)
    return () => { cancelled = true }
    // `stamp` asks for a fresh read: the files may have been written since (an agent adds a launch file).
  }, [project.id, project.rootPath, threadId, stamp, owner]) // eslint-disable-line react-hooks/exhaustive-deps

  // The conversation's dev terminal: what it prints is kept for the address, and its end clears the run.
  useEffect(() => {
    if (!threadId) return
    const paneId = threadDevPane(threadId)
    const offData = window.oxe.terminal.onData(paneId, event => {
      const run = threadRuns.get(threadId)
      if (!run || run.owner !== owner || run.output.length >= MAX_OUTPUT) return
      run.output = (run.output + event.data).slice(0, MAX_OUTPUT)
      setTick(value => value + 1)
    })
    const offExit = window.oxe.terminal.onExit(paneId, () => {
      const current = threadRuns.get(threadId)
      if (!current || current.owner !== owner || Date.now() - current.startedAt < RESTART_GRACE_MS) return
      threadRuns.delete(threadId)
      setTick(value => value + 1)
    })
    return () => { offData(); offExit() }
  }, [threadId, owner])

  const isRunning = useCallback((config: DevServerConfig): boolean => threadId
    ? run?.owner === owner && run.configId === config.id
    : !!findJob(config), [run, owner, findJob, threadId])
  const start = useCallback(async (config: DevServerConfig): Promise<boolean> => {
    if (!config.command) return false
    const isCurrent = beginLaunch()
    if (threadId) {
      const launch = { owner, configId: config.id, output: '', startedAt: Date.now() }
      threadRuns.set(threadId, launch)
      // Typed into a terminal of the conversation's project, as the person would: it runs in the project's folder.
      try {
        await runInThreadShell({ threadId, workspaceId: project.id, slot: THREAD_DEV_SLOT, command: config.command, cwd: config.cwd, rootPath: project.rootPath, restart: true })
      } catch (error) {
        if (threadRuns.get(threadId) === launch) { threadRuns.delete(threadId); setTick(value => value + 1) }
        throw error
      }
      if (isCurrent() && threadRuns.get(threadId) === launch) setStarted({ context, config, since: Date.now(), run: launch })
      return true
    }
    const job = await useBackgroundStore.getState().startJob({ workspaceId: project.id, workspaceRootPath: project.rootPath, command: config.command, label: devServerJobLabel(config), paneRootPath: config.cwd ? joinPath(project.rootPath, config.cwd) : null, confirmed: true })
    if (isCurrent()) setStarted({ context, config, since: Date.now(), jobId: job.id })
    return true
  }, [project.id, project.rootPath, threadId, owner, context, beginLaunch])
  const stop = useCallback(async (config: DevServerConfig): Promise<void> => {
    if (threadId) {
      if (!run || threadRuns.get(threadId) !== run || run.owner !== owner || run.configId !== config.id) return
      threadRuns.delete(threadId)
      setTick(value => value + 1)
      await stopThreadShell(threadId, THREAD_DEV_SLOT)
      return
    }
    const job = findJob(config)
    if (job) await useBackgroundStore.getState().stopJob(job.id)
  }, [findJob, threadId, run, owner])
  const refresh = useCallback(() => setStamp(value => value + 1), [])
  const settle = useCallback(() => setStarted(null), [])

  const output = run?.owner === owner ? run.output : ''
  const threadUrl = useMemo(() => output ? urlFromOutput(output) : null, [output])
  const printedUrl = useMemo(() => threadId ? threadUrl : jobOutput ? urlFromOutput(jobOutput.join('\n')) : null, [threadId, threadUrl, jobOutput])
  const starting = useMemo(() => started ? { name: started.config.name, url: started.config.url, since: started.since, printedUrl } : null, [started, printedUrl])
  const jobId = started?.jobId
  useEffect(() => {
    if (!jobId || !printedUrl) return
    jobUrls.set(jobId, printedUrl)
    if (jobUrls.size > 128) jobUrls.delete(jobUrls.keys().next().value!)
  }, [jobId, printedUrl])
  const urlOf = useCallback((config: DevServerConfig): string => {
    if (threadId) return run?.configId === config.id && threadUrl ? threadUrl : config.url
    const id = findJob(config)?.id
    return id && id === jobId && printedUrl ? printedUrl : (id && jobUrls.get(id)) || config.url
  }, [threadId, run, threadUrl, findJob, jobId, printedUrl])
  const shownServers = discovery?.owner === owner ? discovery.servers : NO_SERVERS
  const shownAutoVerify = discovery?.owner === owner ? discovery.autoVerify : null
  return useMemo(() => ({ servers: shownServers, autoVerify: shownAutoVerify, isRunning, urlOf, starting, settle, start, stop, refresh }), [shownServers, shownAutoVerify, isRunning, urlOf, starting, settle, start, stop, refresh])
}

interface DevServerMenuProps {
  dev: DevServers
  /** Starts the server and shows its page when it is up. */
  onStart: (config: DevServerConfig) => void
  onOpen: (url: string, fromDevServer?: boolean) => void
  onNotice: (text: string) => void
}

/** Builds the dropdown entries for the project's dev servers (shared between inline DevServerMenu and narrow overflow menu). */
export function buildDevServerMenuItems(
  dev: DevServers,
  onStart: (config: DevServerConfig) => void,
  onOpen: (url: string, fromDevServer?: boolean) => void,
  onNotice: (text: string) => void,
  t: TFunction<'code'>
): MenuEntry[] {
  return dev.servers.length === 0
    ? [{ type: 'label', label: t('preview.devServer.none') }]
    : dev.servers.flatMap((config, index): MenuEntry[] => {
      const up = dev.isRunning(config)
      const entries: MenuEntry[] = index > 0 ? [{ type: 'separator' }] : []
      if (config.command) entries.push(up
        ? { label: t('preview.devServer.stop', { name: config.name }), hint: config.command, onSelect: () => { void dev.stop(config).catch(error => onNotice(humanizeError(error, t('preview.devServer.stopFailed', { name: config.name })))) } }
        : { label: t('preview.devServer.start', { name: config.name }), hint: config.cwd ? t('preview.devServer.commandIn', { command: config.command, folder: config.cwd }) : config.command, onSelect: () => onStart(config) })
      if (up || !config.command) {
        const url = dev.urlOf(config)
        entries.push({ label: t('preview.devServer.open', { url }), onSelect: () => onOpen(url, up && url !== config.url) })
      }
      return entries
    })
}

/** The Browser's "Dev servers" menu: each server of the project with its command, to start, stop or open. */
export function DevServerMenu({ dev, onNotice, onOpen, onStart }: DevServerMenuProps): ReactElement {
  const { t } = useTranslation('code')
  const running = dev.servers.filter(config => dev.isRunning(config)).length
  const items = buildDevServerMenuItems(dev, onStart, onOpen, onNotice, t)
  const label = running > 0 ? t('preview.devServer.labelRunning', { count: running }) : t('preview.devServer.label')
  return (
    <Menu
      label={t('preview.devServer.label')}
      align="end"
      trigger={
        <IconButton
          size="sm"
          className="web-preview-dev-server"
          label={label}
          title={label}
          icon={<Server size={14} aria-hidden="true" />}
          data-testid="dev-server-menu"
          data-running={running > 0 ? 'true' : undefined}
          onPointerDown={dev.refresh}
        />
      }
      items={items}
    />
  )
}
