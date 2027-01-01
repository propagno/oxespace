import Editor from '@monaco-editor/react'
import { Suspense, useLayoutEffect, useEffect, useMemo, useRef, useState, useCallback, type ReactElement } from 'react'
import { Code2, Eye, GitCompareArrows, Pencil, RotateCcw, Copy } from 'lucide-react'
import { openInChanges } from '../../store/changes-request.store'
import { WORKBENCH_PANELS } from '../Workbench/panelCatalog'
import type { editor as monacoEditor } from 'monaco-editor'
// Side-effect: self-host Monaco (loader.config + local workers) so the Editor
// never reaches for the jsdelivr CDN — works behind corporate VPN/proxy and
// satisfies the packaged-build CSP. Must run before <Editor> mounts.
import '../../lib/monacoSetup'
import { MONACO_THEME } from '../../lib/monacoTheme'
import type { FileTreeNode } from '../../../shared/types/ipc'
import { selectActiveFile, useEditorStore } from '../../store/editor.store'
import { useShallow } from 'zustand/react/shallow'
import { isBinaryPreview, previewKind } from '../Preview/previewKind'
import { NoEditorNote } from './NoEditorNote'
import { Button } from '../../ui/Button'
import { EditorTabs } from './EditorTabs'
import { FileBrowser } from './FileBrowser'
import { useTranslation } from 'react-i18next'
import { EmptyState, ErrorState, LoadingState, SearchInput, copyText, toast } from '../../ui'
import { humanizeError } from '../../utils/humanizeError'
import { chunk, lazyFrom } from '../../lib/chunk'

// #10 · Rich previews are lazy so react-markdown and the base64 plumbing stay out
// of the renderer entry chunk (budget: 500kB).
const MarkdownPreview = lazyFrom(chunk(() => import('../Preview/MarkdownPreview')), m => m.MarkdownPreview)
const BinaryPreview = lazyFrom(chunk(() => import('../Preview/BinaryPreview')), m => m.BinaryPreview)

interface EditorPaneProps {
  draftOwner?: string
  onReturnToChat?: () => void
  conversationTitle?: string
  workspaceId: string
  rootPath: string
  /** Suppresses the redundant sidebar "Files" subheading when hosted inside a DockPanel that already shows it. */
  hideSidebarTitle?: boolean
}

// Stable identities so the zustand selectors don't return a fresh object each render.
const EMPTY_TABS: never[] = []
const EMPTY_FILES = {} as Record<string, never>

const RECURSIVE_FILTER_DEBOUNCE_MS = 150
const recursiveFilesCache = new Map<string, string[]>()

/** Resets the per-workspace recursive file list cache (intended for test isolation). */
export function resetRecursiveFilesCache(): void {
  recursiveFilesCache.clear()
}

function compareFileTreeNodes(a: FileTreeNode, b: FileTreeNode): number {
  if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
}

function sortFileTree(nodes: FileTreeNode[]): FileTreeNode[] {
  nodes.sort(compareFileTreeNodes)
  for (const node of nodes) {
    if (node.type === 'directory' && node.children) sortFileTree(node.children)
  }
  return nodes
}

function collectDirectoryPaths(nodes: readonly FileTreeNode[], out = new Set<string>()): Set<string> {
  for (const node of nodes) {
    if (node.type === 'directory') {
      out.add(node.relativePath)
      if (node.children) collectDirectoryPaths(node.children, out)
    }
  }
  return out
}

/**
 * Filters a flat list of workspace-relative file paths by case-insensitive substring
 * match against path or filename, returning a sorted nested FileTreeNode[] tree plus
 * the set of ancestor directory paths that should auto-expand.
 */
