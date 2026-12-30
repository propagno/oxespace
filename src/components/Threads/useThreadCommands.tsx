import { lazy, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { threadAgentName } from '../../../shared/threadProviders'
import { Command, RefreshCw, Slash } from 'lucide-react'
import type { ThreadCommand, ThreadCommandCatalog, ThreadProvider, ThreadSnapshot } from '../../../shared/types/thread'
import { CODEX_THREAD_COMMANDS, NATIVE_CLI_COMMANDS } from '../../../shared/threadCommands'
import { hasDesktopCommand } from '../../../shared/threadDesktopCommands'
import { Button, EmptyState, ErrorState, IconButton, LoadingState, Spinner } from '../../ui'
import { useTranslation } from 'react-i18next'
import { useThreadStore } from '../../store/thread.store'
import { useThreadPrefs } from '../../store/thread-prefs.store'
import { isSendKey, sendKeyEvent } from './sendKey'
import { i18n } from '../../i18n'
import { cacheBudget, onMemoryPressure } from '../../lib/memoryPressure'

const ThreadCommandTerminal = lazy(() => import('./ThreadCommandTerminal'))

function unavailable(command: ThreadCommand): boolean {
  return command.execution === 'unavailable' || command.execution === 'cli'
}

// The catalog also marks policy-blocked skills unavailable. Only native provider operations
// have a terminal alternative. Never infer one from an arbitrary slash token or error text.
function terminalCommand(command: ThreadCommand, provider: ThreadProvider): boolean {
  return unavailable(command) && command.source === provider &&
    (hasDesktopCommand(provider, command.name) || NATIVE_CLI_COMMANDS[provider].some(native => native.name === command.name))
}

// Commands participate in routing typed /commands even with the menu closed.
// Keep the first read eager, then reuse a small result only on rapid revisits.
const recent = new Map<string, { at: number; catalog: ThreadCommandCatalog; source: unknown }>()
onMemoryPressure(() => recent.clear())

const LOCAL_NAMES = ['new', 'stop', 'accounts', 'help', 'btw'] as const
const localNames = new Set<string>(LOCAL_NAMES)
const localCommands = (): ThreadCommand[] => LOCAL_NAMES.map(name => ({
  name,
  description: i18n.t(`thread:commands.local.${name}`),
  ...(name === 'btw' ? { argumentHint: i18n.t('thread:commands.local.btwHint') } : {}),
  source: 'oxe'
}))

/**
 * A command's description in the interface language when the app knows it (the built-in lists of
 * shared/threadCommands.ts); a description the provider reported stays as the provider wrote it.
 */
export function describeThreadCommand(command: ThreadCommand, provider: ThreadProvider): string {
  const key = `thread:commands.${provider}.${command.name}`, own = `thread:commands.desktop.${command.name}`
  // A command OXESpace itself carries out is described by what it does here, not by the provider.
  if (command.execution === 'desktop') {
    if (i18n.exists(key)) return i18n.t(key as 'thread:commands.codex.model')
    if (i18n.exists(own)) return i18n.t(own as 'thread:commands.desktop.help')
    return command.description
  }
  const builtIn = [...NATIVE_CLI_COMMANDS[provider], ...(provider === 'codex' ? CODEX_THREAD_COMMANDS : [])].find(item => item.name === command.name)
  return builtIn?.description === command.description && i18n.exists(key) ? i18n.t(key as 'thread:commands.codex.model') : command.description
}

export function useThreadCommands({ snapshot, draft, textarea, pending, run, onNewThread, onAccounts, onRunCommand, onSideChat, onError }: {
  snapshot: ThreadSnapshot | null; draft: string; textarea: RefObject<HTMLTextAreaElement | null>; pending: boolean
  run: (action: () => Promise<unknown>) => Promise<void>
  onNewThread?: () => void; onAccounts?: () => void
  /** Runs a desktop command now, the way sending it would (ThreadView's runCommand). */
  onRunCommand?: (text: string) => void
  /** Opens the read-only Side Chat drawer and optionally asks `question` right away (`/btw`). */
  onSideChat?: (question?: string) => void
  onError: (message: string) => void
}) {
  const { t } = useTranslation('thread')
  const [catalog, setCatalog] = useState<ThreadCommandCatalog>({ commands: [] })
  const [loading, setLoading] = useState(false)
  const [catalogRevision, setCatalogRevision] = useState(0)
  const refreshRequested = useRef(false)
  const [focused, setFocused] = useState(false), [cursor, setCursor] = useState(draft.length)
  const [dismissed, setDismissed] = useState<string | null>(null), [manual, setManual] = useState(false)
  const [selected, setSelected] = useState(0)
  const [terminal, setTerminal] = useState<{ scope: string; name: string; thread: ThreadSnapshot['thread'] } | null>(null)
  const [popupHeight, setPopupHeight] = useState(360)
  const listId = useId(), menu = useRef<HTMLDivElement>(null)
  // Where the caret goes once the chosen command is on screen. Placed right after that render, not in a later frame:
  // a frame can arrive after the person has already selected or typed, and would collapse their selection.
  const caretAfterChoose = useRef<number | null>(null)
  useLayoutEffect(() => {
    const at = caretAfterChoose.current
    if (at === null) return
    caretAfterChoose.current = null
    textarea.current?.focus(); textarea.current?.setSelectionRange(at, at)
  })
  const token = draft.match(/^\/([a-z0-9_:-]*)(?=\s|$)/i)
  const open = Boolean(snapshot && focused && !pending && dismissed !== draft && (manual || token && cursor <= token[0].length))
  const query = manual ? '' : token?.[1].toLowerCase() ?? ''
  const threadId = snapshot?.thread.id
  const provider = snapshot?.thread.provider, rootPath = snapshot?.thread.rootPath
  useLayoutEffect(() => {
    if (!open) return
    const form = textarea.current?.closest('form')
    const measure = () => {
      const header = form?.closest('.thread-view')?.querySelector('.thread-heading')
      if (form) setPopupHeight(Math.max(80, Math.min(360, form.getBoundingClientRect().top - (header?.getBoundingClientRect().bottom ?? 48) - 16)))
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    if (form) observer?.observe(form)
    window.addEventListener('resize', measure)
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure) }
  }, [open, textarea])
  const thread = snapshot?.thread
  const commandRevision = thread?.capabilities?.commandRevision
  const compactEnabled = thread?.capabilities?.features.compact?.enabled
  const catalogKey = useMemo(() => JSON.stringify([threadId, provider, rootPath, thread?.accountId,
    thread?.agentProfileId, thread?.configurationRevision, thread?.nativeSessionId, compactEnabled, commandRevision]), [threadId, provider, rootPath, thread?.accountId,
    thread?.agentProfileId, thread?.configurationRevision, thread?.nativeSessionId, compactEnabled, commandRevision])
  const terminalScope = () => JSON.stringify([catalogKey, thread?.workspaceId, thread?.ownedWorktree?.path,
    thread?.status, thread?.cliActive, !!thread?.queue?.length, !!thread?.background?.running])
  if (terminal && terminal.scope !== terminalScope()) setTerminal(null)
  useEffect(() => { setCatalog({ commands: [] }); setDismissed(null); setManual(false); setSelected(0) }, [catalogKey])
  useEffect(() => {
    if (!threadId) return
    let active = true
    const forceRefresh = refreshRequested.current
    refreshRequested.current = false
    setLoading(true)
    const api = window.oxe?.thread
    if (!api?.commands) { setLoading(false); setCatalog({ commands: [], warning: i18n.t('thread:commands.restartToLoad') }); return }
    const hit = recent.get(catalogKey)
    if (!forceRefresh && hit && hit.source === api.commands && performance.now() - hit.at < 10_000) {
      setCatalog(hit.catalog)
      setLoading(false)
      return
    }
    recent.delete(catalogKey)
    // Typing, cursor movement and popup focus only filter the catalog already loaded for this thread.
    void (forceRefresh ? api.commands(threadId, true) : api.commands(threadId)).then(value => {
      if (!active) return
      setCatalog(value)
      if (value.warning || !value.commands.length || value.commands.length > 128) return
      recent.set(catalogKey, { at: performance.now(), catalog: value, source: api.commands })
      const limit = cacheBudget(24)
      while (recent.size > limit) recent.delete(recent.keys().next().value!)
    }).catch(() => {
      if (active) setCatalog({ commands: [], warning: i18n.t('thread:commands.loadFailed') })
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [threadId, catalogKey, catalogRevision])
  const canCreate = Boolean(onNewThread), canManageAccounts = Boolean(onAccounts), canSideChat = Boolean(onSideChat)
  // A streamed reply replaces the snapshot, but the command catalog is unchanged.
  const all = useMemo(() => {
    const local = localCommands()
      .filter(command => command.name !== 'new' || canCreate)
      .filter(command => command.name !== 'accounts' || canManageAccounts)
      .filter(command => command.name !== 'btw' || canSideChat)
    // Only the live catalog can designate a command as terminal-only.
    const baseline = provider ? [...new Map([...NATIVE_CLI_COMMANDS[provider], ...(provider === 'codex' ? CODEX_THREAD_COMMANDS : [])].map(command => [command.name, command])).values()]
      .filter(command => hasDesktopCommand(provider, command.name)) : []
    const known = new Set(catalog.commands.map(command => command.name))
    const listed = catalog.commands.filter(command => (!canSideChat || command.name !== 'btw') &&
      (!unavailable(command) || provider && terminalCommand(command, provider)))
    const native = [...listed, ...baseline.filter(command => !known.has(command.name)).map(command => ({ ...command, execution: 'desktop' as const }))]
      .map(command => provider ? { ...command, description: describeThreadCommand(command, provider) } : command)
    return [...native.filter(command => !unavailable(command)), ...local.filter(command => !native.some(item => item.name === command.name)), ...native.filter(unavailable)]
    // t: the descriptions follow a language switch.
  }, [catalog, provider, canCreate, canManageAccounts, canSideChat, t]) // eslint-disable-line react-hooks/exhaustive-deps
  const commands = useMemo(() => {
    if (!query) return all
    return all.filter(command => command.name.toLowerCase().includes(query) || command.description.toLowerCase().includes(query)).sort((a, b) => Number(b.name.toLowerCase().startsWith(query)) - Number(a.name.toLowerCase().startsWith(query)))
  }, [all, query])
  useEffect(() => { setSelected(0) }, [query, threadId])
  const activeIndex = Math.min(selected, Math.max(0, commands.length - 1))
  useLayoutEffect(() => { if (open) menu.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' }) }, [open, activeIndex])
  const setDraft = (text: string) => { if (threadId) useThreadStore.getState().setDraft(threadId, text) }
  const dismiss = () => { setDismissed(draft); setManual(false) }
  const clearCommand = () => {
    if (threadId && useThreadStore.getState().drafts[threadId] === draft && /^\/\S*\s*$/.test(draft)) setDraft('')
    dismiss()
  }
  const offerTerminal = (command: ThreadCommand) => {
    dismiss()
    if (thread && terminalCommand(command, thread.provider)) setTerminal({ scope: terminalScope(), name: command.name, thread })
    else onError(command.unavailableReason || t('commands.notIntegrated', { name: command.name }))
  }
  const handleUnavailable = (text: string): boolean => {
    const name = text.trim().match(/^\/([\w:-]+)(?=\s|$)/)?.[1].toLowerCase()
    const entry = name && catalog.commands.find(command => command.name.toLowerCase() === name)
    if (!entry || !unavailable(entry)) return false
    offerTerminal(entry)
    return true
  }
  const executeLocal = (text: string): boolean => {
    if (handleUnavailable(text)) return true
    const btw = text.trim().match(/^\/(?:btw|side)(?:\s+([\s\S]*))?$/i)
    if (btw && onSideChat) {
      if (pending || !snapshot) return true
      const question = btw[1]?.trim() ?? ''
      if (threadId && useThreadStore.getState().drafts[threadId] === draft) setDraft('')
      dismiss()
      onSideChat(question || undefined)
      return true
    }
    const mention = text.trim().match(/^\/mention(?:\s+([\s\S]*))?$/i)
    if (mention) {
      if (pending || !snapshot) return true
      const queryText = mention[1]?.trim() ?? ''
      const next = `@${queryText}`
      setDraft(next)
      setCursor(next.length)
      setDismissed(null)
      setManual(false)
      caretAfterChoose.current = next.length
      return true
    }
    const match = text.trim().match(/^\/(new|stop|accounts|help)(?:\s+([\s\S]*))?$/)
    if (!match) return false
    if (match[1] === 'new' || snapshot?.thread.provider === 'codex' && match[1] === 'stop') return false
    if (catalog.commands.some(command => command.name === match[1])) return false
    if (match[2]?.trim()) { onError(t('commands.noArguments', { name: match[1] })); dismiss(); return true }
    if (pending || !snapshot) return true
    switch (match[1]) {
      case 'new': if (onNewThread) { clearCommand(); onNewThread() } else onError(t('commands.newUnavailable')); break
      case 'accounts': if (onAccounts) { clearCommand(); onAccounts() } else onError(t('commands.accountsUnavailable')); break
      case 'help': setDraft('/'); setCursor(1); setDismissed(null); setManual(true); textarea.current?.focus(); break
      case 'stop':
        dismiss()
        if (snapshot.thread.status !== 'running' && snapshot.thread.status !== 'approval') { onError(t('commands.nothingToStop')); break }
        void run(async () => { await window.oxe.thread!.interrupt(snapshot.thread.id); clearCommand() })
        break
    }
    return true
  }
  const choose = (command: ThreadCommand) => {
    if (unavailable(command)) { offerTerminal(command); return }
    // "/new" takes no argument: chosen from the list it starts the new conversation at once, as its description says,
    // instead of only writing "/new " into the composer (OXE-356). OxeChat's own entry opens the new conversation;
    // the integrated one runs like sending it. An agent's own alias (a catalog command) still goes to the agent.
    if (command.name === 'new' && !catalog.commands.some(native => native.name === 'new')) {
      if (pending || !snapshot) return
      if (command.execution === 'desktop' && onRunCommand) { clearCommand(); onRunCommand('/new'); return }
      if (command.source === 'oxe') { if (onNewThread) { clearCommand(); onNewThread() } else onError(t('commands.newUnavailable')); return }
    }
    if (command.name !== 'btw' && localNames.has(command.name) && command.source === 'oxe' && !catalog.commands.some(native => native.name === command.name)) { executeLocal(`/${command.name}`); return }
    const suffix = token ? draft.slice(token[0].length).trimStart() : draft
    const text = `/${command.name} ${suffix}`
    caretAfterChoose.current = text.length
    setDraft(text); setManual(false); setDismissed(text); setCursor(text.length)
  }
  // /help and /skills request the picker just before their desktop action releases the input.
  useLayoutEffect(() => { if (manual && !pending) textarea.current?.focus() }, [manual, pending, textarea])
  const show = () => {
    if (!snapshot) return
    // The store, not this render's copy: a key pressed right after the text changed would see the old text.
    const current = threadId ? useThreadStore.getState().drafts[threadId] ?? '' : draft
    if (!current) { setDraft('/'); setCursor(1) }
    setFocused(true); setDismissed(null); setManual(true); textarea.current?.focus()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return true
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key === '/') { event.preventDefault(); event.stopPropagation(); show(); return true }
    if (!manual && event.key === 'Enter' && isSendKey(sendKeyEvent(event), useThreadPrefs.getState().sendKey) && handleUnavailable(draft)) {
      event.preventDefault()
      return true
    }
    if (!open) return false
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); dismiss(); return true }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault(); setSelected((activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + commands.length) % Math.max(1, commands.length)); return true
    }
    // An exact command already typed by the user is ready to submit. Selecting
    // it again only inserts a trailing space and makes Enter feel unresponsive.
    if (event.key === 'Enter' && !event.shiftKey && !manual && token && draft.trim() === token[0] && commands.some(command => command.name.toLowerCase() === token[1].toLowerCase())) return false
    if ((event.key === 'Enter' && !event.shiftKey || event.key === 'Tab' && !event.shiftKey) && commands.length) {
      event.preventDefault(); choose(commands[activeIndex]); return true
    }
    return false
  }
  const commandLabel = (command: ThreadCommand) => {
    if (unavailable(command)) return t('threadTabs.terminal')
    if (command.execution === 'desktop') return 'Chat'
    if (command.source !== 'oxe') return threadAgentName(command.source)
    return localNames.has(command.name) && !catalog.commands.some(native => native.name === command.name) ? 'Chat' : t('commands.skill')
  }
  return {
    open, show, executeLocal, onKeyDown,
    onFocus: () => setFocused(true), onBlur: () => { setFocused(false); setManual(false) },
    onChange: (value: string, position: number) => { setDraft(value); setCursor(position); setDismissed(null); setManual(false) },
    onSelect: (position: number) => setCursor(position),
    inputProps: { 'aria-autocomplete': 'list' as const, 'aria-haspopup': 'listbox' as const, 'aria-controls': open ? listId : undefined, 'aria-activedescendant': open && commands.length ? `${listId}-${activeIndex}` : undefined },
    popup: terminal ? <Suspense fallback={null}>
      <ThreadCommandTerminal name={terminal.name} thread={terminal.thread} onClose={() => setTerminal(null)} returnFocusTo={() => textarea.current} />
    </Suspense> : open ? <div className="thread-command-popup" style={{ maxHeight: popupHeight }}>
      <header><Command size={14} /><span>{t('commands.title')}</span>{loading && <Spinner size="sm" label={t('commands.loading')} />}<IconButton size="sm" label={t('commands.refresh')} title={t('commands.refresh')} disabled={loading} icon={<RefreshCw size={14} aria-hidden="true" />} onMouseDown={event => event.preventDefault()} onClick={() => { refreshRequested.current = true; setCatalogRevision(value => value + 1) }} /></header>
      <div className="thread-command-list" id={listId} role="listbox" aria-label={t('commands.list')} ref={menu}>
        {commands.map((command, index) => <Button key={command.name} variant="ghost" size="sm" role="option" id={`${listId}-${index}`} aria-selected={activeIndex === index} tabIndex={-1}
          onMouseDown={event => event.preventDefault()} onMouseMove={() => setSelected(index)} onClick={() => choose(command)}>
          <Slash size={14} /><span><strong>/{command.name}{command.argumentHint && <small>{command.argumentHint}</small>}</strong><span>{command.description}</span></span><small>{commandLabel(command)}</small>
        </Button>)}
      </div>
      {!commands.length && (loading ? <LoadingState label={t('commands.loading')} /> : <EmptyState compact title={t('commands.none')} />)}
      {catalog.warning && <ErrorState compact title={catalog.warning} />}
      <footer><span>{t('commands.navigate')}</span><span>{t('commands.select')}</span><span>{t('commands.close')}</span></footer>
    </div> : null
  }
}
