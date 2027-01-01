import { ArrowRight, Bot, FolderGit2, GitBranch, Shield, Sparkles } from 'lucide-react'
import { threadAgentName } from '../../../shared/threadProviders'
import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { ConversationThread, ThreadProvider } from '../../../shared/types/thread'
import type { AgentFaceConfig } from '../../../shared/types/oxe-agents'
import { i18n } from '../../i18n'
import { MARK_PATH, MARK_VIEWBOX } from '../../design/brand'
import { isSignatureTheme } from '../../design/themeIdentity'
import { useColorScheme } from '../../design/useColorMode'
import { useSettingsStore } from '../../store/settings.store'
import { ThemeSignatureGlyph } from '../Branding/ThemeSignatureGlyph'
import { SergipeMascot } from '../OxeAgents/mascots'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { WorktreeCreationNotices } from '../Worktree/WorktreeCreationNotices'
import { Button, cx } from '../../ui'
import styles from './NewConversationScreen.module.css'

const STARTERS = ['tour', 'review', 'bugs', 'next'] as const
const DEFAULT_AGENT_STARTER_KEYS = [
  'standaloneEmpty.starter1',
  'standaloneEmpty.starter2',
  'standaloneEmpty.starter3'
] as const

export interface StandaloneAgentEmptyInfo {
  name: string
  brief?: string
  provider?: string
  model?: string
  face?: AgentFaceConfig
  starters?: string[]
}

/** A conversation whose worktree notices the person dismissed; a per-window convenience, the notices stay in its data. */
const noticesDismissedKey = (threadId: string): string => `oxe-worktree-notices-dismissed:${threadId}`
function noticesDismissed(threadId: string): boolean {
  try { return localStorage.getItem(noticesDismissedKey(threadId)) === '1' } catch { return false }
}

/**
 * Starters fill the composer; the person reads and sends them, nothing is sent on click. They are written in the
 * interface language, so the agent answers in it too.
 */
export function threadStarters(): { id: (typeof STARTERS)[number]; label: string; prompt: string }[] {
  return STARTERS.map(id => ({ id, label: i18n.t(`thread:opening.starter.${id}.label`), prompt: i18n.t(`thread:opening.starter.${id}.prompt`) }))
}

/**
 * The opening of a conversation with no messages yet (AG-11 row 1.0): the Ramo mark, where the agent will work, and the
 * four approved starters in a 2×2 grid.
 */
export function ThreadEmptyState({ thread, branch, onStarter }: { thread: ConversationThread; branch?: string | null; onStarter: (prompt: string) => void }): ReactElement {
  const { t } = useTranslation('thread')
  const agent = threadAgentName(thread.provider)
  const folder = thread.rootPath.split(/[\\/]/).filter(Boolean).at(-1) ?? thread.rootPath
  const [dismissedId, setDismissedId] = useState<string | null>(null)
  const dismissed = dismissedId === thread.id || noticesDismissed(thread.id)
  const notices = dismissed ? [] : thread.ownedWorktree?.notices ?? []
  const dismiss = (): void => {
    setDismissedId(thread.id)
    try { localStorage.setItem(noticesDismissedKey(thread.id), '1') } catch { /* this window only, then */ }
  }
  const domScheme = useColorScheme()
  const storeScheme = useSettingsStore(state => state.colorScheme)
  const activeScheme = domScheme !== 'default' ? domScheme : storeScheme
  return <section className="thread-opening" aria-label={t('opening.label')} data-testid="thread-empty">
    {isSignatureTheme(activeScheme) && <ThemeSignatureGlyph scheme={activeScheme} size={148} className="thread-theme-watermark" />}
    <div className="thread-opening-hero">
      <span className="thread-opening-medallion" aria-hidden="true">
        <svg className="thread-opening-mark" viewBox={MARK_VIEWBOX} width={26} height={26} aria-hidden="true" focusable="false"><path d={MARK_PATH} fill="currentColor" /></svg>
      </span>
      {/* A worktree of its own is named by its branch in the title: its folder carries a random suffix nobody chose. */}
      <h2 data-ui="new-conversation-title" className={styles.title}>{t('opening.title', { agent, folder: thread.ownedWorktree?.branch ?? folder })}</h2>
    </div>
    <ul className="thread-opening-context" aria-label={t('opening.context')}>
      <li data-ui="context-picker" className={styles.picker} title={thread.rootPath}><FolderGit2 size={13} aria-hidden="true" />{folder}</li>
      {branch && <li data-ui="context-picker" className={styles.picker}><GitBranch size={13} aria-hidden="true" />{branch}</li>}
      <li data-ui="context-picker" className={styles.picker}><Shield size={13} aria-hidden="true" />{t(`opening.access.${thread.access ?? 'read-only'}`)}</li>
      {thread.model && <li data-ui="context-picker" className={styles.picker}><Sparkles size={13} aria-hidden="true" />{thread.model}</li>}
    </ul>
    <WorktreeCreationNotices notices={notices} report={dismissed ? null : thread.ownedWorktree?.report ?? null} onDismiss={dismiss} />
    <div className={cx("thread-opening-starters", styles.starters)} role="group" aria-label={t('opening.starters')}>
      {threadStarters().map(starter => <Button key={starter.id} data-ui="starter" variant="ghost" className={cx("thread-opening-starter", styles.starter)} title={starter.prompt} aria-description={starter.prompt} onClick={() => onStarter(starter.prompt)}>
        <strong>{starter.label}</strong>
      </Button>)}
    </div>
  </section>
}

