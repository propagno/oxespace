import { Suspense, useCallback, useMemo, useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import type { Workspace } from '../../../shared/types/workspace'
import { i18n } from '../../i18n'
import { lazyFrom } from '../../lib/chunk'
import { WORKSPACE_PANEL_CHUNKS } from '../../lib/panelChunks'
import { ErrorBoundary } from '../common/ErrorBoundary'

const Preview = lazyFrom(WORKSPACE_PANEL_CHUNKS.webPreview, m => m.WorkspaceWebPreviewPanel)

interface Props {
  workspace: Workspace
  webPreviewVisible: boolean
  previewOnly?: boolean
  maximizedPaneId: string | null
  onCloseWebPreview: () => void
  onRunCommand: (command: string) => void
  children: (slot: ReactElement, expanded: boolean) => ReactElement
}

/** Keep one portal target for the open Browser. Moving it out of the dock lets
 * the workspace MRU evict the whole terminal grid without releasing the guest. */
export function WorkspacePreviewLifetime({ workspace, webPreviewVisible, previewOnly, maximizedPaneId, onCloseWebPreview, onRunCommand, children }: Props): ReactElement {
  const [expanded, setExpanded] = useState(false)
  const target = useMemo(() => {
    if (!webPreviewVisible) return null
    const node = document.createElement('div')
    node.style.display = 'contents'
    return node
  }, [webPreviewVisible])
  const attach = useCallback((slot: HTMLDivElement | null) => {
    if (slot && target) slot.appendChild(target)
  }, [target])
  return <>
    {!previewOnly && children(<div ref={attach} style={{ display: 'contents' }} />, expanded)}
    {target && (previewOnly || maximizedPaneId) && <div ref={attach} hidden data-preview-background={previewOnly || undefined} />}
    {target && createPortal(
      <ErrorBoundary id="workspace-panel" label={i18n.t('workspace.panel.this', { ns: 'code' })}>
        <Suspense fallback={<div className="workspace-editor-panel" data-testid="panel-loading" />}>
          <Preview workspace={workspace} isExpanded={expanded} onCollapse={onCloseWebPreview}
            onToggleExpanded={() => setExpanded(value => !value)} onRunCommand={onRunCommand} />
        </Suspense>
      </ErrorBoundary>, target
    )}
  </>
}
