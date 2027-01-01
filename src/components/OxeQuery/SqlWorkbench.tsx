import type { OnMount } from '@monaco-editor/react'
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, IconButton } from '../../ui/Button'
import { AnchoredMenu, Menu, type MenuEntry } from '../../ui'
import { useQueryTabs } from './useQueryTabs'
import { Kbd } from '../../ui/Field'
import { formatChord } from '../../keyboard/chords'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { ChevronDown, ChevronLeft, ChevronRight, ClipboardPaste, Copy, Gauge, Play, Plus, Scissors, Sparkles, Square, Table2, X } from 'lucide-react'
import { MONACO_THEME } from '../../lib/monacoTheme'
import { Skeleton } from '../../ui/Display'
import type { OxeQueryConnection, SqlFilter, SqlResult, SqlTable, SqlTableDetails, SqlTxState, WorkspaceState } from '../../../shared/types/oxequery'
import { namedToPositional, scanParameters, splitStatements, statementAt } from '../../../shared/sqlText'
import { OxeQueryClientError, errorMessage, oq } from './client'
import { ResultGrid, type GridSort } from './ResultGrid'
import { SQL_NULL, displayCell, formatRows, type CopyFormat } from './grid-format'

// Monaco (4.5 MB) arrives with the first SQL tab, not with the view: the view's chunk pair, which the idle preload
// warms up, stays small.
const Editor = lazy(() => import('./SqlEditor'))
import { LibraryMenu } from './LibraryMenu'
import { AgentActivityBadge } from './AgentActivityBadge'
import { ExportButton, TableEditor } from './TableEditor'
import { SchemaTree } from './SchemaTree'
import { ReconnectBar } from './ReconnectBar'
import { AskAgent } from './AskAgent'
import { QueryError } from './QueryError'
import { describeTable } from './agent-prompt'
import { ImportButton } from './ImportDialog'
import { ExplainView } from './ExplainView'
import { bindCompletion, cacheFor } from './sql-completion'
import { registerSqlExtras } from './sql-snippets'
import { CellViewer, FilterBar, ParamsBar, TxBar } from './WorkbenchPanels'
import { MAX_TABS, completeFilters, looksLikeLostConnection, newTab, outputError, outputsFromScript, restoreWorkspace, serializeWorkspace, type Browse, type Output, type ParamValue, type QueryTab } from './workbench-model'
import { Select, TextField } from '../../ui/Field'
import { EmptyState, ErrorState, LoadingState, Tabs } from '../../ui/Display'
import { copyText, formatMs, tq } from './catalog'
import { Splitter } from '../../ui/Splitter'
import { useOxeQueryStore } from './oxequery.store'
import { toast } from '../../ui/Toast'
import { QueryExplorer } from './QueryExplorer'
import { EDITOR_HEIGHT, RESULTS_MIN_HEIGHT, TREE_WIDTH, useHeight, useOxeQueryLayout } from './oxequery-layout.store'
import { formatNumber } from '../../utils/formatTime'
import { nameMatches } from '../../../shared/oxequerySafety'
import { useConnectionSafety } from './useConnectionSafety'
import { useSqlLint } from './useSqlLint'
import { confirmScript, lineAt } from './confirm-statements'
import { ConfirmStatements } from './ConfirmStatements'

const ROW_LIMITS = [100, 500, 1000, 5000, 10_000, 50_000, 100_000]
const PAGE = 100
/** Rows the result grid holds after "Load more"; the rest of a longer result is for an export. */
const MAX_GRID_ROWS = 1_000_000
const SAVE_DELAY_MS = 700

/** What waits for a confirmation or for parameter values: the text to run and where it sits in the editor. */
/** `typed`: the connection's name has to be typed before it goes on (production); `destructive`: the statement removes data for good. */
interface Pending { text: string; base: number; reasons: string[]; explain?: 'analyze'; typed?: boolean; destructive?: boolean; /** Editor line `text` starts on. */ firstLine: number }
interface ParamsAsk { text: string; base: number; names: string[]; confirmed: boolean }

function copy(text: string, what = tq('workbench.copiedText'), done = tq('workbench.copiedTextDone')): void {
  void copyText(text, what, done)
}

/** Query tabs and toolbar above the editor, which the editor's height does not include: the least they take. */
const EDITOR_CHROME = 90

