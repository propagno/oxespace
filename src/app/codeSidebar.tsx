import { Suspense, type ComponentProps, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ErrorBoundary } from '../components/common/ErrorBoundary'
import { chunk, lazyFrom } from '../lib/chunk'
import { useNavigationPrefs } from '../store/navigation-prefs.store'
import { startAppView } from './startView'
// The sidebar's stylesheets stay in the base stylesheet, in the cascade's place they always had (App imports this
// file where it imported the sidebar): NavigationChrome.css and SidebarNavigation.css also style the app shell, the
// other views' sidebars and Settings on the first screen. Only the sidebar's code is lazy.
import '../components/Navigation/NavigationChrome.css'
import navigationRail from '../components/Navigation/NavigationRail.module.css'
import remoteHosts from '../components/Sidebar/RemoteHosts.module.css'
import '../components/Sidebar/SidebarNavigation.css'
import splitter from '../ui/Splitter.module.css'
// Shared with the other views and panels: these stay in the entry, so the sidebar's chunk is one file that needs only
// the entry and vendor (see ENTRY_MODULES).
import { SidebarFooterBar } from '../components/Navigation/NavigationChrome'
import { useNavigationSearch } from '../components/Navigation/useNavigationSearch'
import { useListKeyboard } from '../hooks/useListKeyboard'
import { formatDate } from '../utils/formatTime'
import { AgentProviderIcon } from '../components/Sidebar/AgentProviderIcon'
import { SidebarCollapseButton } from '../components/Sidebar/SidebarCollapseButton'
import { Splitter } from '../ui/Splitter'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { copyText } from '../ui/clipboard'
import { RichText } from '../i18n/RichText'
import { useColorMode } from '../design/useColorMode'
import { WORKSPACE_COLORS } from '../../shared/workspace-color'

type SidebarProps = ComponentProps<typeof import('../components/Sidebar/Sidebar').Sidebar>

/**
 * OXE-546 · OxeCode's sidebar is a chunk of its own, out of the renderer entry: OxeChat and OxeQuery never draw it.
 * A window that opens on OxeCode loads it with the language, before the first render (startChunks, src/main.tsx), so
 * it paints with the first frame as before; any other start loads it right after the first paint (App), so the first
 * switch to OxeCode renders it at once (lazyFrom: an arrived chunk never suspends).
 */
export const CODE_SIDEBAR_CHUNK = chunk(() => import('../components/Sidebar/Sidebar'))
const LazySidebar = lazyFrom(CODE_SIDEBAR_CHUNK, module => module.Sidebar)

/** A chunk that never answers must not hold the window: after this the first render goes on (as startupFailure). */
const START_WAIT_MS = 1_500

/**
 * The class maps of the CSS modules only the sidebar's chunk uses. Vite drops a CSS module whose classes the entry
 * never reads, and its stylesheet then comes with the chunk: a <link> injected before the first render. Read here,
 * they stay in the base stylesheet, so loading the chunk at boot injects no stylesheet.
 */
const BASE_STYLES: ReadonlyArray<Readonly<Record<string, string>>> = [navigationRail, remoteHosts, splitter]

/**
 * The modules the sidebar shares with OxeChat, OxeQuery, Settings and the usage chip. Read here, they stay in the
 * entry (~22 kB): split out, Rollup made a dozen small chunks of them, and their module loads held back the boot's first
 * paint on Linux and the first switch to OxeChat on Windows (OXE-546 trace and waves). The sidebar's own chunk then
 * needs nothing but the entry and vendor.
 */
const ENTRY_MODULES: ReadonlyArray<unknown> = [SidebarFooterBar, useNavigationSearch, useListKeyboard, formatDate, AgentProviderIcon, SidebarCollapseButton, Splitter, ConfirmDialog, copyText, RichText, useColorMode, WORKSPACE_COLORS]

/** What the first render waits for, with the language: OxeCode's sidebar when the window opens on OxeCode. */
export function startChunks(): Promise<unknown> {
  if (startAppView() !== 'code' || BASE_STYLES.some(styles => !styles) || ENTRY_MODULES.some(module => !module)) return Promise.resolve()
  return Promise.race([CODE_SIDEBAR_CHUNK.load().catch(() => undefined), new Promise(resolve => { setTimeout(resolve, START_WAIT_MS) })])
}

/** The sidebar's own frame, at its width, while the chunk is still on its way: the work area never moves. */
function SidebarFrame({ collapsed }: { collapsed: boolean }): ReactElement {
  const width = useNavigationPrefs(state => state.width)
  return collapsed
    ? <aside className="sidebar sidebar-redesign sidebar-collapsed" aria-busy="true" />
    : <aside className="sidebar sidebar-redesign" style={{ width, minWidth: width, flexBasis: width }} aria-busy="true" />
}

/** OxeCode's sidebar. A chunk that fails to load shows its error in the sidebar, with Try again. */
export function Sidebar(props: SidebarProps): ReactElement {
  const { t } = useTranslation('code')
  return <ErrorBoundary id="sidebar" component="Sidebar" compact label={t('sidebar.workspaces')} onReset={LazySidebar.retry}>
    <Suspense fallback={<SidebarFrame collapsed={props.isCollapsed} />}><LazySidebar {...props} /></Suspense>
  </ErrorBoundary>
}
