import { navigateRadioCards } from '../../ui/Field'
import { memo, useEffect, useState, type ReactElement } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Check, Maximize2, Minimize2, Monitor, Moon, Sun } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { LANGUAGES, isLanguagePreference, resolveLanguage } from '../../../shared/i18n'
import type { UiDensity } from '../../../shared/types/workspace'
import { UI_SCALE_STEPS, UI_SCALE_DEFAULT } from '../../../shared/uiScale'
import { type Appearance, type ColorScheme, type SurfaceStyle } from '../../design/mode'
import { getThemeIdentity } from '../../design/themeIdentity'
import { runThemeTransition } from '../../design/themeTransition'
import { useColorMode } from '../../design/useColorMode'
import type { MotionPreference } from '../../design/motion'
import { systemLocale } from '../../i18n'
import { useNavigationPrefs } from '../../store/navigation-prefs.store'
import { useSettingsStore } from '../../store/settings.store'
import { useWorkspaceStore } from '../../store/workspace.store'
import { ThemeSignatureGlyph } from '../Branding/ThemeSignatureGlyph'
import { Button, Card, InfoHint, SegmentedControl, Select } from '../../ui'
import { AppearanceLiveStage } from './AppearanceLiveStage'
import styles from './AppearanceSettings.module.css'

const MODES: Array<{ id: Appearance; icon: typeof Sun }> = [
  { id: 'system', icon: Monitor },
  { id: 'light', icon: Sun },
  { id: 'dark', icon: Moon }
]

const percent = (factor: number): string => `${Math.round(factor * 100)}%`
const SCALE_OPTIONS = UI_SCALE_STEPS.map(step => ({ value: String(step), label: percent(step) }))
const SURFACE_STYLES: SurfaceStyle[] = ['default', 'pure']
const MOTIONS: MotionPreference[] = ['system', 'reduce', 'full']
const DENSITY_ICONS: Record<UiDensity, ReactElement> = {
  compact: <Minimize2 size={14} aria-hidden="true" />,
  comfortable: <Maximize2 size={14} aria-hidden="true" />
}

function Preview({ mode, surface, scheme }: { mode: Appearance; surface: SurfaceStyle; scheme: ColorScheme }): ReactElement {
  const half = (tone: 'light' | 'dark') => <div className={styles.half} data-mode={tone} data-surface={surface} data-scheme={scheme} />
  return <div className={styles.preview} data-preview={mode} aria-hidden="true">{mode === 'system' ? <>{half('light')}{half('dark')}</> : half(mode)}</div>
}

/** Light, dark or system mode for the whole app; named by `labelledBy`, or "Appearance". */
function ModeOptions({ labelledBy }: { labelledBy?: string }): ReactElement {
  const { t } = useTranslation('settings')
  const appearance = useSettingsStore(state => state.appearance)
  const setAppearance = useSettingsStore(state => state.setAppearance)
  const surfaceStyle = useSettingsStore(state => state.surfaceStyle)
  const colorScheme = useSettingsStore(state => state.colorScheme)
  return <div className={styles.options} role="radiogroup" onKeyDown={navigateRadioCards} aria-labelledby={labelledBy} aria-label={labelledBy ? undefined : t('appearance.title')}>
    {MODES.map(({ id, icon: Icon }) => <button key={id} type="button" role="radio" aria-checked={appearance === id} tabIndex={appearance === id ? 0 : -1} className={styles.option} onClick={event => runThemeTransition(() => setAppearance(id), event)}>
      <Preview mode={id} surface={surfaceStyle} scheme={colorScheme} />
      <span className={styles.label}><Icon size={14} aria-hidden="true" />{t(`appearance.mode.${id}.label`)}{appearance === id && <Check size={14} aria-hidden="true" />}</span>
      <span className={styles.hint}>{t(`appearance.mode.${id}.hint`)}</span>
    </button>)}
  </div>
}

const SCHEME_GROUPS: ReadonlyArray<{ id: 'oxespace' | 'classics'; schemes: readonly ColorScheme[] }> = [
  { id: 'oxespace', schemes: ['mandacaru', 'xingo', 'terracota', 'atalaia', 'xilogravura'] },
  { id: 'classics', schemes: ['default', 'obsidian', 'flexoki', 'nord', 'catppuccin', 'dracula', 'gruvbox', 'solarized'] }
]

