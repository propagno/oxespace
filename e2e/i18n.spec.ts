import { expect, test } from '@playwright/test'
import { launchApp } from './helpers/launch'
import { openSettings } from './helpers/settings'

// The other specs run in English (e2e/electron-main.cjs pins it); this one starts on a Brazilian Portuguese system.
test('opens in Brazilian Portuguese on a Portuguese system and switches to English from Settings', async () => {
  const { app, page } = await launchApp({ locale: 'pt-BR' })
  try {
    await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR')
    const views = page.getByRole('tablist', { name: 'Visão do aplicativo' })
    await expect(views.getByRole('tab', { name: 'OxeCode', exact: true })).toHaveAttribute('title', /^OxeCode: terminais e agentes nos seus workspaces \(.+\)$/)
    await expect(views.getByRole('tab', { name: 'OxeChat', exact: true })).toHaveAttribute('title', /^OxeChat: conversas com um agente \(.+\)$/)

    await openSettings(page, 'Abrir configurações')
    await expect(page.getByRole('dialog', { name: 'Configurações', exact: true })).toBeVisible()
    // The dialog is renamed when the language changes, so it is found by role alone.
    const settings = page.getByRole('dialog')
    // The application pages are listed straight away since 1.5: the scope selector above them is gone.
    const categories = settings.getByRole('navigation', { name: 'Categorias das configurações' })
    await categories.getByRole('button', { name: /^Agentes/ }).click()
    await expect(settings.getByRole('heading', { name: 'Agentes', exact: true })).toBeVisible()
    await expect(settings.getByTestId('btn-discover-agents')).toHaveAccessibleName('Verificar agentes')
    await categories.getByRole('button', { name: /^Dados & Sistema/ }).click()
    await settings.getByRole('tab', { name: 'Sobre', exact: true }).click()
    await expect(settings.getByRole('button', { name: 'Procurar atualizações', exact: true })).toBeVisible()
    await categories.getByRole('button', { name: /^Aparência/ }).click()
    await expect(settings.getByRole('heading', { name: 'Aparência', exact: true })).toBeVisible()
    await expect(settings.getByRole('radiogroup', { name: 'Modo' }).getByRole('radio', { name: /^Escuro/ })).toBeVisible()

    const language = settings.getByRole('combobox', { name: /^Idioma\b/ })
    await expect(language).toHaveValue('system')
    await expect(language.locator('option[value="system"]')).toHaveText('Sistema (Português (Brasil))')
    await language.selectOption('en')

    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(settings.getByRole('heading', { name: 'Appearance', exact: true })).toBeVisible()
    await expect(settings.getByRole('combobox', { name: /^Language\b/ })).toHaveValue('en')
    await expect(settings.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: /^Data & System/ })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(settings).toBeHidden()
    await expect(page.getByRole('tablist', { name: 'Application view' })).toBeVisible()

    // The choice survives a restart of the window.
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(page.getByRole('tablist', { name: 'Application view' })).toBeVisible()
  } finally {
    await app.close()
  }
})
