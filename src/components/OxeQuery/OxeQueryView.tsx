import { Suspense, lazy, useEffect, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Database, HardDrive, Leaf, Plus, ShieldCheck, X } from 'lucide-react'
import type { OxeQueryConnection } from '../../../shared/types/oxequery'
import { workbenchChunk } from './workbenchChunks'
import { AnchoredMenu, InfoHint } from '../../ui'
import { Badge, EmptyState, LoadingState } from '../../ui/Display'
import { Button, IconButton } from '../../ui/Button'
import { SergipeModeStage } from '../Branding/SergipeModeStage'
import { chunk, lazyFrom } from '../../lib/chunk'
import { SHARED_PANEL_CHUNKS } from '../../lib/panelChunks'
import { ErrorBoundary } from '../common/ErrorBoundary'
import { useOxeQueryCatalog } from './catalog'
import { useOxeQueryStore, type OxeQueryTab } from './oxequery.store'
import { useWorkspaceSqliteFiles } from './useWorkspaceSqliteFiles'
import { agentAccessLabel } from './agentAccessLabel'
import { useQueryTabs } from './useQueryTabs'
import './OxeQuery.css'

// Load only the selected engine. Resolve it directly on this tab rather than
// suspending the whole surface or waiting for a fallback reveal timer.
function ConnectionWorkbench({ connection }: { connection: OxeQueryConnection }): ReactElement {
  const { t } = useTranslation('oxequery')
  const source = workbenchChunk(connection.engine)
  const [Editor, setEditor] = useState(() => source.get())
  const [failure, setFailure] = useState<Error>()
  useEffect(() => {
    if (Editor) return
    let current = true
    void source.load().then(component => {
      if (current) setEditor(() => component)
    }, error => {
      if (current) setFailure(error instanceof Error ? error : new Error(String(error)))
    })
    return () => { current = false }
  }, [source, Editor])
  if (failure) throw failure
  return Editor ? <Editor connection={connection} /> : <LoadingState label={t('common.loading')} />
}

const ConnectionDialog = lazyFrom(chunk(() => import('./ConnectionDialog')), module => module.ConnectionDialog)
const ActivityPanel = lazyFrom(SHARED_PANEL_CHUNKS.activity, module => module.ActivityPanel)
const NewDatabaseDialog = lazy(() => import('./NewDatabaseDialog').then(module => ({ default: module.NewDatabaseDialog })))

