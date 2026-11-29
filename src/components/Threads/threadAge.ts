import { i18n } from '../../i18n'

/** How long ago a conversation last moved, as the sidebar says it ("now", "5m", "3h", "2d"). */
export function relativeAge(timestamp: number, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - timestamp) / 60000))
  const t = i18n.t.bind(i18n)
  return minutes < 1 ? t('thread:sidebar.age.now') : minutes < 60 ? t('thread:sidebar.age.minutes', { count: minutes }) : minutes < 1440 ? t('thread:sidebar.age.hours', { count: Math.floor(minutes / 60) }) : t('thread:sidebar.age.days', { count: Math.floor(minutes / 1440) })
}
