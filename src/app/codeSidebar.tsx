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

/** How long the sidebar's load waits for the window's first paint before it starts anyway. */
const FIRST_PAINT_WAIT_MS = 100

/** Resolves once the window has painted its first frame (the boot splash), or after FIRST_PAINT_WAIT_MS. */
function afterFirstPaint(): Promise<void> {
  return new Promise(resolve => {
    const observer = ((): PerformanceObserver | null => {
      try { return new PerformanceObserver(list => { if (list.getEntriesByName('first-paint').length) done() }) } catch { return null }
    })()
    const timer = setTimeout(() => done(), FIRST_PAINT_WAIT_MS)
    function done(): void { clearTimeout(timer); observer?.disconnect(); resolve() }
    try { observer?.observe({ type: 'paint', buffered: true }) } catch { /* no paint timing here: the timer starts the load */ }
  })
}

/**
 * What the first render waits for, with the language: OxeCode's sidebar when the window opens on OxeCode. Its load
 * starts after the window's first paint, so the boot splash never waits on it; the language takes longer, so the first
 * render still finds it there.
 */
export function startChunks(): Promise<unknown> {
  if (startAppView() !== 'code' || BASE_STYLES.some(styles => !styles)) return Promise.resolve()
  const load = afterFirstPaint().then(() => CODE_SIDEBAR_CHUNK.load()).catch(() => undefined)
  return Promise.race([load, new Promise(resolve => { setTimeout(resolve, START_WAIT_MS) })])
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