export function SqlWorkbench({ connection }: { connection: OxeQueryConnection }): ReactElement {
  const { t } = useTranslation('oxequery')
  const layout = useOxeQueryLayout()
  const main = useRef<HTMLDivElement>(null)
  const mainHeight = useHeight(main)
  // The toolbar wraps to a second row in a narrow window: what the bars really take is measured, not assumed.
  const toolbar = useRef<HTMLDivElement>(null)
  const [tabs, setTabs] = useState<QueryTab[]>(() => [newTab('SELECT now();', tq('workbench.queryTitle', { number: 1 }))])
  const [activeId, setActiveId] = useState(tabs[0].id)
  const [loaded, setLoaded] = useState(false)
  const [pinned, setPinned] = useState<NonNullable<WorkspaceState['pinned']>>([])
  const [running, setRunning] = useState(false)
  const safety = useConnectionSafety(connection)
  const [chosenRows, setMaxRows] = useState(connection.maxRows)
  // A lower ceiling (the environment's, after a change in settings) takes the editor's choice down with it.
  const maxRows = Math.min(chosenRows, safety.maxRowsCeiling)
  const [pending, setPending] = useState<Pending | null>(null)
  const [discard, setDiscard] = useState<{ id: string; title: string } | null>(null)
  const [typedName, setTypedName] = useState('')
  const [paramsAsk, setParamsAsk] = useState<ParamsAsk | null>(null)
  const [paramValues, setParamValues] = useState<Record<string, ParamValue>>({})
  // Row editors stay local to this connection. Only dirty editors survive
  // tab changes. No draft values are included in serializeWorkspace.
  const [selectedRows, setSelectedRows] = useState<Record<string, number | null>>({})
  const [pendingRows, setPendingRows] = useState<ReadonlySet<string>>(() => new Set())
  const pendingRef = useRef(new Set<string>())
  const updatePending = useCallback((id: string, pending: boolean) => {
    if (pendingRef.current.has(id) === pending) return
    if (pending) pendingRef.current.add(id)
    else pendingRef.current.delete(id)
    setPendingRows(new Set(pendingRef.current))
  }, [])
  const protectsRows = useCallback((id: string) => {
    if (!pendingRef.current.has(id)) return false
    toast({ title: t('rows.finishEdits'), intent: 'warning' })
    return true
  }, [t])
  const [cell, setCell] = useState<{ column: string; type?: string; value: unknown; row: number } | null>(null)
  const [libraryTick, setLibraryTick] = useState(0)
  const [tx, setTx] = useState<SqlTxState>({ state: 'none', statements: 0 })
  const [notice, setNotice] = useState('')
  const [editorMenuOpen, setEditorMenuOpen] = useState(false)
  // Where the right click happened; undefined when the keyboard opened the menu.
  const [editorMenuPoint, setEditorMenuPoint] = useState<{ x: number; y: number } | undefined>(undefined)
  const [editorHasSelection, setEditorHasSelection] = useState(false)
  const editor = useRef<Parameters<OnMount>[0] | null>(null)
  const pendingExplain = useRef<{ text: string; base: number } | null>(null)
  const monacoRef = useRef<Parameters<OnMount>[1] | null>(null)
  const lint = useSqlLint(connection, editor, monacoRef)
  const active = tabs.find(tab => tab.id === activeId) ?? tabs[0]
  const navigation = useQueryTabs(tabs.indexOf(active), true)
  const barsHeight = useHeight(navigation.list, 'border') + useHeight(toolbar, 'border')
  const selectedRow = selectedRows[active.id] ?? null
  const setSelectedRow = useCallback((next: number | null | ((row: number | null) => number | null)) => {
    setSelectedRows(previous => ({ ...previous, [active.id]: typeof next === 'function' ? next(previous[active.id] ?? null) : next }))
  }, [active.id])
  const activeRef = useRef(active)
  // OXE-322: kept current after each render, never written while rendering (react-hooks/refs).
  useLayoutEffect(() => { activeRef.current = active })
  // What a confirmation is about: every statement that will run, with its editor line, and the reasons found in each.
  const { check: lintCheck, describe: lintDescribe } = lint
  const pendingScript = useMemo(() => {
    if (!pending) return null
    const findings = lintCheck(pending.text).filter(finding => finding.destructive).map(finding => ({ start: finding.start, reason: lintDescribe(finding) }))
    return confirmScript(pending.text, pending.firstLine, findings)
  }, [pending, lintCheck, lintDescribe])
  /** The editor line a statement at `base` starts on, read when the confirmation opens (1 when the text moved since). */
  const lineOf = useCallback((text: string, base: number): number => {
    const source = editor.current?.getValue() ?? activeRef.current.sql
    return source.slice(base, base + text.length) === text ? lineAt(source, base) : 1
  }, [])

  const patch = useCallback((id: string, change: Partial<QueryTab>): void => {
    setTabs(current => current.map(tab => tab.id === id ? { ...tab, ...change } : tab))
  }, [])

  // ---- workspace: the tabs come back when the connection is opened again --------------------------
  useEffect(() => {
    let alive = true
    oq('workspace.load', { connectionId: connection.id }).then(({ state }) => {
      if (!alive) return
      if (state) {
        const restored = restoreWorkspace(state)
        setTabs(restored.tabs); setActiveId(restored.activeId); setPinned(restored.pinned)
        // The editor is keyed by tab id, so it is only reused (and needs the text) when the id happens to be the same.
        const shown = restored.tabs.find(tab => tab.id === restored.activeId)
        if (shown && editor.current && activeRef.current.id === shown.id && editor.current.getValue() !== shown.sql) editor.current.setValue(shown.sql)
      }
      setLoaded(true)
    }, () => { if (alive) setLoaded(true) })
    return () => { alive = false }
  }, [connection.id])

  const latest = useRef({ tabs, activeId, pinned })
  const loadedRef = useRef(false)
  // OXE-322: what the save and the unmount read, kept current after each render instead of while rendering.
  useLayoutEffect(() => { latest.current = { tabs, activeId, pinned }; loadedRef.current = loaded })
  const saveNow = useCallback((): void => {
    void oq('workspace.save', { connectionId: connection.id, state: serializeWorkspace(latest.current.tabs, latest.current.activeId, latest.current.pinned) }).catch(() => undefined)
  }, [connection.id])
  useEffect(() => {
    if (!loaded) return
    const timer = window.setTimeout(saveNow, SAVE_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [loaded, tabs, activeId, pinned, saveNow])
  useEffect(() => () => { if (loadedRef.current) saveNow() }, [saveNow])

  // The editor owns its text while a person types: a controlled value drops keystrokes that arrive between a
  // render and its state, and so would comparing state with the editor to decide whether to push (state lags
  // behind the editor while keys are still coming in). Text that comes from elsewhere (the library, a restored
  // workspace) is therefore pushed in on purpose, here, and never inferred.
  const replaceText = useCallback((id: string, text: string): void => {
    patch(id, { sql: text })
    const instance = editor.current
    if (instance && activeRef.current.id === id && instance.getValue() !== text) instance.setValue(text)
  }, [patch])

  // ---- transaction state ---------------------------------------------------------------------------
  const refreshTx = useCallback(async (): Promise<void> => {
    if (safety.readOnly) return
    try { setTx(await oq('sql.tx', { connectionId: connection.id, action: 'status' })) } catch { /* the state is a convenience */ }
  }, [connection.id, safety.readOnly])
  // The state on open, set when it arrives (OXE-322: never synchronously in the effect).
  useEffect(() => {
    if (safety.readOnly) return
    let alive = true
    oq('sql.tx', { connectionId: connection.id, action: 'status' }).then(state => { if (alive) setTx(state) }, () => undefined)
    return () => { alive = false }
  }, [connection.id, safety.readOnly])
  const txAction = async (action: 'begin' | 'commit' | 'rollback'): Promise<void> => {
    setRunning(true); setNotice('')
    try { setTx(await oq('sql.tx', { connectionId: connection.id, action })) } catch (cause) { setNotice(errorMessage(cause)) } finally { setRunning(false) }
  }

  // ---- editor helpers ------------------------------------------------------------------------------
  const clearMarkers = useCallback((): void => {
    const model = editor.current?.getModel()
    if (model && monacoRef.current) monacoRef.current.editor.setModelMarkers(model, 'oxequery', [])
  }, [])

  /** Underlines the token the server complained about. `offset` is 0-based within the editor text. */
  const markError = useCallback((offset: number, message: string): void => {
    const model = editor.current?.getModel()
    const monaco = monacoRef.current
    if (!model || !monaco) return
    const start = model.getPositionAt(Math.max(0, offset))
    const word = model.getWordAtPosition(start)
    monaco.editor.setModelMarkers(model, 'oxequery', [{
      severity: monaco.MarkerSeverity.Error, message,
      startLineNumber: start.lineNumber, startColumn: start.column,
      endLineNumber: start.lineNumber, endColumn: word && word.endColumn > start.column ? word.endColumn : start.column + 1
    }])
  }, [])

  /** The selection, else the statement under the cursor; with no editor yet, the first statement. */
  const currentStatement = useCallback((): { text: string; base: number } | null => {
    const instance = editor.current
    const model = instance?.getModel()
    const selection = instance?.getSelection()
    if (instance && model && selection && !selection.isEmpty()) return { text: model.getValueInRange(selection), base: model.getOffsetAt(selection.getStartPosition()) }
    // The editor's own text: state lags behind it while keys are still arriving (a slow machine, a fast typist).
    const sql = instance?.getValue() ?? activeRef.current.sql
    const position = instance?.getPosition()
    const span = statementAt(sql, position && model ? model.getOffsetAt(position) : 0)
    return span ? { text: span.text, base: span.start } : null
  }, [])

  // ---- running -------------------------------------------------------------------------------------
  const run = useCallback(async (text: string, base: number, confirmed = false, values: Record<string, ParamValue> = paramValues, confirmName?: string): Promise<void> => {
    const tab = activeRef.current
    if (protectsRows(tab.id)) return
    if (!text.trim()) return
    const spans = splitStatements(text)
    const scan = scanParameters(text)
    if (scan.kind !== 'none' && spans.length > 1) { patch(tab.id, { outputs: [{ id: 's0', label: t('params.title'), start: base, text, error: { message: t('params.oneStatement') } }], outputIndex: 0, browse: null, details: null, explain: null }); return }
    if (scan.kind !== 'none' && scan.names.some(name => values[name] === undefined)) { setParamsAsk({ text, base, names: scan.names, confirmed }); return }
    // Advice the editor already marked becomes a question before a statement that removes data runs.
    if (!confirmed && !safety.readOnly) {
      const risky = lint.check(text).filter(finding => finding.destructive)
      if (risky.length) { setPending({ text, base, firstLine: lineOf(text, base), reasons: risky.map(lint.describe), typed: safety.typedConfirmation, destructive: true }); return }
    }
    setRunning(true); setPending(null); setParamsAsk(null); setSelectedRow(null); setCell(null); setNotice('')
    patch(tab.id, { browse: null, details: null, explain: null })
    clearMarkers()
    try {
      if (spans.length > 1) {
        const outcome = await oq('sql.script', { connectionId: connection.id, sql: text, maxRows, confirmed, ...(confirmName ? { confirmName } : {}) })
        const outputs = outputsFromScript(outcome.statements, base, text)
        patch(tab.id, { outputs, outputIndex: Math.max(0, outputs.length - 1) })
        const failed = outputs[outputs.length - 1]
        if (failed?.error?.position) markError(failed.start + failed.error.position - 1, failed.error.message)
      } else {
        let sql = text
        let params: (string | null)[] | undefined
        if (scan.kind === 'named') {
          const rewritten = namedToPositional(text)
          sql = rewritten.sql
          params = rewritten.names.map(name => (values[name].isNull ? null : values[name].value))
        } else if (scan.kind === 'positional') {
          const highest = Math.max(...scan.names.map(Number))
          params = Array.from({ length: highest }, (_, index) => { const entry = values[String(index + 1)]; return entry ? (entry.isNull ? null : entry.value) : null })
        }
        const result = await oq('sql.run', { connectionId: connection.id, sql, maxRows, confirmed, paged: true, ...(params ? { params } : {}), ...(confirmName ? { confirmName } : {}) })
        patch(tab.id, { outputs: [{ id: 's0', label: text.replace(/\s+/g, ' ').slice(0, 40), start: base, text, result }], outputIndex: 0 })
        // New or dropped tables and columns must show up in suggestions without reconnecting.
        if (/^(CREATE|ALTER|DROP)/i.test(result.command ?? '')) cacheFor(connection).clear()
      }
    } catch (cause) {
      if (cause instanceof OxeQueryClientError && cause.code === 'confirm') setPending({ text, base, firstLine: lineOf(text, base), reasons: cause.reasons, typed: safety.typedConfirmation, destructive: true })
      else if (cause instanceof OxeQueryClientError && cause.code === 'confirm-name') setPending({ text, base, firstLine: lineOf(text, base), reasons: cause.reasons, typed: true })
      else {
        patch(tab.id, { outputs: [{ id: 's0', label: text.replace(/\s+/g, ' ').slice(0, 40), start: base, text, error: outputError(cause, errorMessage(cause)) }], outputIndex: 0 })
        if (cause instanceof OxeQueryClientError && cause.position) markError(base + cause.position - 1, cause.message)
      }
    } finally { setRunning(false); setLibraryTick(value => value + 1); void refreshTx() }
  }, [protectsRows, setSelectedRow, clearMarkers, connection, lint, lineOf, markError, maxRows, paramValues, patch, refreshTx, safety, t])

  /** Appends the next rows of a long SELECT; the server keeps its cursor until they run out or another statement runs. */
  const loadMore = useCallback(async (): Promise<void> => {
    const tab = activeRef.current
    const index = Math.min(tab.outputIndex, Math.max(0, tab.outputs.length - 1))
    const current = tab.outputs[index]?.result
    if (!current?.pageId) return
    setRunning(true); setNotice('')
    try {
      const next = await oq('sql.more', { connectionId: connection.id, pageId: current.pageId, maxRows })
      const merged: SqlResult = { ...current, rows: [...current.rows, ...next.rows], rowCount: current.rowCount + next.rowCount, truncated: next.truncated,
        durationMs: current.durationMs + next.durationMs, limitedBy: next.limitedBy, pageId: next.pageId }
      // The grid keeps everything in memory; past this point the rest of the result belongs in an export.
      if (merged.rowCount >= MAX_GRID_ROWS) delete merged.pageId
      patch(tab.id, { outputs: tab.outputs.map((entry, at) => at === index ? { ...entry, result: merged } : entry) })
    } catch (cause) {
      // The rows already shown stay; only the open page is gone.
      patch(tab.id, { outputs: tab.outputs.map((entry, at) => at === index && entry.result ? { ...entry, result: { ...entry.result, pageId: undefined } } : entry) })
      setNotice(errorMessage(cause))
    } finally { setRunning(false) }
  }, [connection, maxRows, patch])

  const explain = useCallback(async (analyze: boolean, confirmed = false, confirmName?: string): Promise<void> => {
    const tab = activeRef.current
    const target = pendingExplain.current ?? currentStatement()
    if (!target || !target.text.trim()) return
    setRunning(true); setPending(null)
    try {
      patch(tab.id, { explain: await oq('sql.explain', { connectionId: connection.id, sql: target.text, analyze, confirmed, ...(confirmName ? { confirmName } : {}) }), outputs: [], browse: null, details: null })
      pendingExplain.current = null
    } catch (cause) {
      if (cause instanceof OxeQueryClientError && (cause.code === 'confirm' || cause.code === 'confirm-name')) { pendingExplain.current = target; setPending({ text: target.text, base: target.base, firstLine: lineOf(target.text, target.base), reasons: cause.reasons, explain: 'analyze', typed: safety.typedConfirmation }) }
      else patch(tab.id, { explain: null, outputs: [{ id: 's0', label: t('workbench.explain'), start: target.base, text: target.text, error: outputError(cause, errorMessage(cause)) }], outputIndex: 0 })
    } finally { setRunning(false) }
  }, [connection.id, currentStatement, lineOf, patch, safety.typedConfirmation, t])

  /** Goes on with what the dialog holds, handing over the typed name when one was asked for. */
  const confirmPending = (): void => {
    if (!pending) return
    const name = pending.typed ? typedName.trim() : undefined
    setTypedName('')
    if (pending.explain) void explain(true, true, name)
    else void run(pending.text, pending.base, true, paramValues, name)
  }

  const runCurrent = useCallback((): void => { const target = currentStatement(); if (target) void run(target.text, target.base) }, [currentStatement, run])
  const runAll = useCallback((): void => {
    const sql = editor.current?.getValue() ?? activeRef.current.sql, selection = editor.current?.getSelection(), model = editor.current?.getModel()
    // A selection runs from where it starts, so markers and the confirmation's line numbers point at the editor's lines.
    if (selection && !selection.isEmpty() && model) void run(model.getValueInRange(selection), model.getOffsetAt(selection.getStartPosition()))
    else void run(sql, 0)
  }, [run])
  const runRef = useRef(runCurrent)
  const runAllRef = useRef(runAll)
  useLayoutEffect(() => { runRef.current = runCurrent; runAllRef.current = runAll })

  // ---- browsing a table ------------------------------------------------------------------------------
  const openTable = useCallback(async (table: SqlTable, options: { offset?: number; sort?: GridSort | null; filters?: SqlFilter[] } = {}): Promise<void> => {
    const tab = activeRef.current
    if (protectsRows(tab.id)) return
    const offset = options.offset ?? 0
    const previous = tab.browse && tab.browse.schema === table.schema && tab.browse.table === table.name ? tab.browse : null
    const filters = options.filters ?? previous?.filters ?? []
    const sort = options.sort !== undefined ? options.sort : previous?.sort ?? null
    setRunning(true); setPending(null); setSelectedRow(null); setCell(null)
    try {
      const details = previous ? tab.details : await oq('sql.table', { connectionId: connection.id, schema: table.schema, table: table.name })
      const key = details?.columns.find(column => column.primaryKey)
      const sortColumn = sort ? details?.columns[sort.column]?.name ?? null : null
      const rows = await oq('sql.browse', {
        connectionId: connection.id, schema: table.schema, table: table.name, limit: PAGE, offset,
        ...(sortColumn && sort ? { orderBy: { column: sortColumn, direction: sort.direction } } : key ? { orderBy: { column: key.name, direction: 'asc' as const } } : {}),
        ...(filters.length ? { filters } : {})
      })
      patch(tab.id, { outputs: [{ id: 's0', label: table.name, start: 0, text: '', result: rows }], outputIndex: 0, browse: { schema: table.schema, table: table.name, offset, kind: table.kind, sort, filters }, details, explain: null, title: table.name })
    } catch (cause) { patch(tab.id, { outputs: [{ id: 's0', label: table.name, start: 0, text: '', error: outputError(cause, errorMessage(cause)) }], outputIndex: 0 }) } finally { setRunning(false) }
  }, [connection.id, patch, protectsRows, setSelectedRow])

  const addTab = (sql = ''): void => {
    // The tree and the definition panel open tabs too; at the limit they say so instead of doing nothing.
    if (tabs.length >= MAX_TABS) { toast({ title: t('workbench.tabLimit', { count: MAX_TABS }), intent: 'info' }); return }
    const tab = newTab(sql)
    setTabs(current => [...current, tab]); setActiveId(tab.id); setCell(null)
  }
  // A query sent from the agent activity opens in a new tab once the saved tabs are back; it is never run from here.
  const editorRequest = useOxeQueryStore(state => state.editorRequest)
  useEffect(() => {
    if (!loaded || editorRequest?.connectionId !== connection.id) return
    const text = useOxeQueryStore.getState().takeEditorRequest(connection.id)
    // The tab opens from a callback, once the request is taken (OXE-322: no state set synchronously in the effect).
    if (text !== null) void Promise.resolve().then(() => addTab(text))
  // eslint-disable-next-line react-hooks/exhaustive-deps -- addTab reads the current tabs; the request is the trigger
  }, [loaded, editorRequest, connection.id])

  const closeTab = (id: string, confirmed = false): void => {
    const tab = tabs.find(item => item.id === id)
    if (!tab || protectsRows(id)) return
    const sql = active.id === id ? editor.current?.getValue() ?? tab.sql : tab.sql
    if (!confirmed && sql.trim() && sql !== tab.savedSql) {
      setDiscard({ id, title: tab.title })
      return
    }
    setSelectedRows(previous => { const next = { ...previous }; delete next[id]; return next })
    navigation.focusAfterClose()
    if (tabs.length === 1) {
      const empty = newTab()
      setTabs([empty]); setActiveId(empty.id); setCell(null)
      return
    }
    const index = tabs.findIndex(tab => tab.id === id)
    const next = tabs.filter(tab => tab.id !== id)
    setTabs(next)
    if (id === activeId) setActiveId(next[Math.max(0, index - 1)].id)
  }

  const cancel = (): void => { void oq('sql.cancel', { connectionId: connection.id }).catch(() => undefined) }
  const format = (): void => { void editor.current?.getAction('editor.action.formatDocument')?.run() }
  const openEditorMenu = (point?: { x: number; y: number }): void => {
    setEditorMenuPoint(point)
    const selection = editor.current?.getSelection()
    setEditorHasSelection(Boolean(selection && !selection.isEmpty()))
    setEditorMenuOpen(true)
  }
  const runSelection = (): void => {
    const selection = editor.current?.getSelection(), model = editor.current?.getModel()
    if (selection && !selection.isEmpty() && model) void run(model.getValueInRange(selection), model.getOffsetAt(selection.getStartPosition()))
  }
  const editorCut = (): void => {
    const instance = editor.current
    const model = instance?.getModel()
    const selection = instance?.getSelection()
    if (instance && model && selection && !selection.isEmpty()) {
      copy(model.getValueInRange(selection))
      instance.executeEdits('oxequery', [{ range: selection, text: '', forceMoveMarkers: true }])
      instance.focus()
      return
    }
    instance?.focus()
    instance?.trigger('oxequery', 'editor.action.clipboardCutAction', null)
  }
  const editorCopy = (): void => {
    const instance = editor.current
    const model = instance?.getModel()
    const selection = instance?.getSelection()
    if (model && selection && !selection.isEmpty()) {
      copy(model.getValueInRange(selection))
      return
    }
    if (instance) {
      instance.focus()
      instance.trigger('oxequery', 'editor.action.clipboardCopyAction', null)
      return
    }
    if (active.sql) copy(active.sql)
  }
  const editorPaste = async (): Promise<void> => {
    const instance = editor.current
    try {
      const text = await navigator.clipboard?.readText?.()
      if (typeof text === 'string' && text.length > 0) {
        const selection = instance?.getSelection()
        if (instance && selection) {
          instance.executeEdits('oxequery', [{ range: selection, text, forceMoveMarkers: true }])
          instance.focus()
          return
        }
        replaceText(active.id, active.sql + text)
        return
      }
    } catch { /* fall back to Monaco paste action */ }
    instance?.focus()
    instance?.trigger('oxequery', 'editor.action.clipboardPasteAction', null)
  }
  const planActions = [
    { label: t('workbench.explain'), title: t('workbench.explainTitle'), disabled: running, onSelect: () => { pendingExplain.current = null; void explain(false) } },
    { label: t('workbench.analyze'), title: t('workbench.analyzeTitle'), disabled: running, onSelect: () => { pendingExplain.current = null; void explain(true) } },
    { label: t('workbench.format'), title: t('workbench.formatTitle'), disabled: false, onSelect: format }
  ]
  const editorMenuItems: MenuEntry[] = [
    { label: t('contextMenu.runQuery'), icon: <Play size={14} aria-hidden="true" />, disabled: running, onSelect: runCurrent },
    { label: t('contextMenu.runSelection'), icon: <Play size={14} aria-hidden="true" />, disabled: running || !editorHasSelection, onSelect: runSelection },
    { label: t('workbench.format'), icon: <Sparkles size={14} aria-hidden="true" />, onSelect: format },
    { type: 'separator' },
    { label: t('contextMenu.cut'), icon: <Scissors size={14} aria-hidden="true" />, onSelect: editorCut },
    { label: t('common.copy'), icon: <Copy size={14} aria-hidden="true" />, onSelect: editorCopy },
    { label: t('contextMenu.paste'), icon: <ClipboardPaste size={14} aria-hidden="true" />, onSelect: () => { void editorPaste() } }
  ]

  const output: Output | undefined = active.outputs[Math.min(active.outputIndex, Math.max(0, active.outputs.length - 1))]
  const result = output?.result
  const error = output?.error
  const columns = useMemo(() => result?.columns.map(column => column.name) ?? [], [result])
  const types = useMemo(() => result?.columns.map(column => column.type) ?? [], [result])
  const row = selectedRow !== null && result ? result.rows[selectedRow] : null
  const qualified = active.browse ? `"${active.browse.schema.replace(/"/g, '""')}"."${active.browse.table.replace(/"/g, '""')}"` : undefined
  const copyAs = (format: CopyFormat): void => { if (result) copy(formatRows(format, columns, result.rows, qualified), t('workbench.copiedResults'), t('workbench.copiedResultsDone')) }
  const executedText = active.browse ? null : output?.text ?? null

  // The editor is as tall as it was dragged, but never so tall that the results lose their minimum height.
  const editorMax = Math.max(EDITOR_HEIGHT.min, mainHeight - RESULTS_MIN_HEIGHT - Math.max(EDITOR_CHROME, Math.ceil(barsHeight) + 1))
  const editorHeight = mainHeight ? Math.min(layout.editorHeight, editorMax) : layout.editorHeight
  return <div className="oq-workbench" style={{ '--oq-tree-width': `${layout.treeWidth}px` } as CSSProperties}>
    <QueryExplorer connectionId={connection.id}>
      <SchemaTree connection={connection} pinned={pinned} onPinnedChange={setPinned} onOpen={table => void openTable(table)} onInsert={text => addTab(text)} />
      <Splitter orientation="vertical" label={t('workbench.treeWidth')} value={layout.treeWidth} min={TREE_WIDTH.min} max={TREE_WIDTH.max} defaultValue={TREE_WIDTH.default} onChange={treeWidth => layout.set({ treeWidth })} />
    </QueryExplorer>
    <div className="oq-workbench-main" ref={main}>
      <div className="oq-qtabs" ref={navigation.list} onKeyDown={navigation.onKeyDown} role="tablist" aria-label={t('workbench.queries')}>
        {tabs.map((tab, index) => <span key={tab.id} className="oq-qtab" data-active={tab.id === active.id}>
          <button type="button" {...navigation.tab(index)} title={tab.title} onClick={() => { setActiveId(tab.id); setCell(null) }}><span>{tab.title}</span>{pendingRows.has(tab.id) && <span className="oq-pending-dot" role="img" aria-label={t('rows.unsaved')} title={t('rows.unsaved')}>●</span>}</button>
          <IconButton size="sm" variant="ghost" className="oq-tab-close" tabIndex={tab.id === active.id ? 0 : -1} label={t('view.closeTab', { name: tab.title })} title={t('view.closeTab', { name: tab.title })} icon={<X size={11} aria-hidden="true" />} onClick={() => closeTab(tab.id)} />
        </span>)}
        <IconButton size="sm" variant="ghost" className="oq-qtab-add" data-oq-action="newQuery" label={t('workbench.newQuery')} title={t('workbench.newQueryTitle')} disabled={tabs.length >= MAX_TABS} icon={<Plus size={13} aria-hidden="true" />} onClick={() => addTab('')} />
        <span className="oq-spacer" />
        <AgentActivityBadge connectionId={connection.id} />
      </div>
      <div className="oq-editor-toolbar" ref={toolbar}>
        <div className="oq-tb-group" role="group" aria-label={t('common.run')}>
          <span className="oq-badge" data-readonly={safety.readOnly} data-policy={safety.readOnlyBy === 'policy' ? 'true' : undefined} title={safety.readOnlyBy === 'policy' ? t('workbench.readOnlyPolicyTitle') : safety.readOnly ? t('workbench.readOnlyTitle') : t('workbench.readWriteTitle')}>{safety.readOnlyBy === 'policy' ? t('workbench.readOnlyPolicy') : safety.readOnly ? t('common.readOnly') : t('common.readWrite')}</span>
          <Button size="sm" variant="primary" icon={<Play size={13} aria-hidden="true" />} onClick={runCurrent} disabled={running} title={t('workbench.runTitle')}>{t('common.run')}<span className="oq-run-key" aria-hidden="true"><Kbd>{formatChord('Mod+Enter')}</Kbd></span></Button>
          <Button size="sm" data-oq-action="runAll" onClick={runAll} disabled={running} title={t('workbench.runAllTitle')}>{t('workbench.runAll')}</Button>
          {running && <Button size="sm" icon={<Square size={13} aria-hidden="true" />} onClick={cancel} title={t('workbench.cancelTitle')}>{t('common.cancel')}</Button>}
        </div>
        <div className="oq-tb-group oq-plan-controls" role="group" aria-label={t('workbench.planAndFormat')}>
          {planActions.map((action, index) => <Button key={action.label} size="sm" variant="ghost" icon={index === 0 ? <Gauge size={13} aria-hidden="true" /> : undefined}
            onClick={action.onSelect} disabled={action.disabled} title={action.title}>{action.label}</Button>)}
        </div>
        <span className="oq-plan-menu">
          <Menu compact label={t('workbench.planAndFormat')} items={planActions}
            trigger={<IconButton size="sm" label={t('workbench.planAndFormat')} title={t('workbench.planAndFormat')} icon={<Gauge size={14} aria-hidden="true" />} />} />
        </span>
        <label className="oq-inline" title={safety.maxRowsCeiling < Math.max(...ROW_LIMITS) ? t('workbench.limitTitle', { formatted: formatNumber(safety.maxRowsCeiling) }) : undefined}><span className="oq-limit-label">{t('workbench.limit')}</span><Select className="oq-select" value={maxRows} onChange={event => setMaxRows(Number(event.target.value))}>{[...new Set([...ROW_LIMITS, connection.maxRows, safety.maxRowsCeiling])].filter(value => value <= safety.maxRowsCeiling).sort((a, b) => a - b).map(value => <option key={value} value={value}>{t('common.rows', { count: value, formatted: formatNumber(value) })}</option>)}</Select></label>
        <span className="oq-badge" data-oq-timeout title={t('workbench.timeoutTitle', { seconds: formatNumber(Math.round(safety.statementTimeoutMs / 1000)) })}>{t('workbench.timeout', { seconds: formatNumber(Math.round(safety.statementTimeoutMs / 1000)) })}</span>
        <div className="oq-tb-group oq-tb-end">
        {!safety.readOnly && <TxBar state={tx} busy={running} onAction={action => void txAction(action)} />}
        <LibraryMenu connection={connection} currentSql={active.sql} refreshKey={libraryTick} onPick={sql => { replaceText(active.id, sql); patch(active.id, { savedSql: sql }) }}
          onSaved={sql => patch(active.id, { savedSql: sql })} />
        <AskAgent hasError={Boolean(error)} hasPlan={Boolean(active.explain)} context={{
          connectionName: connection.name, engine: 'postgres', environment: connection.environment, sql: active.sql,
          ...(error ? { errorMessage: error.message, ...(error.sqlState ? { sqlState: error.sqlState } : {}) } : {}), explain: active.explain,
          ...(active.browse && active.details ? { tables: [describeTable(active.browse.schema, active.browse.table, active.details.columns)] } : {})
        }} />
        </div>
      </div>
      {notice && <div className="oq-notice"><ErrorState compact title={notice} /></div>}
      {/* Ctrl+Shift+Enter is also a built-in Monaco chord (insert a line above) and some platforms resolve it before ours: taken here, in the capture phase, it always means "run all". */}
      <div className="oq-editor" {...navigation.panel()} style={{ height: editorHeight }}
        onContextMenu={event => { event.preventDefault(); openEditorMenu({ x: event.clientX, y: event.clientY }) }}
        onKeyDownCapture={event => {
          if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); runAllRef.current(); return }
          if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) { event.preventDefault(); event.stopPropagation(); openEditorMenu() }
        }}><Suspense fallback={<Skeleton variant="block" decorative />}><Editor key={active.id} height="100%" language="sql" theme={MONACO_THEME} defaultValue={active.sql} onChange={value => { patch(active.id, { sql: value ?? '' }); lint.schedule() }}
        onMount={(instance, monaco) => {
          editor.current = instance; monacoRef.current = monaco; bindCompletion(monaco, connection); registerSqlExtras(monaco); lint.mark()
          instance.onDidFocusEditorText(() => bindCompletion(monaco, connection))
          instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => runRef.current())
          instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter, () => runAllRef.current())
        }}
        options={{ contextmenu: false, minimap: { enabled: false }, fontSize: 13, fontFamily: 'var(--font-mono)', scrollBeyondLastLine: false, wordWrap: 'on', automaticLayout: true, tabSize: 2, padding: { top: 8 }, formatOnPaste: false,
          // Space, `(` and `.` end a word in SQL; they must not also accept whatever suggestion is highlighted (Enter and Tab do).
          acceptSuggestionOnCommitCharacter: false }} /></Suspense>
        {editorMenuOpen && <AnchoredMenu open point={editorMenuPoint} onOpenChange={open => { if (!open) setEditorMenuOpen(false) }} label={t('contextMenu.sqlEditorLabel')}
          items={editorMenuItems} returnFocus={() => { editor.current?.focus(); return null }} />}
      </div>
      <Splitter orientation="horizontal" label={t('workbench.editorHeight')} value={editorHeight} min={EDITOR_HEIGHT.min} max={editorMax} defaultValue={EDITOR_HEIGHT.default} onChange={height => layout.set({ editorHeight: height })} />
      {paramsAsk && <ParamsBar names={paramsAsk.names} values={paramValues}
        onChange={(name, value) => setParamValues(current => ({ ...current, [name]: value }))}
        onRun={() => { const ask = paramsAsk; setParamsAsk(null); void run(ask.text, ask.base, ask.confirmed) }} onCancel={() => setParamsAsk(null)} />}
      {discard && <ConfirmDialog danger title={t('workbench.discardTitle', { name: discard.title })}
        description={t('workbench.discardBody')} confirmLabel={t('workbench.discardChanges')} cancelLabel={t('common.cancel')}
        onCancel={() => setDiscard(null)} onConfirm={() => { setDiscard(null); closeTab(discard.id, true) }} />}
      {pending && <ConfirmDialog danger title={pending.explain ? t('workbench.confirm.analyzeTitle') : pending.destructive ? t('workbench.confirm.destructiveTitle') : t('workbench.confirm.typedTitle')} testId="oxequery-confirm"
        confirmLabel={pending.explain ? t('workbench.confirm.analyzeAnyway') : pending.typed ? t('workbench.confirm.runOnProduction') : t('workbench.confirm.runAnyway')} cancelLabel={t('common.cancel')}
        confirmDisabled={pending.typed === true && !nameMatches(typedName, connection.name)}
        description={pending.typed ? t('workbench.confirm.typedHint') : connection.environment === 'prod' ? t('workbench.confirm.production') : t('workbench.confirm.check')}
        onCancel={() => { pendingExplain.current = null; setPending(null); setTypedName('') }}
        onConfirm={() => confirmPending()}>
        {pendingScript && <ConfirmStatements script={pendingScript} generalReasons={pending.reasons} />}
        {pending.typed && <TextField label={t('workbench.confirm.typeName', { name: connection.name })} value={typedName} autoComplete="off" spellCheck={false} mono
          onChange={event => setTypedName(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && nameMatches(typedName, connection.name)) { event.preventDefault(); confirmPending() } }} />}
      </ConfirmDialog>}
      <div className="oq-results">
        {active.outputs.length > 1 && <Tabs className="oq-output-tabs" label={t('workbench.results')} value={String(active.outputIndex)}
          onChange={value => { patch(active.id, { outputIndex: Number(value) }); setSelectedRow(null); setCell(null) }}
          tabs={active.outputs.map((entry, index) => ({
            value: String(index),
            title: entry.text,
            label: entry.error ? <span data-error="true">{`${index + 1}. ✕ ${entry.label}`}</span> : `${index + 1}. ${entry.label}`
          }))} />}
        <div className="oq-results-bar">
          {active.browse && <span className="oq-results-title"><Table2 size={13} aria-hidden="true" /> {active.browse.schema}.{active.browse.table}</span>}
          <span className="oq-muted">{running ? t('workbench.running') : result ? summary(result, active.browse) : error ? t('workbench.noResult') : t('workbench.results')}</span>
          <span className="oq-spacer" />
          {active.browse && <div className="oq-results-paging">
            <Button size="sm" icon={<ChevronLeft size={14} aria-hidden="true" />} aria-label={t('common.previous')} title={t('common.previous')} disabled={running || active.browse.offset === 0} onClick={() => void openTable({ schema: active.browse!.schema, name: active.browse!.table, kind: 'table' }, { offset: Math.max(0, active.browse!.offset - PAGE) })}><span>{t('common.previous')}</span></Button>
            <Button size="sm" icon={<ChevronRight size={14} aria-hidden="true" />} aria-label={t('common.next')} title={t('common.next')} disabled={running || !result?.truncated} onClick={() => void openTable({ schema: active.browse!.schema, name: active.browse!.table, kind: 'table' }, { offset: active.browse!.offset + PAGE })}><span>{t('common.next')}</span></Button>
          </div>}
          {!active.browse && result?.pageId && <Button size="sm" disabled={running} onClick={() => void loadMore()}>{t('workbench.loadMore', { count: maxRows, formatted: formatNumber(maxRows) })}</Button>}
          {(active.browse || columns.length > 0) && <div className="oq-result-actions">
            {(active.browse || (result && columns.length > 0 && executedText?.trim())) && <ExportButton connection={connection}
              source={active.browse ? { kind: 'table', schema: active.browse.schema, table: active.browse.table } : { kind: 'sql', sql: executedText ?? '' }}
              label={active.browse ? t('export.table') : t('export.query')} />}
            {active.browse && <ImportButton connection={connection} target={{ kind: 'table', schema: active.browse.schema, table: active.browse.table }}
              onImported={() => void openTable({ schema: active.browse!.schema, name: active.browse!.table, kind: 'table' })} />}
            {result && columns.length > 0 && <Select className="oq-select" aria-label={t('workbench.copyAs')} value="" onChange={event => { if (event.target.value) copyAs(event.target.value as CopyFormat) }}>
              <option value="">{t('workbench.copyAsPlaceholder')}</option>{COPY_FORMATS.map(format => <option key={format} value={format}>{t(`workbench.copyFormat.${format}`)}</option>)}</Select>}
          </div>}
        </div>
        {error && <QueryError error={error}>{looksLikeLostConnection(error.message) && <ReconnectBar connection={connection} />}</QueryError>}
        {result?.notices?.map(text => <p key={text} className="oq-muted oq-notice">{text}</p>)}
        {/* Structure, filter, definition and row editing sit in one wrapping row; an open one takes the full width. */}
        <div className="oq-extras">
        {active.details && <ColumnsPanel details={active.details} />}
        {active.browse && active.details && <FilterBar key={`${active.browse.schema}.${active.browse.table}:${JSON.stringify(active.browse.filters)}`} columns={active.details.columns} filters={active.browse.filters}
          onApply={filters => void openTable({ schema: active.browse!.schema, name: active.browse!.table, kind: active.browse!.kind as SqlTable['kind'] }, { offset: 0, filters })} />}
        {active.browse && <DefinitionPanel connection={connection} schema={active.browse.schema} name={active.browse.table} kind={active.browse.kind} onOpen={text => addTab(text)} />}
        {tabs.map(tab => {
          const browse = tab.browse
          const displayed = tab.id === active.id
          if (!browse || (!displayed && !pendingRows.has(tab.id))) return null
          const rows = displayed ? result : tab.outputs[tab.outputIndex]?.result
          if (!rows) return null
          return <TableEditor key={JSON.stringify([connection.id, tab.id, browse.schema, browse.table])}
            tabId={tab.id} hidden={!displayed} onPending={updatePending} connection={connection} schema={browse.schema} table={browse.table}
            result={rows} selectedRow={selectedRows[tab.id] ?? null} onClearSelection={() => setSelectedRow(null)}
            onApplied={() => {
              updatePending(tab.id, false)
              if (activeRef.current.id === tab.id) void openTable({ schema: browse.schema, name: browse.table, kind: 'table' }, { offset: browse.offset })
              else patch(tab.id, { outputs: [], browse: null, details: null })
            }} />
        })}
        </div>
        <div className="oq-results-body">
          {active.explain ? <ExplainView explain={active.explain} onClose={() => patch(active.id, { explain: null })} />
            : result && columns.length > 0 ? <ResultGrid columns={columns} types={types} rows={result.rows} onCopy={copy} selected={selectedRow} tableName={qualified}
              onSelect={index => setSelectedRow(current => current === index ? null : index)} onOpenCell={setCell}
              {...(active.browse ? { sort: active.browse.sort, onSort: (sort: GridSort | null) => void openTable({ schema: active.browse!.schema, name: active.browse!.table, kind: active.browse!.kind as SqlTable['kind'] }, { offset: 0, sort }) } : {})} />
            : result && !error ? <div className="oq-placeholder"><EmptyState compact title={commandSummary(result)} /></div>
              : !error && <div className="oq-placeholder oq-start">
                {running ? <LoadingState label={t('workbench.running')} /> : <div>
                  <strong>{active.sql.trim() ? t('workbench.readyHint') : t('workbench.emptyHint')}</strong>
                  <dl>
                    <div><dt>{t('workbench.runCurrentShortcut')}</dt><dd><Kbd>{formatChord('Mod+Enter')}</Kbd></dd></div>
                    <div><dt>{t('workbench.runScriptShortcut')}</dt><dd><Kbd>{formatChord('Mod+Shift+Enter')}</Kbd></dd></div>
                  </dl>
                </div>}
              </div>}
          {cell && <CellViewer cell={cell} onCopy={copy} onClose={() => setCell(null)} />}
          {row && !cell && <aside className="oq-row-detail" aria-label={t('workbench.rowDetails')}>
            <header><strong>{t('workbench.row', { number: selectedRow! + 1 })}</strong><IconButton size="sm" variant="ghost" label={t('workbench.closeRowDetails')} title={t('workbench.closeRowDetails')} icon={<X size={13} aria-hidden="true" />} onClick={() => setSelectedRow(null)} /></header>
            <dl>{columns.map((name, index) => {
              const value = displayCell(row[index])
              return <div key={`${name}:${index}`}>
                <dt>
                  <span>{name}<small>{types[index]}</small></span>
                  <IconButton size="sm" variant="ghost" icon={<Copy size={13} aria-hidden="true" />}
                    label={t('workbench.copyField', { name })} onClick={() => copy(value)} />
                </dt>
                <dd className={row[index] === null ? 'is-null' : undefined} onDoubleClick={() => copy(value)} title={t('workbench.doubleClickCopy')}>{value}</dd>
              </div>
            })}</dl>
          </aside>}
        </div>
        {!active.explain && result && columns.length > 0 && (
          <footer className="oq-pagination-footer" data-testid="oq-pagination-footer">
            <span className="oq-pagination-range">
              {(() => {
                if (!result.rows.length) return t('pagination.emptyRange')
                const from = active.browse ? active.browse.offset + 1 : 1
                const to = active.browse ? active.browse.offset + result.rows.length : result.rows.length
                return result.totalRows !== undefined
                  ? t('pagination.showingOf', { from: formatNumber(from), to: formatNumber(to), total: formatNumber(result.totalRows) })
                  : t('pagination.showing', { from: formatNumber(from), to: formatNumber(to) })
              })()}
            </span>
            {!active.browse && !result.pageId && <span className="oq-pagination-sep" aria-hidden="true">·</span>}
            {active.browse ? (
              <div className="oq-pagination-actions">
                <Button size="sm" variant="ghost" disabled={running || active.browse.offset === 0} onClick={() => void openTable({ schema: active.browse!.schema, name: active.browse!.table, kind: 'table' }, { offset: Math.max(0, active.browse!.offset - PAGE) })}>
                  {t('common.previous')}
                </Button>
                <Button size="sm" variant="secondary" disabled={running || !result.truncated} onClick={() => void openTable({ schema: active.browse!.schema, name: active.browse!.table, kind: 'table' }, { offset: active.browse!.offset + PAGE })}>
                  {t('pagination.loadMoreCount', { count: PAGE })}
                </Button>
              </div>
            ) : result.pageId ? (
              <div className="oq-pagination-actions">
                <span className="oq-pagination-cursor">{t('pagination.cursorActive')}</span>
                <Button size="sm" variant="secondary" disabled={running} onClick={() => void loadMore()}>
                  {t('pagination.loadMoreCount', { count: Math.min(PAGE, maxRows) })}
                </Button>
              </div>
            ) : (
              <span className="oq-pagination-cursor">{t('pagination.allLoaded')}</span>
            )}
          </footer>
        )}
      </div>
    </div>
  </div>
}

