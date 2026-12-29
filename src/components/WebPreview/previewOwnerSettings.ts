export interface PreviewDeviceChoice {
  deviceId: string | null
  rotated: boolean
}

export interface PreviewOwnerSettings {
  allowExternal: boolean
  agentAutomation: boolean
  autoVerifyChoice: boolean | null
  zoom: number
  deviceChoice: PreviewDeviceChoice
}

const DEFAULT_DEVICE_CHOICE: PreviewDeviceChoice = { deviceId: null, rotated: false }
const DEFAULT_OWNER_SETTINGS: PreviewOwnerSettings = {
  allowExternal: false,
  // Main activates a new panel by default. Never show another owner as authorized before hydration.
  agentAutomation: false,
  autoVerifyChoice: null,
  zoom: 100,
  deviceChoice: DEFAULT_DEVICE_CHOICE
}
/** Per-owner preview access and display preferences kept across panel unmounts and chat switches while the window runs (OXE-442). */
const keptSettings = new Map<string, PreviewOwnerSettings>()

export function readKeptSettings(ownerKey: string): PreviewOwnerSettings {
  return keptSettings.get(ownerKey) ?? DEFAULT_OWNER_SETTINGS
}

export function writeKeptSettings(ownerKey: string, patch: Partial<PreviewOwnerSettings>): PreviewOwnerSettings {
  const next: PreviewOwnerSettings = { ...readKeptSettings(ownerKey), ...patch }
  keptSettings.set(ownerKey, next)
  return next
}

/** Resets cached per-owner preview settings (intended for test isolation). */
export function resetKeptPreviewSettings(): void {
  keptSettings.clear()
}

// Persist only a user's opt-out. A stored preference cannot grant access in main.
function accessKey(ownerKey: string): string { return 'oxe.browser.agent-off.' + ownerKey }

export function agentOptOut(ownerKey: string): boolean {
  try { return localStorage.getItem(accessKey(ownerKey)) === '1' }
  catch { return true }
}

export function rememberAgentChoice(ownerKey: string, enabled: boolean): void {
  try {
    if (enabled) localStorage.removeItem(accessKey(ownerKey))
    else localStorage.setItem(accessKey(ownerKey), '1')
  } catch { /* The live session still enforces the choice when storage is unavailable. */ }
}
