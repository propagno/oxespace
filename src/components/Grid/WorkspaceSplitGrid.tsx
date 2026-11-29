import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentProfile } from '../../../shared/types/agent'
import type { Workspace } from '../../../shared/types/workspace'
import { computeLayout, isValidPaneTree, type LeafRect, type PaneNode, type ResizeHandle, type SplitDirection, type SplitMinimum } from '../../../shared/types/pane-tree'
import { PaneContainer } from './PaneContainer'
import { ErrorBoundary } from '../common/ErrorBoundary'
import { AnchoredMenu } from '../../ui'
import { i18n } from '../../i18n'
import { usePaneLayoutStore } from '../../store/pane-layout.store'
import { MIN_PANE_HEIGHT_PX, MIN_PANE_WIDTH_PX, moveHasRoom } from './splitRoom'

type DropZone = 'left' | 'right' | 'top' | 'bottom'

// The split tree continues to work in percentages, but the visual treatment now
// reserves a physical gutter of var(--space-2) (8 px) around every leaf. Keeping
// this conversion in the renderer (instead of adding margins in CSS) means
// adjacent panes never overflow or overlap and the resize handles remain on the
// true split boundary.
const PANE_OUTER_GUTTER = 'var(--space-2)'
const PANE_HALF_GAP = 'calc(var(--space-2) / 2)'
const EDGE_EPSILON = 0.001
/** The most a pane's slot loses to its gutters (outer gutter + half gap, --space-2 = 8 px), added to the minimum. */
const PANE_GUTTER_PX = 12

/** OXE-566 · A divider never squeezes a pane under the split minimum (240 × 120), by drag, keys or its menu. */
function dividerMinimum(container: HTMLElement | null, handle: ResizeHandle): SplitMinimum | undefined {
  const box = container?.getBoundingClientRect()
  if (!box) return undefined
  const horizontal = handle.direction === 'horizontal'
  const splitPx = ((horizontal ? box.width : box.height) * handle.extent) / 100
  return { splitPx, minPanePx: (horizontal ? MIN_PANE_WIDTH_PX : MIN_PANE_HEIGHT_PX) + PANE_GUTTER_PX }
}

interface DragState {
  paneId: string
  target: { paneId: string; zone: DropZone } | null
}

interface WorkspaceSplitGridProps {
  workspace: Workspace
  tree: PaneNode | null
  agentProfiles?: AgentProfile[]
  maximizedPaneId: string | null
  activePaneId?: string | null
  onClosePane?: (paneId: string) => void
  onToggleMaximize: (paneId: string) => void
  onSplitPane?: (paneId: string, direction: 'vertical' | 'horizontal') => void
  onActivatePane?: (paneId: string) => void
  onResize: (path: number[], index: number, deltaPct: number, minimum?: SplitMinimum) => void
  /** Drag-to-split drop: relocate `paneId` beside `targetPaneId`. */
  onMovePane: (paneId: string, targetPaneId: string, direction: SplitDirection, after: boolean) => void
}

/** Which pane rect contains the (xPct, yPct) point, and which edge quadrant. */
function hitTest(rects: LeafRect[], xPct: number, yPct: number): { paneId: string; zone: DropZone } | null {
  const rect = rects.find(
    (r) => xPct >= r.left && xPct <= r.left + r.width && yPct >= r.top && yPct <= r.top + r.height
  )
  if (!rect || rect.width <= 0 || rect.height <= 0) return null
  const rx = (xPct - rect.left) / rect.width
  const ry = (yPct - rect.top) / rect.height
  const distances: Array<[DropZone, number]> = [
    ['left', rx],
    ['right', 1 - rx],
    ['top', ry],
    ['bottom', 1 - ry]
  ]
  distances.sort((a, b) => a[1] - b[1])
  return { paneId: rect.paneId, zone: distances[0][0] }
}

const ZONE_TO_OP: Record<DropZone, { direction: SplitDirection; after: boolean }> = {
  left: { direction: 'horizontal', after: false },
  right: { direction: 'horizontal', after: true },
  top: { direction: 'vertical', after: false },
  bottom: { direction: 'vertical', after: true }
}

/**
 * F2 · recursive split-tree workspace layout (any pane splits, either way).
 *
 * Panes are rendered as a FLAT, paneId-keyed sibling list, absolutely positioned
 * from `computeLayout(tree)`. Because a pane keeps its React identity regardless
 * of the tree's shape, splitting or resizing never remounts its PaneContainer —
 * the terminal (xterm scrollback / alt-screen) is preserved. The `TerminalView`
 * is untouched; the shipped fixed grid is unchanged.
 */
