import { agentModeEnabled } from '../../app/agentMode'
import { i18n } from '../../i18n'
import type { CommandPaletteAction } from '../../utils/commandRegistry'
import { VIEW_NAMES, shortcutLabel, type AppView } from '../../keyboard/keybindings'
import { formatChord } from '../../keyboard/chords'
import { tCommand } from '../../commands/commandText'
import { toast } from '../../ui/Toast'
import type { EditCommand } from '../../../shared/types/ipc'
import { editUnavailable, requestEdit } from './editTarget'
import { confirmClose } from '../../lib/closeGuard'
import { APP_VERSION } from '../../lib/appVersion'
import { UI_SCALE_DEFAULT, UI_SCALE_MAX, UI_SCALE_MIN, UI_SCALE_STEPS } from '../../../shared/uiScale'
import { useSettingsStore } from '../../store/settings.store'

export type AppMenuNode =
  /**
   * `unavailable`: the item can't run here and says why. Unlike `disabled` it stays reachable by keyboard and screen
   * readers (aria-disabled). Adjacent items share the same visible reason, each retains its accessible
   * description, and selecting one repeats the reason as a toast.
   */
  | { kind: 'item'; id: string; label: string; shortcut?: string; disabled?: boolean; unavailable?: string; onSelect(): void }
  | { kind: 'radio'; id: string; label: string; shortcut?: string; checked: boolean; onSelect(): void }
  | { kind: 'separator'; id: string; label?: string }
  | { kind: 'submenu'; id: string; label: string; disabled?: boolean; children: AppMenuNode[] }

export interface AppMenu { id: string; label: string; items: AppMenuNode[] }

export interface AppMenuContext {
  /** The same actions the command palette runs; menus never own behaviour. */
  actions: CommandPaletteAction[]
  applicationView: AppView
  codeTarget?: string
  codeWorkspace?: import('../../../shared/types/workspace').Workspace | null
  codePaneId?: string
  setApplicationView(view: AppView): void
  openSettings(): void
  addThreadProject(): void
  newThread?: () => void
  openCommandMenu(): void
  openContainers?: () => void
  version?: string
}

const sep = (id: string): AppMenuNode => ({ kind: 'separator', id })
/** The views in the order of the switch; product names, never translated. */
const VIEWS = Object.entries(VIEW_NAMES).filter(([view]) => view !== 'agent' || agentModeEnabled) as Array<[AppView, string]>

/** Every palette action a menu points to; tests/app-menus.test.ts checks each one exists, so none disappears silently. */
export const MENU_ACTION_IDS = ['new-workspace', 'workspace-settings', 'toggle-sidebar', 'tool-editor', 'tool-github', 'tool-background',
  'toggle-split-layout', 'balance-pane-layout', 'split-vertical', 'split-horizontal', 'maximize-pane',
  'tool-http-calls', 'tool-android', 'tool-mcp', 'open-usage', 'help.shortcuts', 'help.report-problem', 'help.about', 'settings.diagnostics', 'settings.about'] as const
/** Families of actions shown as submenus, by id prefix. */
export const MENU_ACTION_PREFIXES = ['appearance-', 'density-', 'layout-'] as const
type MenuActionId = typeof MENU_ACTION_IDS[number]

function nextZoomIn(current: number): number {
  return UI_SCALE_STEPS.find(step => step > current + 0.001) ?? UI_SCALE_MAX
}

function nextZoomOut(current: number): number {
  return [...UI_SCALE_STEPS].reverse().find(step => step < current - 0.001) ?? UI_SCALE_MIN
}

/**
 * An editing command for the place the person was in before the menu opened (editTarget.ts). Where it cannot act (Undo
 * in a terminal, Paste with no field) the item says why instead of doing nothing.
 */
function editItem(id: string, command: EditCommand, label: string, shortcut: string): AppMenuNode {
  const unavailable = editUnavailable(command)
  return { kind: 'item', id, label, shortcut, unavailable, onSelect: unavailable ? () => { toast({ title: unavailable }) } : () => requestEdit(command) }
}

