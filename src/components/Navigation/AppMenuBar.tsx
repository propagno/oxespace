import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { Check, ChevronRight, Menu } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import { useTranslation } from 'react-i18next'
import { Button, IconButton } from '../../ui'
import { useSettingsStore } from '../../store/settings.store'
import { buildAppMenus, type AppMenuContext, type AppMenuNode } from './appMenus'
import { runPendingEdit, watchEditTarget } from './editTarget'
import './AppMenuBar.css'

function Nodes({ nodes }: { nodes: AppMenuNode[] }): ReactElement {
  const { t } = useTranslation()
  const views = nodes.filter(node => node.kind === 'radio')
  return <>{nodes.map((node, index) => {
    const previous = nodes[index - 1]
    if (node.kind === 'separator') return node.label
      ? <DropdownMenu.Label key={node.id} className="app-menu-label">{node.label}</DropdownMenu.Label>
      : <DropdownMenu.Separator key={node.id} className="app-menu-separator" />
    if (node.kind === 'radio') {
      if (node !== views[0]) return null
      return <DropdownMenu.RadioGroup key="views" aria-label={t('nav.applicationView')} value={views.find(view => view.checked)?.id}
        onValueChange={id => views.find(view => view.id === id)?.onSelect()}>
        {views.map(view => <DropdownMenu.RadioItem key={view.id} className="app-menu-item" value={view.id}>
          <span className="app-menu-indicator"><DropdownMenu.ItemIndicator><Check size={12} aria-hidden="true" /></DropdownMenu.ItemIndicator></span>{view.label}{view.shortcut && <kbd>{view.shortcut}</kbd>}
        </DropdownMenu.RadioItem>)}
      </DropdownMenu.RadioGroup>
    }
    if (node.kind === 'submenu') return <Submenu key={node.id} label={node.label} nodes={node.children} disabled={node.disabled} />
    if (node.unavailable) return <DropdownMenu.Item key={node.id} className="app-menu-item app-menu-item-unavailable" aria-disabled="true" aria-description={node.unavailable} onSelect={node.onSelect}>
      <span className="app-menu-indicator" /><span className="app-menu-item-text">{node.label}
        {(previous?.kind !== 'item' || previous.unavailable !== node.unavailable) && <small aria-hidden="true">{node.unavailable}</small>}
      </span>{node.shortcut && <kbd>{node.shortcut}</kbd>}
    </DropdownMenu.Item>
    return <DropdownMenu.Item key={node.id} className="app-menu-item" disabled={node.disabled} onSelect={node.onSelect}>
      <span className="app-menu-indicator" />{node.label}{node.shortcut && <kbd>{node.shortcut}</kbd>}
    </DropdownMenu.Item>
  })}</>
}

