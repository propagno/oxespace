import { useState, type RefObject } from 'react'
import { Dialog as RadixDialog } from 'radix-ui'
import { useTranslation } from 'react-i18next'
import type { PreviewElementRef } from '../../../shared/types/design-mode'
import type { ThreadSnapshot } from '../../../shared/types/thread'
import type { Workspace } from '../../../shared/types/workspace'
import type { PreviewAttachment } from '../WebPreview/WebPreviewPanel'
import { REVIEW_DEFAULT_WIDTH, useThreadWorkbenchStore, type ThreadPanel } from '../../store/thread-workbench.store'
import { IconButton, toast, type MenuEntry } from '../../ui'
import { PanelLeftOpen, PanelRightOpen } from 'lucide-react'
import { useToolLayout } from './useToolLayout'
import { ThreadChangesPanel } from './ThreadChangesPanel'
import { browserPanelWidth, clampToolPanelWidth, ToolPanelSplitter } from './threadToolPanels'

/**
 * The side panel next to the conversation (changes, files, terminal…): a
 * resizable column on wide layouts, a modal drawer on narrow ones. Loaded on demand.
 */
export default function ThreadReviewHost({ snapshot, workspace, panel, drawer, availableWidth, workbench, onClose, onReturnFocus, onSendToConversation, onCompact }: {
  snapshot: ThreadSnapshot
  workspace?: Workspace
  panel: ThreadPanel
  drawer: boolean
  availableWidth: number
  workbench: RefObject<HTMLDivElement | null>
  onClose: () => void
  onReturnFocus: () => void
  onSendToConversation: (prompt: string, extra?: { images?: PreviewAttachment[]; elements?: PreviewElementRef[] }) => void | boolean | Promise<void | boolean>
  /** Runs /compact in the conversation, for the session panel. */
  onCompact?: () => void
}) {
  const { t } = useTranslation('thread')
  const browser = panel === 'preview'
  const id = snapshot.thread.id
  const { layout, update, enabled } = useToolLayout(snapshot.thread.projectId)
  const [layoutRevision, setLayoutRevision] = useState(0)
  const [collapsedId, setCollapsedId] = useState<string | null>(null)
  const preference = useThreadWorkbenchStore(state => state.views[id]?.browserWidth)
  const reviewWidth = useThreadWorkbenchStore(state => state.views[id]?.width)
  const maximized = useThreadWorkbenchStore(state => state.maximizedId === snapshot.thread.id) && !drawer
  const minimized = collapsedId === id && panel === 'terminal' && !drawer && !maximized
  if (collapsedId && !minimized) setCollapsedId(null)
  const browserDefault = layout.browserRatio ? availableWidth * layout.browserRatio : undefined
  const reviewDefault = layout.panelRatio ? availableWidth * layout.panelRatio : REVIEW_DEFAULT_WIDTH
  const width = browser ? browserPanelWidth(availableWidth, preference ?? browserDefault) : clampToolPanelWidth(reviewWidth ?? reviewDefault, availableWidth)
  const saveLayout = (value: Parameters<typeof update>[0]) => {
    const saved = update(value)
    if (!saved) toast({ title: t('workbench.layoutFailed'), intent: 'danger' })
    else if (value?.panelRatio || value?.browserRatio) toast({ title: t('workbench.updatedLayout'), intent: 'success' })
    else setLayoutRevision(current => current + 1)
    return saved
  }
  const layoutActions: MenuEntry[] = !enabled || drawer ? [] : [
    { label: t(layout.left ? 'workbench.dockRight' : 'workbench.dockLeft'), onSelect: () => { saveLayout({ left: !layout.left }) } },
    { label: t('workbench.saveWidth'), disabled: maximized || !availableWidth, onSelect: () => {
      saveLayout(browser ? { browserRatio: width / availableWidth } : { panelRatio: width / availableWidth })
    } },
    { label: t('workbench.resetLayout'), onSelect: () => {
      if (saveLayout(null)) useThreadWorkbenchStore.getState().setView(id, { width: REVIEW_DEFAULT_WIDTH, browserWidth: undefined })
    } }
  ]
  const content = <ThreadChangesPanel comparison="branches" key={snapshot.thread.id} snapshot={snapshot} workspace={workspace} panel={panel} onClose={onClose} onSendToConversation={onSendToConversation} onCompact={onCompact}
    layoutActions={layoutActions}
    onMinimize={panel === 'terminal' && !drawer && !maximized ? () => { setCollapsedId(id); onReturnFocus() } : undefined}
    maximized={maximized} onToggleMaximized={drawer ? undefined : () => useThreadWorkbenchStore.getState().setMaximized(maximized ? null : snapshot.thread.id)} />
  // The chat behind a modal drawer is inert. Give the tools the full
  // workbench on small screens rather than leaving a clipped chat strip.
  if (drawer) return <RadixDialog.Root open onOpenChange={open => { if (!open) onClose() }}><RadixDialog.Portal container={workbench.current}>
    <RadixDialog.Overlay className="thread-review-scrim" />
    <RadixDialog.Content className="thread-review-host" data-ui="aux-pane" data-panel={panel} aria-describedby={undefined} style={{ width: '100%' }} onCloseAutoFocus={event => { event.preventDefault(); onReturnFocus() }}>
      <RadixDialog.Title className="thread-review-accessible-title">{t('reviewHost.title')}</RadixDialog.Title>
      {content}
    </RadixDialog.Content>
  </RadixDialog.Portal></RadixDialog.Root>
  // Keep the Fragment -> [splitter | false, div.thread-review-host] shape across maximize/restore so React reconciles
  // the panel in place instead of unmounting WebPreviewPanel / NativePreviewHost (which closes WebContentsView and
  // clears preview session grants) or ThreadProjectTerminal (OXE-442).
  return <>
    {!maximized && !minimized && <ToolPanelSplitter left={layout.left} width={width} available={availableWidth}
      defaultWidth={browser ? browserPanelWidth(availableWidth, browserDefault) : reviewDefault}
      onChange={value => {
        const store = useThreadWorkbenchStore.getState()
        if (browser) store.setView(id, { browserWidth: value })
        else store.setView(id, { width: value })
      }} />}
    <div className={maximized ? 'thread-review-host is-maximized' : 'thread-review-host'} data-ui="aux-pane" data-panel={panel}
      data-dock={layout.left ? 'left' : 'right'} hidden={minimized} style={maximized ? undefined : { width }}>
      {content}
    </div>
    <span className="sr-only" role="status">{layoutRevision > 0 && <span key={layoutRevision}>{t('workbench.updatedLayout')}</span>}</span>
    {minimized && <div className="thread-tool-minimized" data-dock={layout.left ? 'left' : 'right'}>
      <IconButton label={t('workbench.resumeTerminal')} title={t('workbench.resumeTerminal')}
        icon={layout.left ? <PanelLeftOpen size={16} /> : <PanelRightOpen size={16} />}
        onClick={() => {
          setCollapsedId(null)
          requestAnimationFrame(() => workbench.current?.querySelector<HTMLElement>('.thread-aux-tab[aria-selected="true"]')?.focus())
        }} />
    </div>}
  </>
}
