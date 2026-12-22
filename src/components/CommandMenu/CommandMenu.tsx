import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { FileText, FolderGit2, Bot } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Workspace, WorkspacePane } from '../../../shared/types/workspace'
import type { SearchResult } from '../../../shared/types/search'
import type { CommandPaletteAction } from '../../utils/commandRegistry'
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, commandStyles } from '../../ui/CommandPalette'
import { useEditorStore } from '../../store/editor.store'
import { useWorkspaceStore } from '../../store/workspace.store'
import { useCommandHistoryStore } from '../../store/command-history.store'
import { fuzzyScore, rankBy, rankText, topRankedPaths } from '../../utils/fuzzy'
import { KEYBINDINGS, chordsFor, type KeybindingId } from '../../keyboard/keybindings'
import { KeyChord } from '../Keyboard/KeyChord'
import { commandCategoryLabel } from '../../commands/commandText'
import { goToPane, goToWorkspace } from '../../commands/goTo'
import { getCachedFileList, listFilesCached } from './fileListCache'

interface CommandMenuProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspace: Workspace | null
  /** The full command registry (shared with the legacy palette) — cmd-J is now
   *  the unified surface for commands + file name + file content search. */
  actions: CommandPaletteAction[]
  /** All open workspaces/worktrees, for jump-to. */
  workspaces: Workspace[]
  onSelectWorkspace: (id: string) => void
  /** Focus a pane (agent/terminal) in the active workspace. */
  onSelectPane: (paneId: string) => void
}

const MATCHES_PER_FILE = 4
const MAX_NAME_MATCHES = 15
// CSS cuts the line to the row; this keeps a minified line from squeezing the path out of it.
const MAX_SNIPPET_CHARS = 120

const KEYBINDING_IDS = new Set<string>(KEYBINDINGS.map(binding => binding.id))
/** A command's shortcut: a registry id (with the user's override) or a literal chord. */
function commandChord(shortcut: string | undefined): string | undefined {
  if (!shortcut) return undefined
  return KEYBINDING_IDS.has(shortcut) ? chordsFor(shortcut as KeybindingId)[0] : shortcut
}

const actionScore = (action: CommandPaletteAction, q: string): number =>
  rankText(action.title, `${action.subtitle ?? ''} ${(action.keywords ?? []).join(' ')} ${action.category ?? ''}`, q)

/**
 * cmd-J unified command palette (Wave 1 · #8 Native Search seed). Runs quick
 * actions and searches file contents through the existing ripgrep backend
 * (window.oxe.search). Built on the shadcn/cmdk `command` primitive (F1).
 */
