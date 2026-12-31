import { initI18n } from './index'

// Imported first by the renderer entry only. Start fetching the selected
// catalog while the shell evaluates. The first render still waits for it.
export const languageStart = performance.now()
export const languageReady = initI18n().catch(error => console.error('[i18n] could not start the translator', error))