const COPY_FORMATS: CopyFormat[] = ['csv', 'tsv', 'json', 'markdown', 'insert']

/** What a statement without rows did: its command tag and the rows it touched. */
function commandSummary(result: SqlResult): string {
  const command = result.command ?? tq('workbench.done')
  return result.affectedRows === undefined ? command : `${command} · ${tq('workbench.affected', { count: result.affectedRows, formatted: formatNumber(result.affectedRows) })}`
}

function summary(result: SqlResult, browse: Browse | null): string {
  const took = formatMs(result.durationMs)
  if (browse) {
    const range = tq('workbench.range', { from: formatNumber(browse.offset + 1), to: formatNumber(browse.offset + result.rowCount) })
    return `${result.totalRows !== undefined ? tq('workbench.rangeOf', { range, total: formatNumber(result.totalRows) }) : range} · ${took}`
  }
  if (result.columns.length === 0) return `${commandSummary(result)} · ${took}`
  const rows = tq('common.rows', { count: result.rowCount, formatted: formatNumber(result.rowCount) })
  const more = !result.truncated ? '' : result.limitedBy === 'bytes' ? ` ${tq('workbench.cutBytes')}`
    : result.pageId ? ` · ${tq('workbench.moreAvailable')}` : result.rowCount >= MAX_GRID_ROWS ? ` ${tq('workbench.gridFull', { max: formatNumber(MAX_GRID_ROWS) })}` : ` ${tq('workbench.limited')}`
  return `${rows}${more} · ${took}`
}

