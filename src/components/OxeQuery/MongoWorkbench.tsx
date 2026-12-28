import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronRight, Copy, Database, Gauge, Pencil, Play, Plus, RefreshCw, Search, Square, Trash2 } from 'lucide-react'
import type { MongoCollectionInfo, MongoDatabaseInfo, MongoExplainSummary, MongoResult, OxeQueryConnection } from '../../../shared/types/oxequery'
import { describeMongoQuery, parseMongoQuery, stringifyMongoQuery } from '../../../shared/mongoQueryText'
import { OxeQueryClientError, errorMessage, oq } from './client'
import { nameMatches } from '../../../shared/oxequerySafety'
import { messageKey, messageValues } from '../../../shared/messages'
import { ExportButton } from './TableEditor'
import { ImportButton } from './ImportDialog'
import { LibraryMenu } from './LibraryMenu'
import { ReconnectBar } from './ReconnectBar'
import { AskAgent } from './AskAgent'
import { QueryError } from './QueryError'
import { looksLikeLostConnection } from './workbench-model'
import { useConnectionSafety } from './useConnectionSafety'
import { MongoInsights } from './MongoInsights'
import { DocumentTree, ExplainCard } from './MongoPanels'
import { PAGE_SIZES, cloneDocument, documentLabel, jsonProblem, prettyDocument } from './mongo-model'
import { flattenDocuments } from './mongo-view'
import { ResultGrid } from './ResultGrid'
import { FieldError, Kbd, SegmentedControl, Select, TextArea, TextField } from '../../ui/Field'
import { formatChord } from '../../keyboard/chords'
import { Button, IconButton } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { mongoWritePreview } from './confirm-statements'
import { MongoWriteDetails } from './ConfirmStatements'
import { Splitter } from '../../ui/Splitter'
import { QueryExplorer } from './QueryExplorer'
import { MONGO_INPUTS_HEIGHT, RESULTS_MIN_HEIGHT, TREE_WIDTH, useHeight, useOxeQueryLayout } from './oxequery-layout.store'
import { Dialog } from '../../ui/Overlay'
import { EmptyState, ErrorState } from '../../ui/Display'
import { copyText, formatMs, tq } from './catalog'
import { formatNumber } from '../../utils/formatTime'

// Dialogs are only needed when opened: they load on first use and stay out of the workbench's own chunk.
const BulkPanel = lazy(() => import('./MongoDialogs').then(module => ({ default: module.BulkPanel })))
const CollectionDialog = lazy(() => import('./MongoDialogs').then(module => ({ default: module.CollectionDialog })))

type Mode = 'find' | 'aggregate'
type View = 'documents' | 'tree' | 'table'
type Target = { database: string; collection: string }
type CollectionDialogState = { kind: 'create'; database: string } | { kind: 'rename'; database: string; collection: string } | { kind: 'drop'; database: string; collection: string }

function copy(text: string, what = tq('workbench.copiedText'), done = tq('workbench.copiedTextDone')): void {
  void copyText(text, what, done)
}

/** The toolbar above the query fields, which their height does not include. */
const INPUTS_CHROME = 50