export function WorkspaceSplitGrid({
  workspace,
  tree,
  agentProfiles = [],
  maximizedPaneId,
  activePaneId,
  onClosePane,
  onToggleMaximize,
  onSplitPane,
  onActivatePane,
  onResize,
  onMovePane
}: WorkspaceSplitGridProps): ReactElement {
  const { t } = useTranslation('code')
  const containerRef = useRef<HTMLDivElement>(null)
  const dragCleanup = useRef<(() => void) | null>(null)
  const topology = JSON.stringify(tree, (key, value) => key === 'sizes' ? undefined : value)
  useEffect(() => () => dragCleanup.current?.(), [topology])
  const [drag, setDrag] = useState<DragState | null>(null)

  const { rects, handles } = useMemo(() => computeLayout(isValidPaneTree(tree) ? tree : null), [tree])
  const paneById = useMemo(
    () => new Map(workspace.panes.map((p) => [p.id, p] as const)),
    [workspace.panes]
  )
  const isMaximized = Boolean(maximizedPaneId)
  const [dividerMenu, setDividerMenu] = useState<string | null>(null)

  // Window-level listeners during a drag: a 6px handle can't keep the pointer, so
  // capturing moves globally is more reliable than setPointerCapture.
  const beginDrag = (handle: ResizeHandle) => (e: ReactPointerEvent<HTMLDivElement>): void => {
    const box = containerRef.current?.getBoundingClientRect()
    if (!box) return
    dragCleanup.current?.()
    e.preventDefault()
    const horizontal = handle.direction === 'horizontal'
    const start = horizontal ? e.clientX : e.clientY
    let last = start
    // A press that never travels is a click: it opens the divider's menu instead (WCAG 2.5.7).
    let moved = false
    const containerPx = horizontal ? box.width : box.height
    const onMove = (ev: PointerEvent): void => {
      const current = horizontal ? ev.clientX : ev.clientY
      if (!moved && Math.abs(current - start) <= 3) return
      moved = true
      const axisPx = current - last
      if (containerPx <= 0 || axisPx === 0) return
      onResize(handle.path, handle.index, (axisPx * 10_000) / (containerPx * handle.extent), dividerMinimum(containerRef.current, handle))
      last = current
    }
    const stop = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('blur', stop)
    }
    const onUp = (): void => { stop(); if (!moved) setDividerMenu(handleKey(handle)) }
    dragCleanup.current = stop
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('blur', stop)
  }

  // Drag-to-split: grip pointerdown → track the pointer as container %, hit-test
  // the pane rects for target + edge zone, and relocate the leaf on drop. Same
  // window-listener pattern as resize; the tree doesn't change mid-drag, so the
  // captured rects stay valid.
  const beginPaneDrag = (paneId: string) => (e: ReactPointerEvent<HTMLDivElement>): void => {
    const box = containerRef.current?.getBoundingClientRect()
    if (!box || box.width <= 0 || box.height <= 0) return
    dragCleanup.current?.()
    e.preventDefault()
    e.stopPropagation()
    let latest: DragState = { paneId, target: null }
    setDrag(latest)
    const onMove = (ev: PointerEvent): void => {
      const xPct = ((ev.clientX - box.left) / box.width) * 100
      const yPct = ((ev.clientY - box.top) / box.height) * 100
      const hit = hitTest(rects, xPct, yPct)
      // OXE-365: a drop that would squeeze a pane below the split minimum (240 px wide, 120 tall) offers no zone.
      const fits = hit && hit.paneId !== paneId
        && moveHasRoom(isValidPaneTree(tree) ? tree : null, paneId, hit.paneId, ZONE_TO_OP[hit.zone].direction, ZONE_TO_OP[hit.zone].after, { width: box.width, height: box.height })
      latest = { paneId, target: fits ? hit : null }
      setDrag(latest)
    }
    const onUp = (): void => {
      cleanup()
      if (latest.target) {
        const op = ZONE_TO_OP[latest.target.zone]
        onMovePane(paneId, latest.target.paneId, op.direction, op.after)
      }
      setDrag(null)
    }
    const cleanup = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', cleanup)
      window.removeEventListener('blur', cleanup)
      setDrag(null)
    }
    dragCleanup.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', cleanup)
    window.addEventListener('blur', cleanup)
  }

  // Translucent preview over the half of the target pane the drop would occupy.
  const previewStyle = useMemo((): CSSProperties | null => {
    if (!drag?.target) return null
    const rect = rects.find((r) => r.paneId === drag.target?.paneId)
    if (!rect) return null
    const { zone } = drag.target
    const half: LeafRect =
      zone === 'left'
        ? { paneId: rect.paneId, left: rect.left, top: rect.top, width: rect.width / 2, height: rect.height }
        : zone === 'right'
          ? { paneId: rect.paneId, left: rect.left + rect.width / 2, top: rect.top, width: rect.width / 2, height: rect.height }
          : zone === 'top'
            ? { paneId: rect.paneId, left: rect.left, top: rect.top, width: rect.width, height: rect.height / 2 }
            : { paneId: rect.paneId, left: rect.left, top: rect.top + rect.height / 2, width: rect.width, height: rect.height / 2 }
    return insetPaneRect(half)
  }, [drag, rects])

  return (
    <div
      ref={containerRef}
      className="workspace-split-grid"
      data-testid="workspace-split-grid"
      data-maximized-pane={maximizedPaneId ?? undefined}
    >
      {rects.map((r) => {
        const pane = paneById.get(r.paneId)
        if (!pane) return null
        const focused = pane.id === maximizedPaneId
        const style: CSSProperties = isMaximized
          ? focused
            ? {
                left: PANE_OUTER_GUTTER,
                top: PANE_OUTER_GUTTER,
                width: `calc(100% - (${PANE_OUTER_GUTTER} * 2))`,
                height: `calc(100% - (${PANE_OUTER_GUTTER} * 2))`,
                zIndex: 'calc(var(--layer-raised) + 1)'
              }
            : { ...insetPaneRect(r), visibility: 'hidden', pointerEvents: 'none' }
          : insetPaneRect(r)
        return (
          <div
            key={r.paneId}
            className={`split-pane-slot${drag?.paneId === r.paneId ? ' split-pane-slot--dragging' : ''}`}
            data-compact-active={pane.id === (activePaneId ?? rects[0]?.paneId) ? 'true' : undefined}
            style={style}
          >
            <ErrorBoundary id="pane" compact label={i18n.t('pane.boundary', { ns: 'code' })}>
              <PaneContainer
                pane={pane}
                workspace={workspace}
                agentProfile={getAgentProfile(agentProfiles, pane.agentProfileId)}
                autoStart={workspace.autoStart}
                isMaximized={focused}
                isActive={pane.id === activePaneId}
                onClose={onClosePane}
                onToggleMaximize={onToggleMaximize}
                onActivate={onActivatePane}
                onSplitVertical={(id) => onSplitPane?.(id, 'vertical')}
                onSplitHorizontal={(id) => onSplitPane?.(id, 'horizontal')}
                onArrange={rects.length > 1 ? position => {
                  if (position === 'balance') usePaneLayoutStore.getState().balance(workspace.id)
                  else {
                    const index = rects.findIndex(rect => rect.paneId === pane.id)
                    if (index < 1) return
                    const direction = position === 'bottom' ? 'vertical' : 'horizontal'
                    const box = containerRef.current?.getBoundingClientRect()
                    const grid = box && box.width > 0 && box.height > 0 ? { width: box.width, height: box.height } : null
                    if (!moveHasRoom(isValidPaneTree(tree) ? tree : null, pane.id, rects[index - 1].paneId, direction, true, grid)) return
                    onMovePane(pane.id, rects[index - 1].paneId, direction, true)
                  }
                } : undefined}
                hasPreviousPane={rects[0]?.paneId !== pane.id}
              />
            </ErrorBoundary>
            {!isMaximized && rects.length > 1 ? (
              <div
                className="split-drag-grip"
                data-testid="split-drag-grip"
                title={t('grid.dragPane')}
                onPointerDown={beginPaneDrag(r.paneId)}
              />
            ) : null}
          </div>
        )
      })}

      {previewStyle ? (
        <div className="split-drop-preview" data-testid="split-drop-preview" style={previewStyle} />
      ) : null}

      {!isMaximized &&
        handles.map((h, i) => {
          const horizontal = h.direction === 'horizontal'
          const style: CSSProperties = horizontal
            ? { left: `calc(${h.left}% - 12px)`, top: `${h.top}%`, width: '24px', height: `${h.height}%`, cursor: 'col-resize' }
            : { left: `${h.left}%`, top: `calc(${h.top}% - 12px)`, width: `${h.width}%`, height: '24px', cursor: 'row-resize' }
          return (
            <div
              key={`handle-${h.path.join('.')}-${h.index}-${i}`}
              className="split-resize-handle"
              data-testid="split-resize-handle"
              data-divider={handleKey(h)}
              role="separator"
              tabIndex={0}
              aria-label={i18n.t(horizontal ? 'ui.divider.columns' : 'ui.divider.rows')}
              aria-orientation={horizontal ? 'vertical' : 'horizontal'}
              // A focusable separator says where it is: the divider's position across the grid, in percent.
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(horizontal ? h.left : h.top)}
              aria-keyshortcuts="Enter"
              title={i18n.t('ui.divider.hint')}
              onKeyDown={event => {
                const decrease = horizontal ? 'ArrowLeft' : 'ArrowUp'
                const increase = horizontal ? 'ArrowRight' : 'ArrowDown'
                if (event.key === decrease || event.key === increase) {
                  event.preventDefault()
                  onResize(h.path, h.index, event.key === decrease ? -2 : 2, dividerMinimum(containerRef.current, h))
                }
                // The same menu as a click, like the other dividers: Enter, Space or the context-menu keys.
                if (event.key === 'Enter' || event.key === ' ' || event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
                  event.preventDefault()
                  setDividerMenu(handleKey(h))
                }
              }}
              // Shift+F10 and the context-menu key reach the page as a contextmenu event, not always as a keydown
              // (on Linux, Chromium turns Shift+F10 into contextmenu): open the same menu from it, and from a right click.
              onContextMenu={event => {
                event.preventDefault()
                setDividerMenu(handleKey(h))
              }}
              style={style}
              onPointerDown={beginDrag(h)}
            >
              <AnchoredMenu open={dividerMenu === handleKey(h)} onOpenChange={open => setDividerMenu(open ? handleKey(h) : null)} side={horizontal ? 'right' : 'bottom'}
                label={i18n.t(horizontal ? 'ui.divider.columns' : 'ui.divider.rows')}
                returnFocus={() => document.querySelector<HTMLElement>(`[data-divider="${handleKey(h)}"]`)}
                // A choice closes the menu and focus goes back to the divider, whose arrow keys keep resizing.
                items={[
                  { label: i18n.t(horizontal ? 'ui.divider.left' : 'ui.divider.up'), onSelect: () => onResize(h.path, h.index, -5, dividerMinimum(containerRef.current, h)) },
                  { label: i18n.t(horizontal ? 'ui.divider.right' : 'ui.divider.down'), onSelect: () => onResize(h.path, h.index, 5, dividerMinimum(containerRef.current, h)) }
                ]} />
            </div>
          )
        })}
    </div>
  )
}