function DefinitionPanel({ connection, schema, name, kind, onOpen }: { connection: OxeQueryConnection; schema: string; name: string; kind?: string; onOpen: (sql: string) => void }): ReactElement {
  const { t } = useTranslation('oxequery')
  const [open, setOpen] = useState(false)
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState('')
  // Not keyed by the table: replacing a keyed sibling here left the old panel in the page. The state is reset instead,
  // while rendering the other table (OXE-322), not in an effect after it.
  const objectKey = `${schema}.${name}`
  const [shownObject, setShownObject] = useState(objectKey)
  if (shownObject !== objectKey) {
    setShownObject(objectKey)
    setOpen(false); setText(null); setError('')
  }
  useEffect(() => {
    if (!open || text !== null) return
    let alive = true
    const objectKind = kind && kind.includes('view') ? 'view' : 'table'
    oq('sql.definition', { connectionId: connection.id, kind: objectKind, schema, name }).then(value => { if (alive) setText(value.text) }, cause => { if (alive) setError(errorMessage(cause)) })
    return () => { alive = false }
  }, [open, text, connection.id, schema, name, kind])
  return <section className="oq-columns" aria-label={t('definition.label')}>
    <button type="button" className="oq-disclosure" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      {open ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}{t('definition.title')}</button>
    {open && <div className="oq-columns-grid">
      {error ? <ErrorState compact title={t('definition.failed')} message={error} /> : text === null ? <LoadingState label={t('definition.loading')} />
        : <><pre className="oq-sql-preview">{text}</pre>
          <div className="oq-staged-actions"><button type="button" onClick={() => copy(text, t('definition.copied'), t('definition.copiedDone'))}>{t('common.copy')}</button><button type="button" onClick={() => onOpen(text)}>{t('definition.openInTab')}</button></div></>}
    </div>}
  </section>
}

