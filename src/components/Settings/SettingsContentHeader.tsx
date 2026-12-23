import type { ReactElement, ReactNode } from 'react'
import { InfoHint } from '../../ui'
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
  description?: ReactNode
  actions?: ReactNode
}): ReactElement {
  return (
    <header className="settings-content-header">
      <div>
        <span className="settings-content-kicker">{kicker}</span>
        <div className="settings-content-title-row">
          <SettingsPageTitle id={titleId}>{title}</SettingsPageTitle>
          {description && <InfoHint field={title} content={description} />}
        </div>
      </div>
      {actions ? <div className="settings-content-actions">{actions}</div> : null}
    </header>
  )
}
