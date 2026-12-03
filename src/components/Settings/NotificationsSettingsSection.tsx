import { Bell } from 'lucide-react'
import { useEffect, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentHookAgent, AgentHooksStatus } from '../../../shared/types/agent-hooks'
import { RichText } from '../../i18n/RichText'
import { useSettingsStore } from '../../store/settings.store'
import { Button, SettingRow, Switch } from '../../ui'
import { SettingsSection as SettingsCard } from '../../ui/Settings'
import { FinishSoundSetting, NotificationModesSetting } from './NotificationSettings'
import { SettingsContentHeader } from './SettingsContentHeader'

const AGENT_HOOK_LABEL: Record<AgentHookAgent, string> = { 'claude-code': 'Claude Code', codex: 'Codex' }

function AgentHooksSetting(): ReactElement | null {
  const [statuses, setStatuses] = useState<AgentHooksStatus[] | null>(null)
  const [busy, setBusy] = useState<AgentHookAgent | null>(null)
  const { t } = useTranslation('settings')

  useEffect(() => {
    let cancelled = false
    void Promise.resolve(window.oxe?.agentHooks?.status?.())
      .then((next) => { if (!cancelled) setStatuses(Array.isArray(next) ? next : null) })
      .catch(() => { if (!cancelled) setStatuses(null) })
    return () => { cancelled = true }
  }, [])

  if (!statuses) return null

  const toggle = async (status: AgentHooksStatus): Promise<void> => {
    setBusy(status.agent)
    try {
      const api = window.oxe.agentHooks
      const next = status.state === 'installed' ? await api.remove(status.agent) : await api.install(status.agent)
      setStatuses((current) => (current ?? []).map((s) => (s.agent === next.agent ? next : s)))
    } finally {
      setBusy(null)
    }
  }

  return (
    <SettingsCard title={t('hooks.title')} description={<RichText text={t('hooks.callout')} />}>
      {statuses.map((status) => (
        <SettingRow
          key={status.agent}
          label={AGENT_HOOK_LABEL[status.agent]}
          description={
            status.state === 'installed' ? t('hooks.installed')
              : status.state === 'partial' ? t('hooks.partial', { missing: status.missing.join(', ') })
                : status.state === 'not_installed' ? t('hooks.notInstalled')
                  : status.state === 'error' ? t('hooks.error', { detail: status.detail ?? t('hooks.unknownError') })
                    : undefined
          }
          control={
            <Switch
              checked={status.state === 'installed' || status.state === 'partial'}
              onChange={() => { if (busy === null) void toggle(status) }}
              ariaLabel={t('hooks.switchLabel', { agent: AGENT_HOOK_LABEL[status.agent] })}
            />
          }
        />
      ))}
    </SettingsCard>
  )
}

export function NotificationsSettingsSection(): ReactElement {
  const notificationsEnabled = useSettingsStore((s) => s.notificationsEnabled)
  const setNotificationsEnabled = useSettingsStore((s) => s.setNotificationsEnabled)
  const { t } = useTranslation('settings')
  const sendTest = (): void => {
    void window.oxe?.notifications?.notify({
      title: 'OXESpace',
      body: t('notifications.testBody'),
      paneId: 'test',
      workspaceId: 'test'
    }).catch(() => undefined)
  }

  return (
    <section className="settings-modal-content" aria-labelledby="settings-notifications-title">
      <SettingsContentHeader
        kicker={t('notifications.kicker')}
        title={t('notifications.title')}
        titleId="settings-notifications-title"
        description={t('notifications.description')}
      />

      <div className="settings-content-body settings-form">
        <SettingsCard title={t('center.pages.notifications.hint')}>
          <SettingRow
            label={t('notifications.notify')}
            description={t('notifications.notifyHint')}
            control={
              <Switch
                checked={notificationsEnabled}
                onChange={setNotificationsEnabled}
                ariaLabel={t('notifications.notify')}
              />
            }
          >
            <div className="settings-callout"><RichText text={t('notifications.onlyUnwatched')} /></div>
          </SettingRow>

          <SettingRow
            label={t('notifications.sendTest')}
            description={t('notifications.testBody')}
            control={
              <Button
                variant="secondary"
                size="sm"
                onClick={sendTest}
                disabled={!notificationsEnabled}
                data-testid="btn-test-notification"
              >
                <Bell size={14} aria-hidden="true" />
                {t('notifications.sendTest')}
              </Button>
            }
          />
        </SettingsCard>

        <NotificationModesSetting />

        <AgentHooksSetting />

        <FinishSoundSetting />
      </div>
    </section>
  )
}