/** Main area of the OxeQuery mode: one tab per opened connection, plus agent activity when asked for. */
export function OxeQueryView({ active }: { active: boolean }): ReactElement {
  useOxeQueryCatalog()
  const { t } = useTranslation('oxequery')
  const tabs = useOxeQueryStore(state => state.tabs)
  const activeTab = useOxeQueryStore(state => state.activeTab)
  const connections = useOxeQueryStore(state => state.connections)
  const setActiveTab = useOxeQueryStore(state => state.setActiveTab)
  const closeTab = useOxeQueryStore(state => state.closeTab)
  const closeOtherTabs = useOxeQueryStore(state => state.closeOtherTabs)
  const closeTabsToRight = useOxeQueryStore(state => state.closeTabsToRight)
  const dialogOpen = useOxeQueryStore(state => state.dialog.open)
  const newDatabase = useOxeQueryStore(state => state.newDatabaseOpen)
  const detectedSqliteFiles = useWorkspaceSqliteFiles(active && tabs.length === 0)
  const [tabMenuId, setTabMenuId] = useState<string | null>(null)
  const navigation = useQueryTabs(tabs.findIndex(tab => tab.id === activeTab))
  const close = (id: string): void => {
    navigation.focusAfterClose()
    closeTab(id)
  }
  // Where the right click happened; undefined when the keyboard opened the menu.
  const [tabMenuPoint, setTabMenuPoint] = useState<{ x: number; y: number } | undefined>(undefined)

  useEffect(() => { if (active) void useOxeQueryStore.getState().refreshConnections() }, [active])

  const currentTab = tabs.find(tab => tab.id === activeTab)
  const activeConnection = currentTab?.kind === 'connection'
    ? connections.find(item => item.id === currentTab.connectionId)
    : undefined

  const titleOf = (tab: OxeQueryTab): string => tab.kind === 'connection' ? tab.title : t('view.tab.activity')
  return <div className="oq-view" aria-label="Query">
    {tabs.length > 0 && <div className="oq-tabs-bar">
      <div ref={navigation.list} onKeyDown={navigation.onKeyDown} className="oq-tabs" role="tablist" aria-label={t('view.openViews')}>
        {tabs.map((tab, index) => <span key={tab.id} className="oq-tab" data-tab-id={tab.id} data-active={tab.id === activeTab} data-color={tab.kind === 'connection' ? connections.find(item => item.id === tab.connectionId)?.color || undefined : undefined}
          data-environment={tab.kind === 'connection' ? connections.find(item => item.id === tab.connectionId)?.environment : undefined}
          onContextMenu={event => { event.preventDefault(); setTabMenuPoint({ x: event.clientX, y: event.clientY }); setTabMenuId(tab.id) }}>
          <button type="button" {...navigation.tab(index)} title={titleOf(tab)} data-oq-tab={tab.kind} onClick={() => setActiveTab(tab.id)}
            onKeyDown={event => { if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) { event.preventDefault(); setTabMenuPoint(undefined); setTabMenuId(tab.id) } }}><span>{titleOf(tab)}</span></button>
          <IconButton size="sm" variant="ghost" label={t('view.closeTab', { name: titleOf(tab) })} title={t('view.closeTab', { name: titleOf(tab) })} className="oq-tab-close" tabIndex={tab.id === activeTab ? 0 : -1} icon={<X size={12} aria-hidden="true" />} onClick={() => close(tab.id)} />
          {tabMenuId === tab.id && <AnchoredMenu open point={tabMenuPoint} onOpenChange={open => { if (!open) setTabMenuId(null) }} label={t('contextMenu.tabLabel', { name: titleOf(tab) })}
            items={[
              { label: t('common.close'), icon: <X size={14} aria-hidden="true" />, onSelect: () => close(tab.id) },
              { label: t('contextMenu.closeOthers'), disabled: tabs.length <= 1, onSelect: () => closeOtherTabs(tab.id) },
              { label: t('contextMenu.closeToRight'), disabled: index >= tabs.length - 1, onSelect: () => closeTabsToRight(tab.id) }
            ]}
            returnFocus={() => [...(navigation.list.current?.querySelectorAll<HTMLElement>('[data-tab-id]') ?? [])].find(el => el.dataset.tabId === tab.id)?.querySelector<HTMLElement>('[role="tab"]') ?? null} />}
        </span>)}
      </div>
      {activeConnection && <div className="oq-view-meta">
        <span>{t(agentAccessLabel(activeConnection))}</span>
        <span className="oq-env-pill" data-env={activeConnection.environment}>{t(`environment.short.${activeConnection.environment}`)}</span>
      </div>}
    </div>}
    <div className="oq-panels">
      {tabs.length === 0 && <div className="oq-panel oq-welcome"><SergipeModeStage mascot="velho-chico" modeLabel="Query" /><EmptyState icon={<Database size={22} aria-hidden="true" />}
        title={<span className="oq-title-with-hint"><span>{t('welcome.title')}</span><InfoHint content={connections.length ? t('welcome.textSaved') : t('welcome.text')} /></span>}
        actions={<>
          <Button variant="primary" icon={<Plus size={13} aria-hidden="true" />} ref={navigation.fallback} data-oq-action="newConnection" onClick={() => useOxeQueryStore.getState().openDialog(null)}>{t('connections.new')}</Button>
          <Button icon={<Database size={13} aria-hidden="true" />} title={t('welcome.newDatabaseTitle')} onClick={() => useOxeQueryStore.getState().setNewDatabaseOpen(true)}>{t('welcome.newDatabase')}</Button>
        </>} />
        <div className="oq-welcome-engines" role="group" aria-label={t('welcome.enginesLabel')} data-testid="oq-welcome-engines">
          <Button variant="ghost" size="sm" className="oq-engine-chip" icon={<Database size={13} aria-hidden="true" />} onClick={() => useOxeQueryStore.getState().openDialog(null, { engine: 'postgres', name: 'PostgreSQL', host: '127.0.0.1', port: 5432, database: '', username: '' })}>{t('engines.postgres', { defaultValue: 'PostgreSQL' })}</Button>
          <Button variant="ghost" size="sm" className="oq-engine-chip" icon={<Leaf size={13} aria-hidden="true" />} onClick={() => useOxeQueryStore.getState().openDialog(null, { engine: 'mongodb', name: 'MongoDB', host: '127.0.0.1', port: 27017, database: '', username: '' })}>{t('engines.mongodb', { defaultValue: 'MongoDB' })}</Button>
          <Button variant="ghost" size="sm" className="oq-engine-chip" data-testid="oq-welcome-sqlite-btn" icon={<HardDrive size={13} aria-hidden="true" />} onClick={() => useOxeQueryStore.getState().openDialog(null, { engine: 'sqlite', name: 'SQLite', host: 'local', port: 0, database: '', username: '' })}>{t('engines.sqlite', { defaultValue: 'SQLite' })}</Button>
        </div>
        {detectedSqliteFiles.length > 0 && (
          <section className="oq-welcome-sqlite" data-testid="oq-welcome-local-dbs">
            <div className="oq-sqlite-detected-head">
              <span>{t('welcome.localDetected')}</span>
              <Badge intent="success"><ShieldCheck size={12} aria-hidden="true" />{t('welcome.readOnlyAgents')}</Badge>
            </div>
            <div className="oq-sqlite-list">
              {detectedSqliteFiles.map(file => (
                <Button
                  key={file.relativePath}
                  variant="ghost"
                  size="sm"
                  className="oq-sqlite-item"
                  icon={<HardDrive size={13} aria-hidden="true" />}
                  onClick={() => useOxeQueryStore.getState().openDialog(null, { engine: 'sqlite', name: file.name, host: 'local', port: 0, database: file.fullPath, username: '' })}
                >
                  <strong>{file.name}</strong>
                  <code>{file.relativePath}</code>
                </Button>
              ))}
            </div>
          </section>
        )}
      </div>}
      {tabs.map((tab, index) => {
        const visible = tab.id === activeTab
        if (tab.kind === 'activity') return <div key={tab.id} className="oq-panel" hidden={!visible} {...navigation.panel(index)}>
          <ErrorBoundary id="mode-view" component="ActivityPanel" compact onReset={ActivityPanel.retry}>
            <Suspense fallback={<LoadingState label={t('common.loading')} />}><ActivityPanel active={active && visible} hideHeading /></Suspense>
          </ErrorBoundary>
        </div>
        const connection = connections.find(item => item.id === tab.connectionId)
        return <div key={tab.id} className="oq-panel" hidden={!visible} {...navigation.panel(index)}>
          {!connection ? <div className="oq-placeholder"><EmptyState title={t('view.connectionGone')} actions={<Button size="sm" onClick={() => close(tab.id)}>{t('view.closeThisTab')}</Button>} /></div>
            : <ConnectionWorkbench key={connection.engine} connection={connection} />}
        </div>
      })}
    </div>
    {dialogOpen && <ErrorBoundary id="mode-view" component="ConnectionDialog" compact onReset={ConnectionDialog.retry}>
      <Suspense fallback={null}><ConnectionDialog /></Suspense>
    </ErrorBoundary>}
    <Suspense fallback={null}>{newDatabase && <NewDatabaseDialog onClose={() => useOxeQueryStore.getState().setNewDatabaseOpen(false)} />}</Suspense>
  </div>
}
