import type { ReactElement, ReactNode } from 'react'
import { SettingsPageTitle } from '../../ui/Settings'

export function SettingsContentHeader({
  kicker,
  title,
  titleId,
  description,
  actions
}: {
  kicker: string
  title: string
  titleId: string
  description?: string
  actions?: ReactNode
}): ReactElement {
  return (
    <header className="settings-content-header">
      <div>
        <span className="settings-content-kicker">{kicker}</span>
        <SettingsPageTitle id={titleId}>{title}</SettingsPageTitle>
        {description && <p className="settings-content-description">{description}</p>}
      </div>
      {actions ? <div className="settings-content-actions">{actions}</div> : null}
    </header>
  )
}