export function buildAppMenus(ctx: AppMenuContext): AppMenu[] {
  const t = i18n.t.bind(i18n)
  const terminal = ctx.applicationView !== 'code' && ctx.codeWorkspace
    ? ctx.codeWorkspace.panes.filter(p => p.type === 'terminal' && p.rowIndex >= 0 && p.columnIndex >= 0)
      .findIndex(p => p.id === ctx.codePaneId)
    : -1
  const target = ctx.codeTarget ?? (terminal < 0 ? ctx.codeWorkspace?.name : `T${terminal + 1}`)
  const byId = new Map(ctx.actions.map(action => [action.id, action]))
  // An item says what its palette command says, from the same catalog key, without the category its menu already gives.
  const menuLabel = (action: CommandPaletteAction): string => {
    const label = action.action ?? action.title
    const paneAction = action.id === 'split-vertical' || action.id === 'split-horizontal' || action.id === 'maximize-pane'
    return paneAction && ctx.applicationView !== 'code' && target
      ? `${label} · Code / ${target}`
      : label
  }
  const noWorkspace = !byId.get('workspace-settings') || byId.get('workspace-settings')!.disabled === true
  // With no workspace open, the items of OxeCode cannot run. They say so, as Edit's do, instead of being grey without
  // a word (MENU-R1): reachable by keyboard, with the reason as a second line and again when chosen.
  const item = (action: CommandPaletteAction, shortcut?: string): AppMenuNode => {
    const unavailable = action.disabled && noWorkspace ? t('menu.needsWorkspace') : undefined
    return unavailable
      ? { kind: 'item', id: action.id, label: menuLabel(action), shortcut, unavailable, onSelect: () => { toast({ title: unavailable }) } }
      : { kind: 'item', id: action.id, label: menuLabel(action), shortcut, disabled: action.disabled, onSelect: action.run }
  }
  const fromAction = (id: MenuActionId, shortcut?: string): AppMenuNode | null => {
    const action = byId.get(id)
    return action ? item(action, shortcut) : null
  }
  const group = (prefix: string): AppMenuNode[] => ctx.actions.filter(action => action.id.startsWith(prefix)).map(action => item(action))
  const compact = (nodes: Array<AppMenuNode | null>): AppMenuNode[] => nodes.filter((node): node is AppMenuNode => node !== null)
  const appearances = group('appearance-')
  const densities = group('density-')
  const layouts = group('layout-')
  const version = ctx.version && ctx.version !== 'dev' ? ctx.version : APP_VERSION
  const uiScale = useSettingsStore.getState().uiScale
  const setUiScale = useSettingsStore.getState().setUiScale
  const threadNewAction = byId.get('thread.new')
  const primaryCreateItem: AppMenuNode | null = ctx.applicationView === 'thread'
    ? threadNewAction
      ? item(threadNewAction, shortcutLabel('thread.new'))
      : ctx.newThread
        ? { kind: 'item', id: 'thread.new', label: tCommand('action.thread.new'), shortcut: shortcutLabel('thread.new'), onSelect: ctx.newThread }
        : null
    : fromAction('new-workspace')

  return [
    {
      id: 'oxespace', label: t('menu.oxespace'), items: compact([
        { kind: 'item', id: 'version', label: t('menu.version', { version }), disabled: true, onSelect: () => undefined },
        fromAction('settings.about'),
        sep('app-1'),
        { kind: 'item', id: 'settings', label: t('menu.settings'), shortcut: shortcutLabel('settings.open'), onSelect: ctx.openSettings },
        fromAction('settings.diagnostics'),
        fromAction('help.shortcuts', shortcutLabel('help.shortcuts')),
        fromAction('help.report-problem'),
        fromAction('help.about'),
        sep('app-2'),
        // Asked here first: a window.close() from the page closes at once, and main's own question never runs.
        { kind: 'item', id: 'quit', label: t('menu.exit'), onSelect: () => { void confirmClose('quit').then(go => { if (go) window.close() }) } }
      ])
    },
    {
      id: 'workspace', label: t('menu.workspace'), items: compact([
        primaryCreateItem,
        { kind: 'item', id: 'add-project', label: tCommand('action.thread.add-project'), onSelect: ctx.addThreadProject },
        { kind: 'item', id: 'command-palette', label: t('menu.commandPalette'), shortcut: shortcutLabel('palette.open'), onSelect: ctx.openCommandMenu },
        sep('workspace-1'),
        ctx.applicationView === 'code' ? fromAction('workspace-settings') : null,
        fromAction('tool-mcp'),
        fromAction('open-usage')
      ])
    },
    {
      id: 'edit', label: t('menu.edit'), items: [
        editItem('undo', 'undo', t('menu.undo'), formatChord('Mod+Z')),
        editItem('redo', 'redo', t('menu.redo'), formatChord('Mod+Shift+Z')),
        sep('edit-1'),
        editItem('cut', 'cut', t('menu.cut'), formatChord('Mod+X')),
        editItem('copy', 'copy', t('menu.copy'), formatChord('Mod+C')),
        editItem('paste', 'paste', t('menu.paste'), formatChord('Mod+V')),
        editItem('select-all', 'selectAll', t('menu.selectAll'), formatChord('Mod+A'))
      ]
    },
    {
      id: 'view', label: t('menu.view'), items: compact([
        { kind: 'item', id: 'zoom-in', label: t('menu.zoomIn'), shortcut: formatChord('Mod+='), disabled: uiScale >= UI_SCALE_MAX, onSelect: () => setUiScale(nextZoomIn(uiScale)) },
        { kind: 'item', id: 'zoom-out', label: t('menu.zoomOut'), shortcut: formatChord('Mod+-'), disabled: uiScale <= UI_SCALE_MIN, onSelect: () => setUiScale(nextZoomOut(uiScale)) },
        { kind: 'item', id: 'zoom-reset', label: t('menu.zoomReset'), shortcut: formatChord('Mod+0'), disabled: uiScale === UI_SCALE_DEFAULT, onSelect: () => setUiScale(UI_SCALE_DEFAULT) },
        sep('view-1'),
        fromAction('toggle-sidebar', shortcutLabel('sidebar.toggle')),
        ...VIEWS.map(([view, label]): AppMenuNode => ({ kind: 'radio', id: `view-${view}`, label, shortcut: shortcutLabel(`view.${view}`), checked: ctx.applicationView === view, onSelect: () => ctx.setApplicationView(view) })),
        sep('view-2'),
        // Appearance applies to the whole app, so it works without a workspace.
        appearances.length ? { kind: 'submenu', id: 'appearance', label: t('menu.appearance'), children: appearances } : null,
        // Density too: with no workspace it sets the app-wide density.
        densities.length ? { kind: 'submenu', id: 'densities', label: t('menu.density'), children: densities } : null
      ])
    },
    {
      id: 'window', label: t('menu.window'), items: compact([
        fromAction('toggle-split-layout', shortcutLabel('code.splitLayout')),
        fromAction('balance-pane-layout'),
        layouts.length ? { kind: 'submenu', id: 'layouts', label: t('menu.layout'), disabled: noWorkspace, children: layouts } : null,
        fromAction('split-vertical', shortcutLabel('pane.splitRight')),
        fromAction('split-horizontal', shortcutLabel('pane.splitDown')),
        fromAction('maximize-pane', shortcutLabel('pane.maximize')),
        { kind: 'separator', id: 'window-1', label: t('menu.tools') },
        fromAction('tool-editor', shortcutLabel('code.files')),
        fromAction('tool-github'),
        fromAction('tool-background'),
        fromAction('tool-http-calls'),
        fromAction('tool-android'),
        ctx.openContainers ? { kind: 'item', id: 'containers', label: i18n.t('panels.containers', { ns: 'code' }), onSelect: ctx.openContainers } : null
      ])
    }
  ]
}