export function buildFilteredFileTree(
  paths: readonly string[],
  query: string
): { nodes: FileTreeNode[]; expandedPaths: Set<string> } {
  const needle = query.trim().toLowerCase()
  const expandedPaths = new Set<string>()
  if (!needle) return { nodes: [], expandedPaths }

  const rootNodes: FileTreeNode[] = []
  const dirMap = new Map<string, FileTreeNode>()
  const seenFiles = new Set<string>()

  for (const rawPath of paths) {
    const normalized = rawPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
    if (!normalized || seenFiles.has(normalized)) continue
    if (!normalized.toLowerCase().includes(needle)) continue
    seenFiles.add(normalized)

    const segments = normalized.split('/').filter(Boolean)
    if (segments.length === 0) continue

    let parentChildren = rootNodes
    let currentDir = ''
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i]
      currentDir = currentDir ? `${currentDir}/${seg}` : seg
      let dirNode = dirMap.get(currentDir)
      if (!dirNode) {
        dirNode = { name: seg, relativePath: currentDir, type: 'directory', size: null, children: [] }
        dirMap.set(currentDir, dirNode)
        parentChildren.push(dirNode)
      }
      expandedPaths.add(currentDir)
      parentChildren = dirNode.children!
    }

    const fileName = segments[segments.length - 1]
    parentChildren.push({ name: fileName, relativePath: normalized, type: 'file', size: null })
  }

  return { nodes: sortFileTree(rootNodes), expandedPaths }
}

/** Recursively filters loaded file tree nodes by case-insensitive substring match against name or relativePath. */
export function filterFileTree(nodes: readonly FileTreeNode[], query: string): FileTreeNode[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return nodes as FileTreeNode[]
  const result: FileTreeNode[] = []
  for (const node of nodes) {
    const selfMatches =
      node.name.toLowerCase().includes(needle) ||
      node.relativePath.toLowerCase().includes(needle)
    if (node.type === 'directory') {
      const children = node.children ? filterFileTree(node.children, needle) : []
      if (selfMatches) {
        result.push(children.length > 0 ? { ...node, children } : node)
      } else if (children.length > 0) {
        result.push({ ...node, children })
      }
    } else if (selfMatches) {
      result.push(node)
    }
  }
  return result
}

export function EditorPane(props: EditorPaneProps): ReactElement {
  const scope = JSON.stringify([props.workspaceId, props.rootPath, props.draftOwner])
  return <ScopedEditor key={scope} {...props} scope={scope} />
}