export function CommandMenu({
  open,
  onOpenChange,
  workspace,
  actions,
  workspaces,
  onSelectWorkspace,
  onSelectPane
}: CommandMenuProps): ReactElement {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  // The last content search that answered, and for which workspace and query (OXE-300: the loading state and the
  // results are derived from it, so no effect resets them synchronously).
  const [searched, setSearched] = useState<{ scope: string; key: string; results: SearchResult | null } | null>(null)
  // The file list fetched for a root; the shared cache answers first (OXE-41).
  const [fetched, setFetched] = useState<{ rootPath: string; files: string[] } | null>(null)

  // OXE-300: each opening starts from an empty query with no results, reset on the transition itself (during render,
  // React's documented way to adjust state to a prop) instead of in an effect after the first render.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    setSearched(null)
    setFetched(null)
    if (open) setQuery('')
  }

  const rootPath = workspace?.rootPath
  const cachedFiles = open && rootPath ? getCachedFileList(rootPath)?.files : undefined
  // Never another root's files: a list fetched for a previous workspace is ignored.
  const fileList = !rootPath ? [] : cachedFiles ?? (fetched?.rootPath === rootPath ? fetched.files : [])

  useEffect(() => {
    if (!open || !workspace) return
    const { id: workspaceId, rootPath } = workspace
    const cached = getCachedFileList(rootPath)
    if (cached?.fresh) return
    // Cold miss or stale entry: fetch (or revalidate in background) the tracked file list.
    let active = true
    void listFilesCached({ workspaceId, rootPath }).then(files => {
      if (active && (files || !cached)) setFetched({ rootPath, files: files ?? [] })
    }).catch(() => {
      if (active && !cached) setFetched({ rootPath, files: [] })
    })
    return () => { active = false }
  }, [open, workspace])

  const searchQuery = query.trim()
  const workspaceId = workspace?.id
  const scope = JSON.stringify([workspaceId, rootPath])
  const searchKey = open && searchQuery && workspace ? JSON.stringify([scope, searchQuery]) : null
  // Never present a previous checkout's results while the next query is pending.
  const results = searchKey && searched?.scope === scope ? searched.results : null
  const loading = searchKey !== null && searched?.key !== searchKey

  // Coalesce superseded intents. A slow search gets one overlapping successor so
  // the CLI fallback can supersede its child. IPC cancellation is process-wide.
  const lane = useRef<{ running: number; pending?: () => void }>({ running: 0 })
  useEffect(() => {
    if (!searchKey || !workspaceId || !rootPath) return
    const queue = lane.current
    let active = true
    let slowTimer: number | undefined
    const run = async () => {
      window.clearTimeout(slowTimer)
      queue.running++
      try {
        const r = await window.oxe.search.run({ workspaceId, rootPath, query: searchQuery })
        if (active) setSearched({ scope, key: searchKey, results: r && Array.isArray(r.files) ? r : null })
      } catch {
        if (active) setSearched(previous => ({ scope, key: searchKey, results: previous?.scope === scope ? previous.results : null }))
      } finally {
        queue.running--
        const next = queue.pending
        queue.pending = undefined
        next?.()
      }
    }
    const handle = window.setTimeout(() => {
      if (!queue.running) return void run()
      queue.pending = run
      if (queue.running === 1) {
        slowTimer = window.setTimeout(() => {
          if (queue.pending !== run) return
          queue.pending = undefined
          void run()
        }, 300)
      }
    }, 200)
    return () => {
      active = false
      window.clearTimeout(handle)
      window.clearTimeout(slowTimer)
      if (queue.pending === run) queue.pending = undefined
    }
  }, [scope, searchKey, searchQuery, workspaceId, rootPath])

  const close = useCallback(() => onOpenChange(false), [onOpenChange])

  const openFile = useCallback(
    (path: string, line?: number) => {
      if (!workspace) return
      void useEditorStore
        .getState()
        .openFile({ workspaceId: workspace.id, rootPath: workspace.rootPath, relativePath: path, line })
      void useWorkspaceStore.getState().updateEditorState({ workspaceId: workspace.id, editorVisible: true })
      close()
    },
    [workspace, close]
  )

  const runAction = useCallback(
    (fn: () => void) => {
      fn()
      close()
    },
    [close]
  )
  const recentIds = useCommandHistoryStore(state => state.recent)
  const runCommand = useCallback(
    (action: CommandPaletteAction) => {
      useCommandHistoryStore.getState().record(action.id)
      runAction(action.run)
    },
    [runAction]
  )

  const q = query.trim().toLowerCase()
  // One ranker for every group: best match first, groups ordered by their best match.
  // "Go to": workspaces, then the panes of the active one; the full path stays searchable.
  const matchedWorkspaces = rankBy(workspaces, q, (w) => { const text = goToWorkspace(w); return rankText(text.label, `${text.name} ${w.rootPath}`, q) })
  const panes = workspace?.panes ?? []
  const matchedPanes = rankBy(panes, q, (p) => { const text = goToPane(p, panes); return rankText(text.label, `${text.name} ${p.agentName ?? ''}`, q) })
  const enabled = actions.filter((a) => !a.disabled)
  const matchedActions = rankBy(enabled, q, (a) => actionScore(a, q))
  const actionGroups = new Map<string, CommandPaletteAction[]>()
  for (const a of matchedActions) {
    const key = a.category ?? 'General'
    const arr = actionGroups.get(key) ?? []
    arr.push(a)
    actionGroups.set(key, arr)
  }
  const byId = new Map(enabled.map((a) => [a.id, a]))
  const recentActions = q ? [] : recentIds.flatMap((id) => byId.get(id) ?? [])

  const files = results?.files ?? []
  const nameMatches = q
    ? topRankedPaths(fileList, MAX_NAME_MATCHES, path => {
        const score = fuzzyScore(path, q)
        return score > 0 ? 1 / score : -1
      })
    : []

  const splitPath = (p: string): { name: string; dir: string } => {
    const i = p.lastIndexOf('/')
    return { name: i >= 0 ? p.slice(i + 1) : p, dir: i >= 0 ? p.slice(0, i) : '' }
  }

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      shouldFilter={false}
      title={t('commands.menu.title')}
      description={t('commands.menu.description')}
    >
      <CommandInput value={query} onValueChange={setQuery} placeholder={t('commands.menu.placeholder')} />
      <CommandList>
        {recentActions.length > 0 ? (
          <CommandGroup heading={t('commands.menu.recent')}>
            {recentActions.map((a) => <ActionItem key={`recent-${a.id}`} action={a} value={`recent-${a.id}`} onSelect={runCommand} />)}
          </CommandGroup>
        ) : null}

        {matchedWorkspaces.length + matchedPanes.length > 0 ? (
          <CommandGroup heading={commandCategoryLabel('Go to')}>
            {matchedWorkspaces.map((w) => {
              const text = goToWorkspace(w)
              return (
                <CommandItem key={`ws-${w.id}`} value={`ws-${w.id}`} title={text.path} onSelect={() => runAction(() => onSelectWorkspace(w.id))}>
                  <FolderGit2 />
                  <span className={commandStyles.label}>{text.label}</span>
                  <span className={commandStyles.detail}>{text.detail}</span>
                </CommandItem>
              )
            })}
            {matchedPanes.map((p) => {
              const text = goToPane(p, panes)
              return (
                <CommandItem key={`pane-${p.id}`} value={`pane-${p.id}`} onSelect={() => runAction(() => onSelectPane(p.id))}>
                  <Bot />
                  <span className={commandStyles.label}>{text.label}</span>
                  {text.detail ? <span className={commandStyles.detail}>{text.detail}</span> : null}
                </CommandItem>
              )
            })}
          </CommandGroup>
        ) : null}

        {[...actionGroups].map(([category, items]) => (
          <CommandGroup key={category} heading={commandCategoryLabel(category)}>
            {items.map((a) => <ActionItem key={a.id} action={a} value={`cmd-${a.id}`} onSelect={runCommand} />)}
          </CommandGroup>
        ))}

        {q && nameMatches.length > 0 ? (
          <CommandGroup heading={t('commands.menu.files')}>
            {nameMatches.map((p) => {
              const { name, dir } = splitPath(p)
              return (
                <CommandItem key={`name-${p}`} value={`name-${p}`} onSelect={() => openFile(p)}>
                  <FileText />
                  <span className={commandStyles.label}>{name}</span>
                  {dir ? <span className={commandStyles.detail}>{dir}</span> : null}
                </CommandItem>
              )
            })}
          </CommandGroup>
        ) : null}

        {q ? (
          <CommandGroup heading={loading ? t('commands.menu.searching') : t('commands.menu.contents', { count: results?.totalMatches ?? 0 })}>
            {files.flatMap((f) =>
              f.matches.slice(0, MATCHES_PER_FILE).map((m, i) => (
                <CommandItem
                  key={`${f.path}-${m.lineNumber}-${i}`}
                  value={`content-${f.path}-${m.lineNumber}-${i}`}
                  onSelect={() => openFile(f.path, m.lineNumber)}
                >
                  <FileText />
                  <span className={commandStyles.truncate}>{f.path}</span>
                  <span className={commandStyles.detail}>{m.line?.trim().slice(0, MAX_SNIPPET_CHARS)}</span>
                  <span className={commandStyles.trailing}>:{m.lineNumber}</span>
                </CommandItem>
              ))
            )}
          </CommandGroup>
        ) : null}

        {q &&
        !loading &&
        matchedWorkspaces.length === 0 &&
        matchedPanes.length === 0 &&
        matchedActions.length === 0 &&
        nameMatches.length === 0 &&
        files.length === 0 ? (
          <CommandEmpty>{t('commands.menu.empty')}</CommandEmpty>
        ) : null}
      </CommandList>
    </CommandDialog>
  )
}

function ActionItem({ action, value, onSelect }: { action: CommandPaletteAction; value: string; onSelect: (action: CommandPaletteAction) => void }): ReactElement {
  const Icon = action.icon
  const chord = commandChord(action.shortcut)
  return (
    <CommandItem value={value} onSelect={() => onSelect(action)}>
      {Icon ? <Icon /> : null}
      <span className={commandStyles.label}>{action.title}</span>
      {action.subtitle ? <span className={commandStyles.detail}>{action.subtitle}</span> : null}
      {chord ? <span className={commandStyles.trailing}><KeyChord chord={chord} /></span> : null}
    </CommandItem>
  )
}
