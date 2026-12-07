import type { Locator, Page } from '@playwright/test'

/**
 * Opens Settings the way a person would on this screen. Since 1.5.2 the title bar has no Settings button (the user's
 * call, 13/11): it is in every sidebar's footer ("Open settings"), in the menu bar and on Mod+,. A screen with no
 * sidebar (first run) opens it with the shortcut. `name` is the footer button's accessible name in the test's language.
 *
 * The title bar comes first: on a slow CI machine a fresh profile shows the sidebar for a moment before the first-run
 * screen replaces it, and a click aimed at that footer then waited out the whole test (OXE-103, Windows shard 2/3 on
 * main since #790). A footer that goes away before the click hands over to the shortcut.
 */
/**
 * BRD-23 (OXE-100): the application's Settings are nine sections. A section of several pages lists them in its
 * "Pages in this section" radio group. Opens `section` in the nav (its button's name starts with the section label,
 * then its hint) and, when given, its page.
 */
const LEGACY_SECTION_MAP: Record<string, { section: string; page?: string }> = {
  Notifications: { section: 'General', page: 'Notifications' },
  'Agents & permissions': { section: 'Security & Permissions' },
  'MCP and Skills': { section: 'MCP & Skills' },
  'Phone and devices': { section: 'Devices & Integrations', page: 'Phone and devices' },
  Git: { section: 'Devices & Integrations', page: 'GitHub' },
  GitHub: { section: 'Devices & Integrations', page: 'GitHub' },
  Keyboard: { section: 'Terminal & Shortcuts', page: 'Keyboard' },
  About: { section: 'Data & System', page: 'About' },
  'Data and privacy': { section: 'Data & System', page: 'Data and privacy' },
  'Agent activity': { section: 'Data & System', page: 'Agent activity' },
  Diagnostics: { section: 'Data & System', page: 'Diagnostics' }
}

export async function openSettingsPage(scope: Page | Locator, section: string, pageName?: string): Promise<void> {
  let targetSection = section
  let targetPage = pageName
  if (section === 'Agents & permissions' && pageName === 'Agents') {
    targetSection = 'Agents & Accounts'
    targetPage = undefined
  } else if (LEGACY_SECTION_MAP[section]) {
    targetSection = LEGACY_SECTION_MAP[section].section
    targetPage = pageName ?? LEGACY_SECTION_MAP[section].page
  }
  await scope.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: new RegExp(`^${targetSection.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`) }).first().click()
  if (targetPage) await scope.getByRole('radiogroup', { name: 'Pages in this section' }).getByRole('radio', { name: targetPage, exact: true }).click()
}

export async function openSettings(page: Page, name = 'Open settings'): Promise<void> {
  await page.locator('button[data-app-mode]').first().waitFor()
  const button = page.getByRole('button', { name, exact: true }).first()
  if (await button.isVisible()) {
    try {
      await button.click({ timeout: 3000 })
      return
    } catch {
      // The sidebar left meanwhile (first run): the shortcut below.
    }
  }
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Comma' : 'Control+Comma')
}
