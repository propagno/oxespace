import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../../ui/Button'
import { Menu } from '../../ui/Overlay'

export interface HunkOpenMenuProps {
  targets: Array<{ line: number }>
  onOpen: (line: number) => void
}

export function HunkOpenMenu({ targets, onOpen }: HunkOpenMenuProps): ReactElement {
  const { t } = useTranslation('code')
  const label = t('editor.openInEditor')
  return <Menu
    align="end"
    compact
    label={label}
    trigger={<Button variant="secondary" size="sm" disabled={!targets.length}>{label}</Button>}
    items={targets.map(({ line }) => ({
      label: t('editor.hunkLine', { line }),
      ariaLabel: t('editor.openHunkLine', { line }),
      onSelect: () => onOpen(line)
    }))}
  />
}
