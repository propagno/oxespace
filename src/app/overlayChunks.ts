import { chunk, lazyFrom } from '../lib/chunk'

/** The palette's and menu bar's command lists, loaded after the first frame (T52). */
export const loadCommandContributors = () => import('../commands/CommandContributors')

/**
 * OXE-498 · The overlays a key or a menu opens: the command bar (Mod+K), the command menu (Mod+Shift+P) and Usage &
 * limits. They stay out of the boot bundle, and the idle preload (src/lib/idlePreload.ts) loads them after the first
 * screen. A first opening then renders at once: before, it suspended the window's boundary and paid the chunk, its
 * stylesheet and React's ~300 ms fallback hold (330–815 ms on CI).
 */
export const OVERLAY_CHUNKS = {
  commandBar: chunk(() => import('../components/CommandBar/CommandBarHost')),
  // The palette waits for the command lists (T52), so its first opening never shows an empty or partial list.
  commandMenu: chunk(() => Promise.all([import('../components/CommandMenu/CommandMenu'), loadCommandContributors()])),
  usage: chunk(() => import('../components/Usage/UsageModal'))
}
export const CommandBarHost = lazyFrom(OVERLAY_CHUNKS.commandBar, m => m.CommandBarHost)
export const CommandMenu = lazyFrom(OVERLAY_CHUNKS.commandMenu, ([m]) => m.CommandMenu)
export const UsageModal = lazyFrom(OVERLAY_CHUNKS.usage, m => m.UsageModal)

export const AgentConfigModal = lazyFrom(chunk(() => import('../components/Agents/AgentConfigModal')), m => m.AgentConfigModal)
export const DesignSystemPage = lazyFrom(chunk(() => import('../components/DesignSystem/DesignSystemPage')), m => m.DesignSystemPage)
export const DelegatedWorkDialog = lazyFrom(chunk(() => import('../components/Delegation/DelegatedWorkDialog')), m => m.DelegatedWorkDialog)
export const ProviderAccountsPanel = lazyFrom(chunk(() => import('../components/Threads/ProviderAccountsPanel')), m => m.ProviderAccountsPanel)
export const AddThreadProjectDialog = lazyFrom(chunk(() => import('../components/Threads/ThreadDialogs')), m => m.AddThreadProjectDialog)
export const SlashOverlay = lazyFrom(chunk(() => import('../components/SlashOverlay/SlashOverlay')), m => m.SlashOverlay)
export const ContainersPanel = lazyFrom(chunk(() => import('../components/Containers/ContainersPanel')), m => m.ContainersPanel)
export const AgentHooksPromptHost = lazyFrom(chunk(() => import('../components/AgentSessions/AgentHooksPromptHost')), m => m.AgentHooksPromptHost)
export const SchedulesHost = lazyFrom(chunk(() => import('../components/Schedules/SchedulesHost')), m => m.SchedulesHost)
export const NextAttentionHost = lazyFrom(chunk(() => import('../components/Attention/NextAttentionHost')), m => m.NextAttentionHost)