/** OXESpace signature and classic Minimal color scheme picker with live swatch previews. */
function ColorSchemeOptions(): ReactElement {
  const { t, i18n } = useTranslation('settings')
  const isEnglish = i18n.language.toLowerCase().startsWith('en')
  const colorScheme = useSettingsStore(state => state.colorScheme)
  const setColorScheme = useSettingsStore(state => state.setColorScheme)
  const surfaceStyle = useSettingsStore(state => state.surfaceStyle)
  const activeMode = useColorMode()
  return <section className={styles.group} aria-labelledby="appearance-scheme-title">
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <h3 id="appearance-scheme-title" className={styles.groupTitle}>{t('appearance.scheme.title')}</h3>
      <InfoHint field={t('appearance.scheme.title')} content={t('appearance.scheme.hint')} />
    </div>
    <div className={styles.schemeGroups} role="radiogroup" onKeyDown={navigateRadioCards} aria-labelledby="appearance-scheme-title">
      {SCHEME_GROUPS.map(group => (
        <div key={group.id} className={styles.schemeSubgroup} data-scheme-group={group.id}>
          <h4 className={styles.schemeSubgroupTitle}>{t(`appearance.scheme.groups.${group.id}`)}</h4>
          <div className={styles.schemes}>
            {group.schemes.map(id => {
              const identity = getThemeIdentity(id)
              const optionLabel = t(`appearance.scheme.options.${id}`)
              return (
                <Card
                  key={id}
                  interactive
                  padding="sm"
                  role="radio"
                  aria-label={identity?.title ?? optionLabel}
                  aria-description={identity ? (isEnglish ? identity.originEn : identity.origin) : undefined}
                  aria-checked={colorScheme === id} tabIndex={colorScheme === id ? 0 : -1}
                  className={styles.schemeCard}
                  data-signature={identity ? 'true' : undefined}
                  onClick={event => runThemeTransition(() => setColorScheme(id), event)}
                >
                  <div className={styles.schemePreview} data-mode={activeMode} data-surface={surfaceStyle} data-scheme={id} aria-hidden="true" />
                  <span className={styles.schemeLabel}>
                    <span className={styles.schemeTitle}>
                      {identity && <ThemeSignatureGlyph scheme={identity.id} size={14} blooming={colorScheme === id} className={styles.schemeGlyph} />}
                      <span>{optionLabel}</span>
                    </span>
                    {colorScheme === id && <Check size={14} className="oxe-confirm" aria-hidden="true" />}
                  </span>
                  {identity && <span className={styles.schemeSubtitle}>{isEnglish ? identity.subtitleEn : identity.subtitle}</span>}
                  {identity && <span className={styles.schemeOrigin}>{isEnglish ? identity.originEn : identity.origin}</span>}
                </Card>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  </section>
}

/** Minimal surface contrast preset: Default graphite/chrome vs True Black OLED / Pure White. */
function SurfaceStyleOptions(): ReactElement {
  const { t } = useTranslation('settings')
  const surfaceStyle = useSettingsStore(state => state.surfaceStyle)
  const setSurfaceStyle = useSettingsStore(state => state.setSurfaceStyle)
  const options = SURFACE_STYLES.map(value => ({ value, label: t(`appearance.surface.${value}.label`) }))
  return <section className={styles.group} aria-labelledby="appearance-surface-title">
    <h3 id="appearance-surface-title" className={styles.groupTitle}>{t('appearance.surface.title')}</h3>
    <p className={styles.hint}>{t(`appearance.surface.${surfaceStyle}.hint`)}</p>
    <SegmentedControl label={t('appearance.surface.title')} value={surfaceStyle} options={options} onChange={setSurfaceStyle} />
  </section>
}

/** Interface scale, app-wide density and motion; shown only in the app's Settings, not per workspace. */
function ScaleAndDensity(): ReactElement {
  const { t } = useTranslation('settings')
  const uiScale = useSettingsStore(state => state.uiScale)
  const setUiScale = useSettingsStore(state => state.setUiScale)
  const density = useSettingsStore(state => state.density)
  const setDensity = useSettingsStore(state => state.setDensity)
  const threadDensity = useNavigationPrefs(state => state.threadDensity)
  const setThreadDensity = useNavigationPrefs(state => state.setThreadDensity)
  const motion = useSettingsStore(state => state.motion)
  const setMotion = useSettingsStore(state => state.setMotion)
  // Workspaces saved before density became app-wide keep the density they had, so they stay overrides until the person says otherwise.
  const ownDensity = useWorkspaceStore(useShallow(state => state.workspaces.filter(workspace => workspace.uiDensity !== 'default').map(workspace => workspace.id)))
  const updateWorkspace = useWorkspaceStore(state => state.updateSettings)
  const scale = UI_SCALE_STEPS.find(step => step === uiScale) ?? UI_SCALE_DEFAULT
  const motionOptions = MOTIONS.map(value => ({ value, label: t(`appearance.motion.${value}.label`) }))
  const densityOptions = (['compact', 'comfortable'] as const).map(value => ({ value, label: t(`appearance.density.${value}`), icon: DENSITY_ICONS[value] }))
  return <>
    <section className={styles.group} aria-labelledby="appearance-scale-title">
      <h3 id="appearance-scale-title" className={styles.groupTitle}>{t('appearance.scale.title')}</h3>
      <p className={styles.hint}>{t('appearance.scale.hint', { scale: percent(uiScale) })}</p>
      <SegmentedControl label={t('appearance.scale.title')} value={String(scale)} options={SCALE_OPTIONS} onChange={value => setUiScale(Number(value))} />
    </section>
    <section className={styles.group} aria-labelledby="appearance-density-title">
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <h3 id="appearance-density-title" className={styles.groupTitle}>{t('appearance.density.title')}</h3>
        <InfoHint field={t('appearance.density.title')} content={t('appearance.density.hint')} />
      </div>
      <SegmentedControl label={t('appearance.density.title')} value={density} options={densityOptions} onChange={setDensity} />
      {ownDensity.length > 0 && <p className={styles.override} data-testid="workspace-density-override">
        <span>{t('appearance.density.workspaceOverride', { count: ownDensity.length })}</span>
        <Button variant="secondary" size="sm" onClick={() => { for (const workspaceId of ownDensity) void updateWorkspace({ workspaceId, uiDensity: 'default' }).catch(() => {}) }}>{t('appearance.density.useAppInWorkspaces')}</Button>
      </p>}
      {threadDensity !== null && <p className={styles.override} data-testid="thread-density-override">
        <span>{t('appearance.density.threadOverride', { density: t(`appearance.density.${threadDensity}`) })}</span>
        <Button variant="secondary" size="sm" onClick={() => setThreadDensity(null)}>{t('appearance.density.useAppInThread')}</Button>
      </p>}
    </section>
    <section className={styles.group} aria-labelledby="appearance-motion-title">
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <h3 id="appearance-motion-title" className={styles.groupTitle}>{t('appearance.motion.title')}</h3>
        <InfoHint field={t('appearance.motion.title')} content={t(`appearance.motion.${motion}.hint`)} />
      </div>
      <SegmentedControl label={t('appearance.motion.title')} value={motion} options={motionOptions} onChange={setMotion} />
    </section>
  </>
}

/** The interface language; each language is named in itself, so a person who cannot read the current one still finds theirs. */
function LanguagePicker(): ReactElement {
  const { t } = useTranslation(['settings', 'common'])
  const language = useSettingsStore(state => state.language)
  const setLanguage = useSettingsStore(state => state.setLanguage)
  const languages = [
    { value: 'system', label: t('appearance.language.system', { language: t(`common:languageName.${resolveLanguage(systemLocale())}`) }) },
    ...LANGUAGES.map(id => ({ value: id, label: t(`common:languageName.${id}`) }))
  ]
  return <section className={styles.group}>
    <Select
      label={<span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>{t('appearance.language.title')}<InfoHint field={t('appearance.language.title')} content={t('appearance.language.hint')} /></span>}
      options={languages}
      value={language}
      data-testid="settings-language"
      onChange={event => { if (isLanguagePreference(event.target.value)) setLanguage(event.target.value) }}
    />
  </section>
}

// Mount the preview on the next frame without rendering all the controls again.
function DeferredAppearanceStage(): ReactElement {
  const [stageReady, setStageReady] = useState(false)
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setStageReady(true))
    return () => window.cancelAnimationFrame(frame)
  }, [])
  return stageReady ? <AppearanceLiveStage /> : <div className={styles.stageSlot} aria-hidden="true" />
}

/**
 * Light, dark or system mode for the whole app. With `global`, also the
 * Minimal color scheme, surface preset, interface scale, app-wide density,
 * motion and language (Settings › Appearance); workspace settings show the mode only.
 */
export const AppearanceSettings = memo(function AppearanceSettings({ global = false }: { global?: boolean }): ReactElement {
  const { t } = useTranslation('settings')
  if (!global) return <ModeOptions />
  return <div className={styles.stack}>
    <DeferredAppearanceStage />
    <section className={styles.group} aria-labelledby="appearance-mode-title">
      <h3 id="appearance-mode-title" className={styles.groupTitle}>{t('appearance.mode.title')}</h3>
      <ModeOptions labelledBy="appearance-mode-title" />
    </section>
    <ColorSchemeOptions />
    <SurfaceStyleOptions />
    <ScaleAndDensity />
    <LanguagePicker />
  </div>
})