/**
 * Opening stage for a personal agent conversation (`oxeagent:<slug>`), aligned visually with
 * ThreadEmptyState & NewConversationScreen: medallion + SergipeMascot, editorial hero title,
 * calm 65ch brief, context metadata chips, and lightweight icon-anchored starter cards.
 */
export function StandaloneAgentEmptyState({
  agent,
  thread,
  onStarter
}: {
  agent: StandaloneAgentEmptyInfo
  thread: ConversationThread
  onStarter: (prompt: string) => void
}): ReactElement {
  const { t } = useTranslation('thread')
  const domScheme = useColorScheme()
  const storeScheme = useSettingsStore(state => state.colorScheme)
  const activeScheme = domScheme !== 'default' ? domScheme : storeScheme
  const provider = (thread.provider ?? agent.provider) as ThreadProvider | undefined
  const model = thread.model ?? (thread.provider === agent.provider ? agent.model : undefined)
  const starters = (
    agent.starters && agent.starters.length > 0
      ? agent.starters
      : DEFAULT_AGENT_STARTER_KEYS.map(key => t(key))
  ).slice(0, 4)

  return (
    <section className="thread-opening" aria-label={agent.name} data-testid="standalone-agent-empty">
      {isSignatureTheme(activeScheme) && <ThemeSignatureGlyph scheme={activeScheme} size={148} className="thread-theme-watermark" />}
      <div className="thread-opening-hero">
        <span className="thread-opening-medallion" aria-hidden="true">
          {agent.face?.shape ? (
            <SergipeMascot face={agent.face} size={26} state="idle" interactive decorative />
          ) : (
            <Bot size={22} className="thread-opening-mark" aria-hidden="true" />
          )}
        </span>
        <h2 data-ui="new-conversation-title" className={styles.title}>{agent.name}</h2>
      </div>
      <p className={styles.agentEmptyBrief}>
        {agent.brief?.trim() || t('standaloneEmpty.briefFallback')}
      </p>
      <ul className="thread-opening-context" aria-label={t('opening.context')}>
        {provider && (
          <li data-ui="context-picker" className={styles.picker}>
            <AgentProviderIcon provider={provider} size={13} />
            {threadAgentName(provider)}
          </li>
        )}
        <li data-ui="context-picker" className={styles.picker}>
          <Shield size={13} aria-hidden="true" />
          {t(`opening.access.${thread.access ?? 'read-only'}`)}
        </li>
        {model && (
          <li data-ui="context-picker" className={styles.picker}>
            <Sparkles size={13} aria-hidden="true" />
            {model}
          </li>
        )}
      </ul>
      <div className={cx(styles.starters, styles.agentStarters)} role="group" aria-label={t('standaloneEmpty.startersLabel')}>
        {starters.map((starter, index) => (
          <Button
            key={`${index}-${starter}`}
            data-ui="starter"
            className={styles.starter}
            title={starter}
            onClick={() => onStarter(starter)}
          >
            <span className={styles.starterIcon} aria-hidden="true">
              <Sparkles size={14} />
            </span>
            <span className={styles.starterCopy}>
              <strong>{starter}</strong>
            </span>
            <ArrowRight size={14} className={styles.starterArrow} aria-hidden="true" />
          </Button>
        ))}
      </div>
    </section>
  )
}
