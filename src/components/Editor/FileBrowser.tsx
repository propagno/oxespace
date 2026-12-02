import { ChevronDown, ChevronRight, FileText, Folder } from 'lucide-react'
import { useState, type ReactElement } from 'react'
import type { FileTreeNode } from '../../../shared/types/ipc'
import { useTranslation } from 'react-i18next'
import { i18n } from '../../i18n'
import { EmptyState, ErrorState, Spinner } from '../../ui'
import { usePathMenu } from '../PathMenu/usePathMenu'
import { useTreeKeyboard } from '../../hooks/useTreeKeyboard'
import { humanizeError } from '../../utils/humanizeError'

interface FileBrowserProps {
  nodes: FileTreeNode[]
  rootPath: string
  workspaceId: string
  selectedPath: string | null
  /** Optional directory relativePaths forced open (e.g. during recursive quick filter). */
  expandedPaths?: ReadonlySet<string>
  onOpenFile: (relativePath: string) => void
}

export function FileBrowser({ expandedPaths, nodes, onOpenFile, rootPath, selectedPath, workspaceId }: FileBrowserProps): ReactElement {
  const [childrenByPath, setChildrenByPath] = useState<Record<string, FileTreeNode[]>>({})
  const [loadingByPath, setLoadingByPath] = useState<Record<string, boolean>>({})
  const [errorByPath, setErrorByPath] = useState<Record<string, string>>({})
  const tree = useTreeKeyboard<HTMLDivElement>()
  const { t } = useTranslation('code')

  const loadDirectory = async (relativePath: string): Promise<FileTreeNode[]> => {
    if (childrenByPath[relativePath]) return childrenByPath[relativePath]
    setLoadingByPath((current) => ({ ...current, [relativePath]: true }))
    setErrorByPath((current) => ({ ...current, [relativePath]: '' }))
    try {
      const children = await window.oxe.fs.listTree({ workspaceId, rootPath, relativePath })
      setChildrenByPath((current) => ({ ...current, [relativePath]: children }))
      return children
    } catch (error) {
      setErrorByPath((current) => ({ ...current, [relativePath]: humanizeError(error, i18n.t('editor.folderFailed', { ns: 'code' })) }))
      return []
    } finally {
      setLoadingByPath((current) => ({ ...current, [relativePath]: false }))
    }
  }

  if (nodes.length === 0) {
    return <EmptyState compact title={t('editor.noFiles')} />
  }

  return (
    <nav className="editor-browser" aria-label={t('editor.workspaceFiles')}>
      <div className="editor-browser-tree" role="tree" aria-label={t('panels.files')} ref={tree.ref} onKeyDown={tree.onKeyDown}>
      {nodes.map((node, index) => (
        <FileNode
          workspaceId={workspaceId}
          key={node.relativePath}
          node={node}
          level={1}
          position={index + 1}
          siblings={nodes.length}
          rootPath={rootPath}
          selectedPath={selectedPath}
          onOpenFile={onOpenFile}
          loadDirectory={loadDirectory}
          childrenByPath={childrenByPath}
          loadingByPath={loadingByPath}
          errorByPath={errorByPath}
          expandedPaths={expandedPaths}
        />
      ))}
      </div>
    </nav>
  )
}

interface FileNodeProps {
  node: FileTreeNode
  /** 1-based depth, position among siblings and sibling count: the tree's ARIA coordinates. */
  level: number
  position: number
  siblings: number
  rootPath: string
  selectedPath: string | null
  onOpenFile: (relativePath: string) => void
  loadDirectory: (relativePath: string) => Promise<FileTreeNode[]>
  childrenByPath: Record<string, FileTreeNode[]>
  loadingByPath: Record<string, boolean>
  errorByPath: Record<string, string>
  expandedPaths?: ReadonlySet<string>
  workspaceId: string
}

