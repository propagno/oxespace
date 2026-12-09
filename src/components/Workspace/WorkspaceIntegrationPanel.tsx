import { ChevronsRight, Maximize2, Minimize2, Network } from 'lucide-react'
import type { ReactElement } from 'react'
import type { Workspace } from '../../../shared/types/workspace'
import { IntegrationPanel } from '../Integration/IntegrationPanel'
import { DockPanel, IconButton } from '../../ui'
import { i18n } from '../../i18n'
import '../../styles/features/integration.css'

const tc = i18n.getFixedT(null, 'code')

interface WorkspaceIntegrationPanelProps {
  activePaneId: string | null
  isExpanded: boolean
  onCollapse: () => void
  onRunCommand: (command: string) => void
  onSelectWorkspace: (workspaceId: string) => void
  onToggleExpanded: () => void
  workspace: Workspace
  workspaces: Workspace[]
}

export function WorkspaceIntegrationPanel({ activePaneId, isExpanded, onCollapse, onRunCommand, onSelectWorkspace, onToggleExpanded, workspace, workspaces }: WorkspaceIntegrationPanelProps): ReactElement {
  const expandLabel = isExpanded ? tc('workspace.panel.restore') : tc('workspace.panel.expand')
  return (
    <DockPanel
      testId="workspace-integration-panel"
      className={`workspace-editor-panel workspace-integration-panel${isExpanded ? ' expanded' : ''}`}
      icon={<Network size={14} aria-hidden="true" />}
      title={tc('tools.integration.label')}
      actions={<IconButton label={expandLabel} title={expandLabel} icon={isExpanded ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />} onClick={onToggleExpanded} />}
      close={<IconButton label={tc('workspace.panel.collapse')} title={tc('workspace.panel.collapse')} icon={<ChevronsRight size={14} aria-hidden="true" />} onClick={onCollapse} />}
    >
      <div className="workspace-editor-content">
        <IntegrationPanel
          activePaneId={activePaneId}
          workspace={workspace}
          workspaces={workspaces}
          onRunInTerminal={onRunCommand}
          onSelectWorkspace={onSelectWorkspace}
        />
      </div>
    </DockPanel>
  )
}