function ColumnsPanel({ details }: { details: SqlTableDetails }): ReactElement {
  const { t } = useTranslation('oxequery')
  const [open, setOpen] = useState(false)
  return <section className="oq-columns" aria-label={t('columns.label')}>
    <button type="button" className="oq-disclosure" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      {open ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}{t('columns.title', { columns: t('columns.columns', { count: details.columns.length }), indexes: t('columns.indexes', { count: details.indexes.length }) })}</button>
    {open && <div className="oq-columns-grid">
      <table><thead><tr><th>{t('columns.column')}</th><th>{t('columns.type')}</th><th>{SQL_NULL}</th><th>{t('columns.default')}</th></tr></thead>
        <tbody>{details.columns.map(column => <tr key={column.name}><td>{column.primaryKey ? '🔑 ' : ''}{column.name}</td><td>{column.type}</td><td>{column.nullable ? t('common.yes') : t('common.no')}</td><td>{column.default ?? ''}</td></tr>)}</tbody></table>
      {details.indexes.length > 0 && <ul>{details.indexes.map(index => <li key={index.name} title={index.definition}>{index.name}{index.primary ? ` · ${t('columns.primary')}` : index.unique ? ` · ${t('columns.unique')}` : ''}</li>)}</ul>}
    </div>}
  </section>
}
