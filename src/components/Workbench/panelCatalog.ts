import { withShortcut, type KeybindingId } from '../../keyboard/keybindings'
import { Activity, Box, CalendarClock, Database, Info, FileCode2, FolderTree, GitCompareArrows, GitPullRequest, Globe, Layers, Network, Search, Smartphone, TerminalSquare, type LucideIcon } from 'lucide-react'
import { i18n } from '../../i18n'

/** The side panels Code and Thread share. One name, icon and shortcut for each, whichever mode opens it. */
export type WorkbenchPanelId = 'session' | 'terminal' | 'changes' | 'browser' | 'git' | 'files' | 'schedules' | 'search' | 'worktrees' | 'background' | 'httpCalls' | 'android' | 'containers' | 'integration' | 'queries'

export interface WorkbenchPanelMeta {
  /** Read in the interface language each time it is used; do not keep a copy. */
  readonly label: string
  icon: LucideIcon
  keybinding?: KeybindingId
}

function panel(id: WorkbenchPanelId, icon: LucideIcon, keybinding?: KeybindingId): WorkbenchPanelMeta {
  return { get label() { return i18n.t(`panels.${id}`, { ns: 'code' }) }, icon, keybinding }
}

export const WORKBENCH_PANELS: Record<WorkbenchPanelId, WorkbenchPanelMeta> = {
  /** Thread only: everything about the conversation (environment, context, tools, outputs, background). */
  session: panel('session', Info),
  terminal: panel('terminal', TerminalSquare, 'thread.terminal'),
  changes: panel('changes', GitCompareArrows, 'code.changes'),
  browser: panel('browser', Globe, 'code.browser'),
  git: panel('git', GitPullRequest),
  files: panel('files', FileCode2, 'code.files'),
  schedules: panel('schedules', CalendarClock),
  search: panel('search', Search, 'code.search'),
  worktrees: panel('worktrees', FolderTree),
  background: panel('background', Activity),
  httpCalls: panel('httpCalls', Network),
  android: panel('android', Smartphone),
  containers: panel('containers', Box),
  integration: panel('integration', Layers),
  /** Thread only: the conversation's database queries, in Mais painéis when main reports them (OXC-4). */
  queries: panel('queries', Database)
}

/** Core engineering panels shown directly in the OxeCode bar; niche & auxiliary panels live in "+ Mais ferramentas". */
export const CODE_BAR_PANELS: WorkbenchPanelId[] = ['changes', 'files', 'browser', 'git', 'schedules']
export const CODE_NICHE_PANELS: WorkbenchPanelId[] = ['httpCalls', 'android', 'containers', 'integration']
export const CODE_MENU_PANELS: WorkbenchPanelId[] = ['search', 'worktrees', 'background', ...CODE_NICHE_PANELS]
export const THREAD_BAR_PANELS: WorkbenchPanelId[] = ['terminal', 'changes', 'browser', 'session']
export const THREAD_MENU_PANELS: WorkbenchPanelId[] = ['git', 'files', 'search', 'background', 'httpCalls', 'containers', 'queries']

export function panelTitle(id: WorkbenchPanelId): string {
  const panel = WORKBENCH_PANELS[id]
  return withShortcut(panel.label, panel.keybinding)
}