/** One divider of the split tree, stable across renders while the tree keeps its shape. */
const handleKey = (handle: ResizeHandle): string => `${handle.path.join('.')}-${handle.index}`

function getAgentProfile(agentProfiles: AgentProfile[], agentProfileId: string | null): AgentProfile | null {
  if (!agentProfileId) return null
  return agentProfiles.find((profile) => profile.agentProfileId === agentProfileId) ?? null
}

/** Convert a percentage rect into a card rect with var(--space-2) (8 px) outer and inner gaps. */
function insetPaneRect(rect: Pick<LeafRect, 'left' | 'top' | 'width' | 'height'>): CSSProperties {
  const touchesLeft = rect.left <= EDGE_EPSILON
  const touchesTop = rect.top <= EDGE_EPSILON
  const touchesRight = rect.left + rect.width >= 100 - EDGE_EPSILON
  const touchesBottom = rect.top + rect.height >= 100 - EDGE_EPSILON
  const leftInset = touchesLeft ? PANE_OUTER_GUTTER : PANE_HALF_GAP
  const rightInset = touchesRight ? PANE_OUTER_GUTTER : PANE_HALF_GAP
  const topInset = touchesTop ? PANE_OUTER_GUTTER : PANE_HALF_GAP
  const bottomInset = touchesBottom ? PANE_OUTER_GUTTER : PANE_HALF_GAP

  return {
    left: `calc(${rect.left}% + ${leftInset})`,
    top: `calc(${rect.top}% + ${topInset})`,
    width: `calc(${rect.width}% - ${leftInset} - ${rightInset})`,
    height: `calc(${rect.height}% - ${topInset} - ${bottomInset})`
  }
}