function Submenu({ label, nodes, disabled }: { label: string; nodes: AppMenuNode[]; disabled?: boolean }): ReactElement {
  const trigger = useRef<HTMLDivElement>(null)
  const [content, setContent] = useState<HTMLDivElement | null>(null)
  const [offset, setOffset] = useState(4)
  useLayoutEffect(() => {
    const anchor = trigger.current
    if (!anchor || !content) return
    const update = (): void => {
      const { left, right } = anchor.getBoundingClientRect()
      // Let Radix flip when either side fits. Otherwise overlap the parent just enough
      // to keep the translated content inside the viewport, including collision padding.
      const space = window.innerWidth - right - 4
      const width = content.offsetWidth
      setOffset(left >= width + 8 ? 4 : Math.min(4, space - width))
    }
    update()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(anchor)
    observer?.observe(content)
    window.addEventListener('resize', update)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [content])
  return <DropdownMenu.Sub>
    <DropdownMenu.SubTrigger ref={trigger} className="app-menu-item" disabled={disabled}><span className="app-menu-indicator" />{label}<ChevronRight size={12} className="app-menu-chevron" aria-hidden="true" /></DropdownMenu.SubTrigger>
    <DropdownMenu.Portal><DropdownMenu.SubContent ref={setContent} className="app-menu-content" alignOffset={-5} sideOffset={offset} collisionPadding={4} sticky="always"><Nodes nodes={nodes} /></DropdownMenu.SubContent></DropdownMenu.Portal>
  </DropdownMenu.Sub>
}

/** The application menus (OXESpace, Workspace, View, Window) inline beside the logo, with the compact menu button kept for narrow widths and keyboard shortcuts. */
export function AppMenuBar({ context }: { context: AppMenuContext }): ReactElement {
  // Subscribing re-renders the menus, built with i18n.t, when the language or UI zoom changes.
  const { t } = useTranslation()
  useSettingsStore(s => s.uiScale)
  // Edit acts on the place the person was in before a menu took the focus; what it can do there is read as a menu opens.
  useEffect(watchEditTarget, [])
  const bar = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let pending = false
    let previous: HTMLElement | null = null
    const reset = () => { pending = false; previous = null }
    // A child can handle Alt+Arrow and stop propagation. Observe the chord before it reaches that child.
    const cancelChord = (event: KeyboardEvent) => { if (event.key !== 'Alt') pending = false }
    const triggers = () => Array.from(bar.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])
      .filter(button => !button.disabled && button.getClientRects().length > 0)
    const ownsFocus = () => bar.current?.contains(document.activeElement)
    const restore = () => {
      if (previous?.isConnected) previous.focus()
      previous = null
    }
    const down = (event: KeyboardEvent) => {
      pending = !event.defaultPrevented && event.key === 'Alt' && event.location !== 2 && !event.ctrlKey && !event.shiftKey && !event.metaKey && !event.isComposing
      if (pending || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || !ownsFocus()) return
      if (event.key === 'Escape' && previous) { event.preventDefault(); restore(); return }
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      const buttons = triggers()
      const from = buttons.findIndex(button => button === document.activeElement)
      if (from < 0) return
      event.preventDefault()
      buttons[(from + (event.key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length].focus()
    }
    const up = (event: KeyboardEvent) => {
      if (!pending || event.key !== 'Alt') return
      pending = false
      if (event.defaultPrevented || event.isComposing || document.querySelector('[aria-modal="true"], [role="menu"], dialog[open]')) return
      if (document.activeElement?.closest('[role="dialog"], [role="alertdialog"]')) return
      if (ownsFocus() && previous) { restore(); return }
      previous = document.activeElement instanceof HTMLElement && !ownsFocus() ? document.activeElement : null
      triggers()[0]?.focus()
    }
    window.addEventListener('keydown', cancelChord, true)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', reset)
    window.addEventListener('pointerdown', reset, true)
    return () => {
      window.removeEventListener('keydown', cancelChord, true)
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', reset)
      window.removeEventListener('pointerdown', reset, true)
    }
  }, [])
  const [opened, setOpened] = useState<string | null>(null)
  const restoreVisibleTrigger = useRef(false)
  useEffect(() => {
    if (!opened || !window.matchMedia) return
    const compact = window.matchMedia('(max-width: 1120px)')
    const close = (): void => {
      restoreVisibleTrigger.current = true
      setOpened(null)
    }
    compact.addEventListener('change', close)
    return () => compact.removeEventListener('change', close)
  }, [opened])
  // An Edit command runs once its menu closed, on the field the focus goes back to instead of the menu's button.
  const onCloseAutoFocus = (event: Event): void => {
    if (runPendingEdit()) event.preventDefault()
    if (!restoreVisibleTrigger.current) return
    restoreVisibleTrigger.current = false
    event.preventDefault()
    const buttons = bar.current?.querySelectorAll<HTMLButtonElement>('button')
    Array.from(buttons ?? []).find(button => button.getClientRects().length > 0)?.focus()
  }
  const menus = buildAppMenus(context)
  // Non-modal (CR-33, HML-F2-1): a modal menu sets aria-hidden on every sibling of its portal, <main> included, while <main> keeps focusable controls (axe aria-hidden-focus). Escape, a click outside and focus return still close it.
  return <div ref={bar} className="app-menubar-wrap">
    <DropdownMenu.Root modal={false} open={opened === 'compact'} onOpenChange={open => setOpened(open ? 'compact' : null)}>
      <DropdownMenu.Trigger asChild>
        <IconButton size="sm" className="app-menu-button" label={t('nav.applicationMenu')} title={t('nav.menu')} icon={<Menu size={15} aria-hidden="true" />} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="app-menu-content" align="start" sideOffset={6} collisionPadding={4} onCloseAutoFocus={onCloseAutoFocus}>
          {menus.map(menu => <Submenu key={menu.id} label={menu.label} nodes={menu.items} />)}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
    <nav className="app-menubar-inline" aria-label={t('nav.menu')}>
      {menus.map(menu => (
        <DropdownMenu.Root key={menu.id} modal={false} open={opened === menu.id} onOpenChange={open => setOpened(open ? menu.id : null)}>
          <DropdownMenu.Trigger asChild>
            <Button variant="ghost" size="sm" className="app-menubar-trigger">{menu.label}</Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="app-menu-content" align="start" sideOffset={6} collisionPadding={4} onCloseAutoFocus={onCloseAutoFocus}>
              <Nodes nodes={menu.items} />
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      ))}
    </nav>
  </div>
}
