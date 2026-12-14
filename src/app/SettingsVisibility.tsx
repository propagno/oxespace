import type { ReactElement } from 'react'
import { useUIStore } from '../store/ui.store'

type Visibility = { isSettingsOpen: boolean; isWorkspaceSettingsOpen: boolean }

// Opening a dialog should not re-render the workspace and mounted views behind it.
export function SettingsVisibility({ allowWorkspace, children }: {
  allowWorkspace: boolean
  children: (visibility: Visibility) => ReactElement
}): ReactElement | null {
  const isSettingsOpen = useUIStore(state => state.isSettingsOpen)
  const isWorkspaceSettingsOpen = useUIStore(state => state.isWorkspaceSettingsOpen)
  return isSettingsOpen || (allowWorkspace && isWorkspaceSettingsOpen)
    ? children({ isSettingsOpen, isWorkspaceSettingsOpen })
    : null
}