function buildAbsolutePath(rootPath: string, relativePath: string): string {
  const sep = rootPath.includes('\\') ? '\\' : '/'
  const base = rootPath.endsWith(sep) ? rootPath.slice(0, -1) : rootPath
  const rel = sep === '\\' ? relativePath.replace(/\//g, '\\') : relativePath
  const full = `${base}${sep}${rel}`
  return full.includes(' ') ? `"${full}"` : full
}

function FileNode({ node, level, position, siblings, onOpenFile, rootPath, selectedPath, loadDirectory, childrenByPath, loadingByPath, errorByPath, expandedPaths, workspaceId }: FileNodeProps): ReactElement {
  const { t } = useTranslation('code')
  const [userExpanded, setUserExpanded] = useState(false)
  const isForcedExpanded = Boolean(expandedPaths?.has(node.relativePath))
  const isExpanded = isForcedExpanded || userExpanded
  // Dragging a file into a terminal types its path; the menu copies it instead, so no drag is needed (WCAG 2.5.7).
  // F33: the same path menu as every other surface; the tree is the editor itself, so no "open in OXESpace" item.
  const { menu: pathMenu, onContextMenu: openMenu } = usePathMenu({ workspaceId, rootPath, relativePath: node.relativePath }, { folder: node.type === 'directory' })

  const handleDragStart = (event: React.DragEvent): void => {
    event.dataTransfer.effectAllowed = 'copy'
    event.dataTransfer.setData('application/oxe-file-path', buildAbsolutePath(rootPath, node.relativePath))
    event.dataTransfer.setData('application/oxe-file-kind', node.type)
    event.stopPropagation()
  }

  if (node.type === 'directory') {
    const children = expandedPaths
      ? (node.children ?? [])
      : (childrenByPath[node.relativePath] ?? node.children ?? [])
    const isLoading = loadingByPath[node.relativePath] === true
    const error = errorByPath[node.relativePath]
    const handleToggle = (): void => {
      const nextExpanded = !isExpanded
      setUserExpanded(nextExpanded)
      if (nextExpanded && !childrenByPath[node.relativePath] && !node.children) {
        void loadDirectory(node.relativePath)
      }
    }
    return (
      <div className="editor-browser-node">
        <button
          type="button"
          className="editor-browser-directory"
          role="treeitem"
          aria-level={level}
          aria-posinset={position}
          aria-setsize={siblings}
          aria-expanded={isExpanded}
          draggable
          onDragStart={handleDragStart}
          onContextMenu={openMenu}
          onClick={handleToggle}
          title={node.relativePath}
        >
          {isExpanded ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
          <Folder size={14} aria-hidden="true" />
          <span>{node.name}</span>
          {pathMenu}
        </button>
        {isExpanded ? (
          <div className="editor-browser-children">
            {isLoading ? <Spinner size="sm" label={t('editor.loadingFolder', { name: node.name })} /> : null}
            {error ? <ErrorState compact title={t('editor.folderFailed')} message={error} onRetry={() => void loadDirectory(node.relativePath)} /> : null}
            {!isLoading && !error && children.length === 0 ? <EmptyState compact title={t('editor.emptyFolder')} /> : null}
            {children.map((child, childIndex) => (
              <FileNode
                workspaceId={workspaceId}
                key={child.relativePath}
                node={child}
                level={level + 1}
                position={childIndex + 1}
                siblings={children.length}
                rootPath={rootPath}
                selectedPath={selectedPath}
                onOpenFile={onOpenFile}
                loadDirectory={loadDirectory}
                childrenByPath={childrenByPath}
                loadingByPath={loadingByPath}
                errorByPath={errorByPath}
                expandedPaths={expandedPaths}
              />
            ))}
          </div>
        ) : null}
      </div>
    )
  }

  return (
    <button
      type="button"
      className={`editor-browser-file${selectedPath === node.relativePath ? ' active' : ''}`}
      role="treeitem"
      aria-level={level}
      aria-posinset={position}
      aria-setsize={siblings}
      aria-selected={selectedPath === node.relativePath}
      title={node.relativePath}
      draggable
      onDragStart={handleDragStart}
      onContextMenu={openMenu}
      onClick={() => onOpenFile(node.relativePath)}
    >
      <FileText size={14} aria-hidden="true" />
      <span>{node.name}</span>
      {pathMenu}
    </button>
  )
}