// Session drafts never cross a workspace, worktree or conversation boundary.
const drafts = new Map<string, Record<string, string>>()
function ScopedEditor({ scope, onReturnToChat, conversationTitle, hideSidebarTitle = false, rootPath, workspaceId }: EditorPaneProps & { scope: string }): ReactElement {
  const { t } = useTranslation('code')
  const paneRef = useRef<HTMLDivElement | null>(null)
  const resizeFrameRef = useRef<number | null>(null)
  const resizingTreeRef = useRef(false)
  const [treeWidth, setTreeWidth] = useState(() => {
    const saved = Number(window.localStorage.getItem('oxe.editor-tree-width'))
    return Number.isFinite(saved) && saved >= 180 && saved <= 520 ? saved : 240
  })
  const [paneWidth, setPaneWidth] = useState(0)
  const file = useEditorStore((state) => selectActiveFile(state, workspaceId))
  const tabs = useEditorStore((state) => state.tabs[workspaceId] ?? EMPTY_TABS)
  const workspaceFiles = useEditorStore((state) => state.files[workspaceId] ?? EMPTY_FILES)
  // The actions only: subscribing to the whole store re-rendered the editor on every change in any workspace.
  const { closeOtherTabs, closeTab, markExternalChange, moveTab, openFile, restoreSession, togglePin } =
    useEditorStore(useShallow((state) => ({ closeOtherTabs: state.closeOtherTabs, closeTab: state.closeTab, markExternalChange: state.markExternalChange, moveTab: state.moveTab, openFile: state.openFile, restoreSession: state.restoreSession, togglePin: state.togglePin })))
  const monacoHostRef = useRef<HTMLDivElement | null>(null)
  const [tree, setTree] = useState<FileTreeNode[]>([])
  const [treeFilter, setTreeFilter] = useState('')
  const [treeError, setTreeError] = useState<string | null>(null)
  const [isLoadingTree, setIsLoadingTree] = useState(false)
  const [treeAttempt, setTreeAttempt] = useState(0)
  const recursiveCacheKey = `${workspaceId}\0${rootPath}`
  const [recursiveFiles, setRecursiveFiles] = useState<string[] | null>(() => recursiveFilesCache.get(recursiveCacheKey) ?? null)
  const [prevRecursiveScope, setPrevRecursiveScope] = useState({ key: recursiveCacheKey, attempt: treeAttempt })
  if (prevRecursiveScope.key !== recursiveCacheKey || prevRecursiveScope.attempt !== treeAttempt) {
    if (prevRecursiveScope.attempt !== treeAttempt) recursiveFilesCache.delete(recursiveCacheKey)
    setPrevRecursiveScope({ key: recursiveCacheKey, attempt: treeAttempt })
    setRecursiveFiles(recursiveFilesCache.get(recursiveCacheKey) ?? null)
  }
  const hasTreeFilter = treeFilter.trim().length > 0
  const { nodes: filteredTree, expandedPaths: filteredExpandedPaths } = useMemo(() => {
    if (!hasTreeFilter) return { nodes: tree, expandedPaths: undefined as Set<string> | undefined }
    if (recursiveFiles && recursiveFiles.length > 0) {
      return buildFilteredFileTree(recursiveFiles, treeFilter)
    }
    const localMatches = filterFileTree(tree, treeFilter)
    return { nodes: localMatches, expandedPaths: collectDirectoryPaths(localMatches) }
  }, [hasTreeFilter, recursiveFiles, tree, treeFilter])
  const reveal = useEditorStore((state) => state.reveal[workspaceId] ?? null)
  const [editorSize, setEditorSize] = useState({ width: 0, height: 0 })
  const editorRef = useRef<monacoEditor.IStandaloneCodeEditor | null>(null)
  // The subscription below only sees reveals asked after mount; one already waiting for the active file decides here.
  const [showRendered, setShowRendered] = useState(() => {
    const { activePath: active, reveal: pending } = useEditorStore.getState()
    const path = pending[workspaceId]?.relativePath
    return !path || path !== active[workspaceId] || previewKind(path) !== 'markdown'
  })
  const [showNoEditorNote, setShowNoEditorNote] = useState(false)
  const [quickEditMode, setQuickEditMode] = useState(() => drafts.has(scope))
  const [draftByPath, setDraftByPath] = useState<Record<string, string>>(() => drafts.get(scope) ?? {})
  useLayoutEffect(() => {
    if (Object.keys(draftByPath).length) drafts.set(scope, draftByPath)
    else drafts.delete(scope)
  }, [scope, draftByPath])

  useEffect(() => {
    window.localStorage.setItem('oxe.editor-tree-width', String(treeWidth))
  }, [treeWidth])

  useEffect(() => {
    const host = paneRef.current
    if (!host) return
    const update = (): void => setPaneWidth(host.clientWidth)
    update()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update)
      return () => window.removeEventListener('resize', update)
    }
    const observer = new ResizeObserver(update)
    observer.observe(host)
    return () => observer.disconnect()
  }, [])

  useEffect(() => () => {
    if (resizeFrameRef.current !== null) window.cancelAnimationFrame(resizeFrameRef.current)
  }, [])

  const clampTreeWidth = useCallback((value: number): number => {
    const measured = paneRef.current?.clientWidth ?? 0
    const available = measured > 0 ? measured : 960
    return Math.round(Math.max(180, Math.min(520, available - 240, value)))
  }, [])
  const visibleTreeWidth = paneWidth > 0 ? Math.max(180, Math.min(treeWidth, paneWidth - 240)) : treeWidth

  const resizeTree = (value: number): void => {
    if (resizeFrameRef.current !== null) window.cancelAnimationFrame(resizeFrameRef.current)
    resizeFrameRef.current = window.requestAnimationFrame(() => {
      setTreeWidth(clampTreeWidth(value))
      resizeFrameRef.current = null
    })
  }

  useEffect(() => {
    return window.oxe.fs.onFileChanged((event) => markExternalChange(event))
  }, [markExternalChange])

  // Tabs persist across restarts; their content does not, so re-read on mount.
  useEffect(() => {
    void restoreSession(workspaceId, rootPath)
  }, [restoreSession, rootPath, workspaceId])

  useEffect(() => {
    if (!hasTreeFilter || recursiveFiles !== null) return
    const listFiles = window.oxe?.search?.listFiles
    if (!listFiles) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void listFiles({ workspaceId, rootPath })
        .then((result) => {
          if (cancelled || !result || result.error || !Array.isArray(result.files)) return
          recursiveFilesCache.set(recursiveCacheKey, result.files)
          setRecursiveFiles(result.files)
        })
        .catch(() => { /* fall back to shallow tree filtering */ })
    }, RECURSIVE_FILTER_DEBOUNCE_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [hasTreeFilter, recursiveCacheKey, recursiveFiles, rootPath, workspaceId])

  useEffect(() => {
    let cancelled = false
    setIsLoadingTree(true)
    setTreeError(null)
    void window.oxe.fs
      .listTree({ workspaceId, rootPath })
      .then((nodes) => {
        if (!cancelled) setTree(nodes)
      })
      .catch((error: unknown) => {
        if (!cancelled) setTreeError(humanizeError(error))
      })
      .finally(() => {
        if (!cancelled) setIsLoadingTree(false)
      })
    return () => {
      cancelled = true
    }
  }, [rootPath, workspaceId, treeAttempt])

  const [editorReady, setEditorReady] = useState(0)
  // A search match asked for a line: scroll to it and put the cursor there once the text is in.
  useEffect(() => {
    const editor = editorRef.current
    if (!reveal || !editor || !file || file.isLoading || file.relativePath !== reveal.relativePath) return
    const line = Math.min(reveal.line, editor.getModel()?.getLineCount() ?? reveal.line)
    editor.setPosition({ lineNumber: line, column: 1 })
    editor.revealLineInCenter(line)
    editor.focus()
    useEditorStore.getState().clearReveal(workspaceId, reveal.seq)
  }, [reveal, file, editorReady, workspaceId])

  const activePath = file?.relativePath ?? null
  const activeDraft = activePath !== null && activePath in draftByPath ? draftByPath[activePath] : file?.content ?? ''
  const isDirty = Boolean(activePath && file && activePath in draftByPath && draftByPath[activePath] !== file.content)

  const [exporting, setExporting] = useState(false)
  const exportCopy = async () => {
    if (exporting || !window.oxe?.thread?.exportDraft) return
    setExporting(true)
    try {
      const status = await window.oxe.thread.exportDraft(activeDraft)
      if (status === 'saved') toast({ intent: 'success', title: t('editor.draftSaved') })
      if (status === 'exists') toast({ intent: 'warning', title: t('editor.draftExists') })
      if (status === 'too-large') toast({ intent: 'warning', title: t('editor.draftTooLarge') })
    } catch (error) {
      toast({ intent: 'danger', title: humanizeError(error) })
    } finally { setExporting(false) }
  }

  const handleDiscardQuickEdit = useCallback((): void => {
    if (!activePath) return
    setDraftByPath(prev => {
      if (!(activePath in prev)) return prev
      const copy = { ...prev }
      delete copy[activePath]
      return copy
    })
    toast({ intent: 'info', title: t('editor.discardedToast') })
  }, [activePath, t])

  useEffect(() => {
    const element = monacoHostRef.current
    if (!element) return undefined

    const updateSize = (): void => {
      const rect = element.getBoundingClientRect()
      const width = Math.floor(rect.width)
      const height = Math.floor(rect.height)
      setEditorSize((current) => {
        if (Math.abs(current.width - width) < 2 && Math.abs(current.height - height) < 2) return current
        return { width, height }
      })
    }

    updateSize()

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateSize)
      return () => window.removeEventListener('resize', updateSize)
    }

    const observer = new ResizeObserver(updateSize)
    observer.observe(element)
    window.addEventListener('resize', updateSize)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', updateSize)
    }
  }, [file?.relativePath])

  const editorWidth = editorSize.width > 0 ? editorSize.width : '100%'
  const editorHeight = editorSize.height > 0 ? editorSize.height : '100%'


  const handleOpenInEditor = async (): Promise<void> => {
    if (!activePath) return
    const targets = await window.oxe?.app?.openInTargets?.().catch(() => null)
    const editors = targets?.editors ?? []
    if (editors.length === 0) {
      setShowNoEditorNote(true)
      return
    }
    setShowNoEditorNote(false)
    const target = (targets?.preferred && targets.preferred !== 'auto') ? targets.preferred : (targets?.editors[0]?.id ?? 'vscode')
    const line = editorRef.current?.getVisibleRanges?.()[0]?.startLineNumber ?? 1
    await window.oxe?.app?.openIn?.({
      workspaceId,
      rootPath,
      path: activePath,
      line,
      target
    })
  }

  const handleOpenFile = (relativePath: string): void => {
    setShowRendered(true)
    void openFile({ workspaceId, rootPath, relativePath })
  }

  const activeKind = activePath ? previewKind(activePath) : null
  const binaryFile = activePath && activeKind && isBinaryPreview(activeKind)
    ? { relativePath: activePath, kind: activeKind }
    : null
  const isMarkdown = activeKind === 'markdown'
  // A line can only be shown in the source, so a Markdown file asked to reveal one opens as source.
  useEffect(() => useEditorStore.subscribe((state, previous) => {
    const next = state.reveal[workspaceId]
    if (next && next !== previous.reveal[workspaceId] && previewKind(next.relativePath) === 'markdown') setShowRendered(false)
  }), [workspaceId])
  const dirtyPaths = useMemo(() => {
    const set = new Set<string>()
    for (const [pathKey, content] of Object.entries(draftByPath)) {
      const disk = workspaceFiles[pathKey]?.content
      if (disk !== undefined && content !== disk) set.add(pathKey)
    }
    return set
  }, [draftByPath, workspaceFiles])

  return (
    <div className="editor-pane" ref={paneRef}>
      <aside className="editor-sidebar" style={{ flexBasis: visibleTreeWidth }}>
        {!hideSidebarTitle ? <div className="editor-sidebar-title">{t('panels.files')}</div> : null}
        <div className="editor-sidebar-filter">
          <SearchInput
            size="sm"
            data-ui="editor-tree-filter"
            value={treeFilter}
            onChange={setTreeFilter}
            aria-label={t('editor.filterLabel')}
            placeholder={t('editor.filterPlaceholder')}
            clearLabel={t('editor.clearFilter')}
          />
        </div>
        {isLoadingTree ? <LoadingState label={t('editor.loadingFiles')} /> : null}
        {treeError ? <ErrorState compact title={t('editor.treeFailed')} message={treeError} onRetry={() => setTreeAttempt((value) => value + 1)} /> : null}
        {!isLoadingTree && !treeError && tree.length > 0 && filteredTree.length === 0 ? (
          <EmptyState compact title={t('editor.noFilterMatch')} />
        ) : null}
        {!isLoadingTree && !treeError && (tree.length === 0 || filteredTree.length > 0) ? (
          <FileBrowser
            nodes={filteredTree}
            rootPath={rootPath}
            workspaceId={workspaceId}
            selectedPath={activePath}
            expandedPaths={filteredExpandedPaths}
            onOpenFile={handleOpenFile}
          />
        ) : null}
      </aside>
      <div
        className="editor-tree-resize"
        role="separator"
        aria-label={t('editor.treeWidth')}
        aria-orientation="vertical"
        aria-valuemin={180}
        aria-valuemax={520}
        aria-valuenow={visibleTreeWidth}
        tabIndex={0}
        onPointerDown={(event) => { resizingTreeRef.current = true; event.currentTarget.setPointerCapture?.(event.pointerId); event.preventDefault() }}
        onPointerMove={(event) => {
          if (resizingTreeRef.current) {
            const left = paneRef.current?.getBoundingClientRect().left ?? 0
            resizeTree(event.clientX - left)
          }
        }}
        onPointerUp={() => { resizingTreeRef.current = false }}
        onPointerCancel={() => { resizingTreeRef.current = false }}
        onLostPointerCapture={() => { resizingTreeRef.current = false }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault()
            setTreeWidth(clampTreeWidth(visibleTreeWidth + (event.key === 'ArrowLeft' ? -16 : 16)))
          }
          if (event.key === 'Home') { event.preventDefault(); setTreeWidth(clampTreeWidth(180)) }
          if (event.key === 'End') { event.preventDefault(); setTreeWidth(clampTreeWidth(520)) }
        }}
        onDoubleClick={() => resizeTree(240)}
      />
      <section className="editor-main" aria-label={t('editor.label')}>
        <EditorTabs
          tabs={tabs}
          activePath={activePath}
          dirtyPaths={dirtyPaths}
          onActivate={handleOpenFile}
          onClose={(relativePath) => closeTab(workspaceId, relativePath)}
          onCloseOthers={(relativePath) => closeOtherTabs(workspaceId, relativePath)}
          onTogglePin={(relativePath) => togglePin(workspaceId, relativePath)}
          onMove={(fromPath, toPath) => moveTab(workspaceId, fromPath, toPath)}
          pathScope={{ workspaceId, rootPath }}
        />
        <header className="editor-toolbar">
          <span className="editor-path">
            {activePath ?? (conversationTitle || t('editor.noFile'))}
            {isDirty ? <span aria-label={t('editor.unsavedIndicator')} data-testid="editor-dirty-dot"> •</span> : null}
          </span>
          <div className="editor-toolbar-actions">
            {activePath && !file?.virtual && (
              <>
                <Button
                  variant={quickEditMode ? 'secondary' : 'ghost'}
                  size="sm"
                  aria-pressed={quickEditMode}
                  title={t('editor.draftHint')}
                  data-testid="editor-quick-edit-toggle"
                  icon={<Pencil size={12} aria-hidden="true" />}
                  onClick={() => {
                    if (isMarkdown && showRendered && !quickEditMode) setShowRendered(false)
                    setQuickEditMode(value => !value)
                  }}
                >
                  {quickEditMode ? t('editor.quickEditActive') : t('editor.quickEdit')}
                </Button>
                {isDirty && (
                  <>
                    {window.oxe?.thread?.exportDraft && (
                      <Button variant="primary" size="sm" disabled={exporting} onClick={() => void exportCopy()}>
                        {t('editor.exportDraft')}
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      data-testid="editor-copy-draft"
                      icon={<Copy size={12} aria-hidden="true" />}
                      onClick={() => void copyText(activeDraft, t('editor.quickEdit'))}
                    >
                      {t('editor.copyDraft')}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      data-testid="editor-quick-edit-discard"
                      icon={<RotateCcw size={12} aria-hidden="true" />}
                      onClick={handleDiscardQuickEdit}
                    >
                      {t('editor.discard')}
                    </Button>
                  </>
                )}
                <Button variant="secondary" size="sm" onClick={() => void handleOpenInEditor()}>
                  {t('editor.openInEditor', { defaultValue: 'Open in IDE' })}
                </Button>
              </>
            )}
            {activePath && !file?.virtual && !workspaceId.startsWith('thread:') ? (
              <button
                type="button"
                className="tile-btn"
                onClick={() => openInChanges(workspaceId, { path: activePath })}
                aria-label={t('editor.compare', { panel: WORKBENCH_PANELS.changes.label })}
                title={t('editor.compareTitle', { panel: WORKBENCH_PANELS.changes.label })}
                data-testid="editor-open-in-changes"
              >
                <GitCompareArrows size={12} aria-hidden="true" />
              </button>
            ) : null}
            {isMarkdown ? (
              <button
                type="button"
                className={`tile-btn${showRendered ? ' active' : ''}`}
                onClick={() => setShowRendered((value) => !value)}
                aria-pressed={!showRendered}
                title={showRendered ? t('editor.showSource') : t('editor.showRendered')}
                data-testid="markdown-toggle"
              >
                {showRendered ? <Code2 size={12} aria-hidden="true" /> : <Eye size={12} aria-hidden="true" />}
              </button>
            ) : null}
          </div>
        </header>
        {showNoEditorNote && <NoEditorNote onClose={() => setShowNoEditorNote(false)} />}
        <div className="editor-body">
          {binaryFile ? (
            <Suspense fallback={<LoadingState label={t('editor.loadingPreview')} />}>
              <BinaryPreview
                workspaceId={workspaceId}
                rootPath={rootPath}
                relativePath={binaryFile.relativePath}
                kind={binaryFile.kind}
              />
            </Suspense>
          ) : null}
          {!binaryFile && file?.error ? <ErrorState compact title={t('editor.openFailed')} message={file.error} onRetry={() => void openFile({ workspaceId, rootPath, relativePath: file.relativePath })} /> : null}
                              {!binaryFile && file && isMarkdown && showRendered ? (
            <div className="editor-preview-host scrollbar-sleek">
              <Suspense fallback={<LoadingState label={t('editor.loadingPreview')} />}>
                <MarkdownPreview content={activeDraft} />
              </Suspense>
            </div>
          ) : null}
          {!binaryFile && file && !(isMarkdown && showRendered) ? (
            <div className="editor-monaco-host" ref={monacoHostRef} data-read-only-editor={quickEditMode ? undefined : ''}>
              <Editor
                height={editorHeight}
                width={editorWidth}
                theme={MONACO_THEME}
                language={file.language}
                value={activeDraft}
                loading={<LoadingState label={t('editor.loadingEditor')} />}
                onChange={(nextValue) => {
                  if (!quickEditMode || !activePath || nextValue === undefined) return
                  setDraftByPath(prev => {
                    const next = { ...prev, [activePath]: nextValue }
                    if (nextValue === file?.content) delete next[activePath]
                    return next
                  })
                }}
                options={{
                  minimap: { enabled: false },
                  fontSize: 13,
                  fontFamily: 'var(--font-mono)',
                  automaticLayout: true,
                  scrollBeyondLastLine: false,
                  scrollbar: {
                    alwaysConsumeMouseWheel: true,
                    horizontal: 'visible',
                    vertical: 'visible'
                  },
                  readOnly: !quickEditMode,
                  readOnlyMessage: { value: t('editor.readOnly') }
                }}
                onMount={(editor) => {
                  editorRef.current = editor
                  setEditorReady((value) => value + 1)
                }}
              />
            </div>
          ) : null}
          {!binaryFile && !file && !isLoadingTree && !treeError && (
            filteredTree.length > 0
              ? <EmptyState compact title={t('editor.selectFile')} />
              : onReturnToChat && tree.length === 0
                ? <EmptyState compact title={rootPath} actions={
                    <Button size="sm" variant="secondary" onClick={onReturnToChat}>{t('editor.backToChat')}</Button>
                  } />
                : null
          )}
        </div>
      </section>
    </div>
  )
}