export function MongoWorkbench({ connection }: { connection: OxeQueryConnection }): ReactElement {
  const { t } = useTranslation('oxequery')
  const { t: tMain, i18n } = useTranslation('main')
  const layout = useOxeQueryLayout()
  // What main says the connection allows (its own settings lowered by environment limits and organization policy).
  const safety = useConnectionSafety(connection)
  const policyReadOnly = safety.readOnlyBy === 'policy'
  const badge = <span className="oq-badge" data-readonly={safety.readOnly} data-policy={policyReadOnly ? 'true' : undefined} title={policyReadOnly ? t('workbench.readOnlyPolicyTitle') : safety.readOnly ? t('workbench.readOnlyTitle') : t('workbench.readWriteTitle')}>{policyReadOnly ? t('workbench.readOnlyPolicy') : safety.readOnly ? t('common.readOnly') : t('common.readWrite')}</span>
  const main = useRef<HTMLDivElement>(null)
  const mainHeight = useHeight(main)
  const [databases, setDatabases] = useState<MongoDatabaseInfo[]>([])
  const [collections, setCollections] = useState<Record<string, MongoCollectionInfo[]>>({})
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [target, setTarget] = useState<Target | null>(null)
  const [mode, setMode] = useState<Mode>('find')
  const [filter, setFilter] = useState('{}')
  const [projection, setProjection] = useState('')
  const [sort, setSort] = useState('')
  const [pipeline, setPipeline] = useState('[\n  { "$match": {} }\n]')
  const [limit, setLimit] = useState(50)
  const [skip, setSkip] = useState(0)
  const [result, setResult] = useState<MongoResult | null>(null)
  const [error, setError] = useState('')
  const [running, setRunning] = useState(false)
  const [view, setView] = useState<View>('documents')
  const [explain, setExplain] = useState<MongoExplainSummary | null>(null)
  const [libraryTick, setLibraryTick] = useState(0)
  const [bulk, setBulk] = useState(false)
  const [dialog, setDialog] = useState<CollectionDialogState | null>(null)
  const [search, setSearch] = useState('')
  const table = view === 'table' && result ? flattenDocuments(result.documents) : null
  // `original` is the document as it was read (null for a new one); it is sent back so a concurrent change is detected.
  const [editing, setEditing] = useState<{ original: string | null; text: string; mode: 'edit' | 'delete' } | null>(null)
  const [writeError, setWriteError] = useState('')
  /** `typed`: production, so main waits for the connection's name before it changes anything. */
  const [confirm, setConfirm] = useState<{ reasons: string[]; typed: boolean } | null>(null)
  const [typedName, setTypedName] = useState('')
  const [writing, setWriting] = useState(false)

  const problems = useMemo(() => mode === 'find'
    ? { filter: jsonProblem(filter, 'object', true), projection: jsonProblem(projection, 'object', true), sort: jsonProblem(sort, 'object', true), pipeline: null }
    : { filter: null, projection: null, sort: null, pipeline: jsonProblem(pipeline, 'array') }, [mode, filter, projection, sort, pipeline])
  const invalid = Object.values(problems).some(problem => problem !== null)

  const loadDatabases = useCallback(async (): Promise<void> => {
    try { setDatabases(await oq('mongo.databases', { connectionId: connection.id })) } catch (cause) { setError(errorMessage(cause)) }
  }, [connection.id])
  useEffect(() => { void loadDatabases() }, [loadDatabases])

  const loadCollections = useCallback(async (database: string): Promise<void> => {
    try {
      const list = await oq('mongo.collections', { connectionId: connection.id, database })
      setCollections(value => ({ ...value, [database]: list }))
    } catch (cause) { setError(errorMessage(cause)) }
  }, [connection.id])

  const toggle = (database: string): void => {
    setOpen(current => {
      const next = new Set(current)
      if (next.has(database)) next.delete(database)
      else { next.add(database); if (!collections[database]) void loadCollections(database) }
      return next
    })
  }

  const run = useCallback(async (nextSkip = 0): Promise<void> => {
    if (!target) return
    setRunning(true); setError(''); setSkip(nextSkip); setExplain(null)
    try {
      setResult(mode === 'find'
        ? await oq('mongo.find', { connectionId: connection.id, ...target, filter, projection, sort, limit, skip: nextSkip })
        : await oq('mongo.aggregate', { connectionId: connection.id, ...target, pipeline, limit, skip: nextSkip }))
      setLibraryTick(value => value + 1)
    } catch (cause) {
      setResult(null)
      setError(cause instanceof OxeQueryClientError && cause.code === 'cancelled' ? t('mongo.cancelled') : errorMessage(cause))
    } finally { setRunning(false) }
  }, [connection.id, filter, limit, mode, pipeline, projection, sort, target, t])

  const cancel = async (): Promise<void> => {
    try { if (!(await oq('mongo.cancel', { connectionId: connection.id })).cancelled) setError(t('mongo.cancelFailed')) } catch (cause) { setError(errorMessage(cause)) }
  }

  const explainQuery = async (): Promise<void> => {
    if (!target) return
    setRunning(true); setError('')
    try {
      setExplain(await oq('mongo.explain', { connectionId: connection.id, ...target, kind: mode, ...(mode === 'find' ? { filter, projection, sort } : { pipeline }), verbosity: 'executionStats' }))
    } catch (cause) { setError(errorMessage(cause)) } finally { setRunning(false) }
  }

  const select = (database: string, collection: string): void => {
    setTarget({ database, collection }); setResult(null); setError(''); setSkip(0); setExplain(null)
  }

  useEffect(() => { if (target) void run(0) }, [target]) // eslint-disable-line react-hooks/exhaustive-deps

  const queryText = target ? stringifyMongoQuery({ kind: mode, ...target, ...(mode === 'find' ? { filter, projection, sort } : { pipeline }) }) : ''
  const pick = (text: string): void => {
    const query = parseMongoQuery(text)
    if (!query) return
    setMode(query.kind); setFilter(query.filter ?? '{}'); setProjection(query.projection ?? ''); setSort(query.sort ?? ''); setPipeline(query.pipeline ?? '[\n  { "$match": {} }\n]')
    if (target?.database !== query.database || target.collection !== query.collection) select(query.database, query.collection)
  }

  /** Opens the edit or delete form; a document too large to be listed is fetched whole first. */
  const openDocument = async (index: number, listed: string, kind: 'edit' | 'delete' | 'clone'): Promise<void> => {
    setWriteError(''); setConfirm(null)
    if (kind === 'clone') { setEditing({ original: null, text: cloneDocument(listed), mode: 'edit' }); return }
    let original = listed
    const large = result?.oversized?.find(entry => entry.index === index)
    if (large && target) {
      try { original = (await oq('mongo.document', { connectionId: connection.id, database: target.database, collection: target.collection, id: large.id })).text }
      catch (cause) { setError(errorMessage(cause)); return }
    }
    setEditing({ original, text: kind === 'edit' ? prettyDocument(original) : '', mode: kind })
  }

  const write = async (confirmed = false, confirmName?: string): Promise<void> => {
    if (!target || !editing) return
    setWriting(true); setWriteError('')
    try {
      const op = editing.mode === 'delete' ? 'delete' : editing.original === null ? 'insert' : 'replace'
      await oq('mongo.write', {
        connectionId: connection.id, ...target, op, confirmed, ...(confirmName !== undefined ? { confirmName } : {}),
        ...(op === 'delete' ? {} : { document: editing.text }),
        ...(editing.original !== null ? { expected: editing.original } : {})
      })
      setEditing(null); setConfirm(null); setTypedName('')
      void run(skip)
    } catch (cause) {
      if (cause instanceof OxeQueryClientError && (cause.code === 'confirm' || cause.code === 'confirm-name')) {
        const tm = tMain as unknown as (key: string, values: Record<string, string>) => string
        const reasons = cause.reasonCodes.length ? cause.reasonCodes.map(message => tm(messageKey(message.code), messageValues(message, i18n.language))) : cause.reasons
        setConfirm({ reasons, typed: cause.code === 'confirm-name' })
      }
      else setWriteError(cause instanceof OxeQueryClientError && cause.code === 'conflict' ? `${cause.message} ${t('mongo.conflict')}` : errorMessage(cause))
    } finally { setWriting(false) }
  }

  const needle = search.trim().toLowerCase()
  const more = result?.truncated === true
  // The query fields are as tall as they were dragged, but the results keep their minimum height.
  const inputsMax = Math.max(MONGO_INPUTS_HEIGHT.min, mainHeight - RESULTS_MIN_HEIGHT - INPUTS_CHROME)
  const inputsHeight = mainHeight ? Math.min(layout.mongoInputsHeight, inputsMax) : layout.mongoInputsHeight
  return <div className="oq-workbench" style={{ '--oq-tree-width': `${layout.treeWidth}px` } as CSSProperties}>
    <QueryExplorer connectionId={connection.id}>
      <nav className="oq-tree oq-mtree" aria-label={t('server.databases')}>
        <div className="oq-tree-head">
          <label className="oq-tree-search"><Search size={12} aria-hidden="true" /><input type="search" data-oq-action="searchObjects" aria-label={t('mongo.filterCollections')} placeholder={t('mongo.filterCollections')} value={search} onChange={event => setSearch(event.target.value)} /></label>
          <IconButton size="sm" variant="ghost" label={t('mongo.refresh')} title={t('common.refresh')} icon={<RefreshCw size={13} aria-hidden="true" />} onClick={() => { setCollections({}); void loadDatabases(); for (const database of open) void loadCollections(database) }} />
        </div>
        <div className="oq-mtree-body">
          {databases.map(database => {
            const list = (collections[database.name] ?? []).filter(collection => !needle || collection.name.toLowerCase().includes(needle))
            const expanded = open.has(database.name) || (needle !== '' && list.length > 0)
            return <div key={database.name}>
              <div className="oq-mnode-row">
                <button type="button" className="oq-mnode" aria-expanded={expanded} onClick={() => toggle(database.name)}>
                  {expanded ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}{database.name}</button>
                {!safety.readOnly && <IconButton size="sm" variant="ghost" label={t('mongo.newCollectionIn', { database: database.name })} title={t('mongo.newCollection')} icon={<Plus size={12} aria-hidden="true" />} onClick={() => setDialog({ kind: 'create', database: database.name })} />}
              </div>
              {expanded && list.map(collection => <div key={collection.name} className="oq-mleaf">
                <button type="button" aria-pressed={target?.database === database.name && target.collection === collection.name} onClick={() => select(database.name, collection.name)}>{collection.name}<small>{collection.type === 'collection' ? '' : collection.type}</small></button>
                {!safety.readOnly && collection.type === 'collection' && <span className="oq-mleaf-actions">
                  <IconButton size="sm" variant="ghost" label={t('mongo.renameNamed', { name: collection.name })} title={t('common.rename')} icon={<Pencil size={11} aria-hidden="true" />} onClick={() => setDialog({ kind: 'rename', database: database.name, collection: collection.name })} />
                  <IconButton size="sm" variant="ghost" label={t('mongo.dropNamed', { name: collection.name })} title={t('mongo.drop')} icon={<Trash2 size={11} aria-hidden="true" />} onClick={() => setDialog({ kind: 'drop', database: database.name, collection: collection.name })} />
                </span>}
              </div>)}
            </div>
          })}
          {databases.length === 0 && !error && <EmptyState compact title={t('mongo.noDatabases')} />}
        </div>
      </nav>
      <Splitter orientation="vertical" label={t('mongo.treeWidth')} value={layout.treeWidth} min={TREE_WIDTH.min} max={TREE_WIDTH.max} defaultValue={TREE_WIDTH.default} onChange={treeWidth => layout.set({ treeWidth })} />
    </QueryExplorer>
    <div className="oq-workbench-main" ref={main}>
      {!target ? <div className="oq-placeholder">{policyReadOnly && badge}<EmptyState icon={<Database size={20} />} title={t('mongo.pickTitle')}>{t('mongo.pickText')}</EmptyState>{error && <QueryError error={{ message: error }} />}</div> : <>
        <div className="oq-editor-toolbar">
          <strong>{target.database}.{target.collection}</strong>
          <div role="group" aria-label={t('mongo.queryType')} className="oq-segment">
            <Button size="sm" variant={mode === 'find' ? 'secondary' : 'ghost'} aria-pressed={mode === 'find'} onClick={() => setMode('find')}>{t('mongo.find')}</Button>
            <Button size="sm" variant={mode === 'aggregate' ? 'secondary' : 'ghost'} aria-pressed={mode === 'aggregate'} onClick={() => setMode('aggregate')}>{t('mongo.aggregate')}</Button>
          </div>
          {running ? <Button size="sm" icon={<Square size={13} aria-hidden="true" />} onClick={() => void cancel()}>{t('common.cancel')}</Button>
            : <Button size="sm" variant="primary" icon={<Play size={13} aria-hidden="true" />} disabled={invalid} title={t('workbench.runTitle')} onClick={() => void run(0)}>{t('common.run')}<span className="oq-run-key" aria-hidden="true"><Kbd>{formatChord('Mod+Enter')}</Kbd></span></Button>}
          <Button size="sm" icon={<Gauge size={13} aria-hidden="true" />} disabled={running || invalid} title={t('mongo.explainTitle')} onClick={() => void explainQuery()}>{t('workbench.explain')}</Button>
          <label className="oq-inline">{t('workbench.limit')} <Select className="oq-select" aria-label={t('mongo.perPage')} value={limit} onChange={event => setLimit(Number(event.target.value))}>{PAGE_SIZES.map(size => <option key={size} value={size}>{size}</option>)}</Select></label>
          <span className="oq-spacer" />
          {badge}
          <LibraryMenu connection={connection} currentSql={queryText} refreshKey={libraryTick} onPick={pick} describe={describeMongoQuery} />
          <AskAgent hasError={Boolean(error)} hasPlan={false} context={{
            connectionName: connection.name, engine: 'mongodb', environment: connection.environment,
            sql: mode === 'find' ? `db.${target.collection}.find(${filter.trim() || '{}'}${projection.trim() ? `, ${projection.trim()}` : ''})${sort.trim() ? `.sort(${sort.trim()})` : ''}` : `db.${target.collection}.aggregate(${pipeline.trim()})`,
            ...(error ? { errorMessage: error } : {}), tables: [`${target.database}.${target.collection}`]
          }} />
        </div>
        <div className="oq-mongo-inputs" style={{ height: inputsHeight }} onKeyDown={event => {
          // Ctrl+Enter (Cmd+Enter) in any JSON field runs the query, as in the SQL editor.
          if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key === 'Enter') { event.preventDefault(); if (!running && !invalid) void run(0) }
        }}>
          {mode === 'find' ? <>
            <label>{t('mongo.filter')}<textarea aria-label={t('mongo.filter')} aria-invalid={problems.filter ? true : undefined} aria-describedby={problems.filter ? 'oq-mongo-filter-error' : undefined} spellCheck={false} value={filter} onChange={event => setFilter(event.target.value)} rows={3} />{problems.filter && <FieldError id="oq-mongo-filter-error" className="oq-field-error">{problems.filter}</FieldError>}</label>
            <label>{t('mongo.projection')}<textarea aria-label={t('mongo.projection')} aria-invalid={problems.projection ? true : undefined} aria-describedby={problems.projection ? 'oq-mongo-projection-error' : undefined} spellCheck={false} value={projection} onChange={event => setProjection(event.target.value)} rows={3} placeholder='{ "field": 1 }' />{problems.projection && <FieldError id="oq-mongo-projection-error" className="oq-field-error">{problems.projection}</FieldError>}</label>
            <label>{t('mongo.sort')}<textarea aria-label={t('mongo.sort')} aria-invalid={problems.sort ? true : undefined} aria-describedby={problems.sort ? 'oq-mongo-sort-error' : undefined} spellCheck={false} value={sort} onChange={event => setSort(event.target.value)} rows={3} placeholder='{ "createdAt": -1 }' />{problems.sort && <FieldError id="oq-mongo-sort-error" className="oq-field-error">{problems.sort}</FieldError>}</label>
          </> : <label className="oq-mongo-wide">{t('mongo.pipeline')}<textarea aria-label={t('mongo.pipeline')} aria-invalid={problems.pipeline ? true : undefined} aria-describedby={problems.pipeline ? 'oq-mongo-pipeline-error' : undefined} spellCheck={false} value={pipeline} onChange={event => setPipeline(event.target.value)} rows={7} />{problems.pipeline && <FieldError id="oq-mongo-pipeline-error" className="oq-field-error">{problems.pipeline}</FieldError>}</label>}
        </div>
        <Splitter orientation="horizontal" label={t('mongo.inputsHeight')} value={inputsHeight} min={MONGO_INPUTS_HEIGHT.min} max={inputsMax} defaultValue={MONGO_INPUTS_HEIGHT.default} onChange={height => layout.set({ mongoInputsHeight: height })} />
        {error && <QueryError error={{ message: error }}>{looksLikeLostConnection(error) && <ReconnectBar connection={connection} onReconnected={() => void run(0)} />}</QueryError>}
        {explain && <ExplainCard explain={explain} onClose={() => setExplain(null)} />}
        <div className="oq-results">
          <div className="oq-results-bar">
            {result ? <span>{documentsSummary(result, skip, more)}</span> : <span className="oq-muted">{running ? t('workbench.running') : t('workbench.resultsHere')}</span>}
            <span className="oq-spacer" />
            <Button size="sm" disabled={running || skip === 0} onClick={() => void run(Math.max(0, skip - limit))}>{t('common.previous')}</Button>
            <Button size="sm" disabled={running || !more} onClick={() => void run(skip + limit)}>{t('common.next')}</Button>
            <SegmentedControl label={t('mongo.resultView')} value={view} onChange={setView}
              options={(['documents', 'tree', 'table'] as const).map(name => ({ value: name, label: t(`mongo.view.${name}`) }))} />
            {result && <Button size="sm" onClick={() => copy(`[${result.documents.join(',\n')}]`, t('mongo.copiedDocuments'), t('mongo.copiedDocumentsDone'))}>{t('mongo.copyJson')}</Button>}
            <ExportButton connection={connection} label={t('export.collection')} source={{ kind: 'collection', ...target, ...(mode === 'find' && filter.trim() && filter.trim() !== '{}' && !problems.filter ? { filter } : {}) }} />
            <ImportButton connection={connection} target={{ kind: 'collection', ...target }} onImported={() => void run(0)} />
            {!safety.readOnly && <Button size="sm" icon={<Plus size={13} aria-hidden="true" />} onClick={() => { setWriteError(''); setConfirm(null); setEditing({ original: null, text: '{\n  \n}', mode: 'edit' }) }}>{t('mongo.newDocument')}</Button>}
            {!safety.readOnly && mode === 'find' && <Button size="sm" onClick={() => setBulk(true)}>{t('mongo.changeMany')}</Button>}
          </div>
          <MongoInsights connection={connection} database={target.database} collection={target.collection} />
          {editing && <Dialog size="lg" closeLabel={t('common.close')} onClose={() => { if (!writing) { setEditing(null); setConfirm(null); setWriteError('') } }}
            title={editing.mode === 'delete' ? t('mongo.deleteTitle') : editing.original === null ? t('mongo.newDocument') : t('mongo.editDocument')}
            description={editing.mode === 'delete' ? t('mongo.deleteDescription') : t('mongo.ejsonDescription')}
            footer={<>
              <Button disabled={writing} onClick={() => { setEditing(null); setConfirm(null); setWriteError('') }}>{t('common.cancel')}</Button>
              <Button variant={editing.mode === 'delete' ? 'danger' : 'primary'} loading={writing} onClick={() => void write(false)}>
                {editing.mode === 'delete' ? t('common.delete') : editing.original === null ? t('mongo.insert') : t('common.save')}</Button>
            </>}>
            <div className="oq-scope">{editing.mode === 'edit' && <TextArea mono aria-label={t('mongo.documentEjson')} spellCheck={false} rows={14} value={editing.text} onChange={event => setEditing({ ...editing, text: event.target.value })} />}
            {editing.mode === 'delete' && <pre className="oq-doc-preview">{prettyDocument(editing.original ?? '')}</pre>}
            {writeError && <ErrorState compact title={t('mongo.writeFailed')} message={writeError} />}</div>
            {confirm && <ConfirmDialog danger title={t('mongo.confirmTitle')} confirmLabel={t('common.confirm')} cancelLabel={t('common.cancel')} busy={writing}
              confirmDisabled={confirm.typed && !nameMatches(typedName, connection.name)}
              description={connection.environment === 'prod' ? t('workbench.confirm.production') : t('mongo.confirmCheck')}
              onCancel={() => { setConfirm(null); setTypedName('') }} onConfirm={() => void write(true, confirm.typed ? typedName.trim() : undefined)}>
              <ul>{confirm.reasons.map(item => <li key={item}>{item}</li>)}</ul>
              {target && <MongoWriteDetails preview={mongoWritePreview({ op: editing.mode === 'delete' ? 'delete' : editing.original === null ? 'insert' : 'replace', ...target, original: editing.original, document: editing.mode === 'delete' ? null : editing.text })} />}
              {confirm.typed && <TextField label={t('workbench.confirm.typeName', { name: connection.name })} value={typedName} autoComplete="off" spellCheck={false} mono
                onChange={event => setTypedName(event.target.value)} />}
            </ConfirmDialog>}
          </Dialog>}
          {table ? <div className="oq-results-body"><ResultGrid columns={table.columns} rows={table.rows} onCopy={copy} /></div>
            : <div className="oq-documents">{result?.documents.map((document, index) => <details key={index} open={index < 3}>
              <summary>{documentLabel(document)}{!safety.readOnly && <span className="oq-doc-actions">
                <IconButton size="sm" variant="ghost" label={t('mongo.editDocument')} title={t('mongo.editDocument')} icon={<Pencil size={12} aria-hidden="true" />} onClick={event => { event.preventDefault(); void openDocument(index, document, 'edit') }} />
                <IconButton size="sm" variant="ghost" label={t('mongo.cloneDocument')} title={t('mongo.cloneDocument')} icon={<Copy size={12} aria-hidden="true" />} onClick={event => { event.preventDefault(); void openDocument(index, document, 'clone') }} />
                <IconButton size="sm" variant="ghost" label={t('mongo.deleteDocument')} title={t('mongo.deleteDocument')} icon={<Trash2 size={12} aria-hidden="true" />} onClick={event => { event.preventDefault(); void openDocument(index, document, 'delete') }} />
              </span>}</summary>{view === 'tree' ? <DocumentTree text={document} /> : <pre>{prettyDocument(document)}</pre>}</details>)}</div>}
        </div>
      </>}
    </div>
    <Suspense fallback={null}>
    {bulk && target && <BulkPanel connection={connection} database={target.database} collection={target.collection} filter={filter} onClose={() => setBulk(false)} onDone={() => void run(0)} />}
    {dialog && <CollectionDialog connection={connection} mode={dialog} onClose={() => setDialog(null)} onDone={(name?: string) => {
      void loadCollections(dialog.database)
      if (dialog.kind === 'drop' && target?.database === dialog.database && target.collection === dialog.collection) { setTarget(null); setResult(null) }
      if (dialog.kind === 'create' && name) select(dialog.database, name)
      if (dialog.kind === 'rename' && name && target?.collection === dialog.collection) select(dialog.database, name)
    }} />}
    </Suspense>
  </div>
}

/** "1–50 documents of 120 (more available) · 4 ms" in the language on screen. */
function documentsSummary(result: MongoResult, skip: number, more: boolean): string {
  const shown = result.documents.length
  const count = skip > 0 ? tq('mongo.range', { from: formatNumber(skip + 1), to: formatNumber(skip + shown), count: shown }) : tq('mongo.documents', { count: shown, formatted: formatNumber(shown) })
  const total = result.total !== undefined ? ` ${tq('mongo.ofTotal', { total: formatNumber(result.total) })}` : ''
  return `${count}${total}${more ? ` ${tq('mongo.more')}` : ''} · ${formatMs(result.durationMs)}`
}
