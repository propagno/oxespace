import { useEffect, useId, useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { RichText } from '../../i18n/RichText'
import { Button, InfoHint, SegmentedControl, applyWithUndo } from '../../ui'
import { eventToChord } from '../../keyboard/chords'
import {
  KEYBINDINGS, chordsFor, conflictsFor, conflictsWith, isOverridden, type Keybinding, type KeybindingId, type KeybindingScope
} from '../../keyboard/keybindings'
import { bindingLabel, scopeLabel } from '../../keyboard/labels'
import { useSettingsStore } from '../../store/settings.store'
import { KeyChords } from '../Keyboard/KeyChord'
import { KeyboardVisualMap, primaryKeyOfChord } from './KeyboardVisualMap'
import styles from '../Keyboard/Keyboard.module.css'

const SCOPES: KeybindingScope[] = ['global', 'code', 'terminal', 'thread', 'oxequery']

/** Settings › Keyboard: every shortcut, changeable one by one, with a warning when two share a key. */
export function KeyboardSettings(): ReactElement {
  const overrides = useSettingsStore(state => state.keybindingOverrides)
  const setOverride = useSettingsStore(state => state.setKeybindingOverride)
  const resetAll = useSettingsStore(state => state.resetKeybindings)
  const [capturing, setCapturing] = useState<KeybindingId | null>(null)
  const conflictId = useId()
  const scopeId = useId()
  const resetSummary = useRef<HTMLSpanElement>(null)
  const cancelCapture = () => { setCapturing(null); setRefused(null) }
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [scopeFilter, setScopeFilter] = useState<'all' | KeybindingScope>('all')
  /** The last shortcut pressed for the row being changed that another command already uses. */
  const [refused, setRefused] = useState<{ id: KeybindingId; text: string } | null>(null)
  const { t, i18n } = useTranslation('settings')
  const isPt = i18n.language.toLowerCase().startsWith('pt')

  useEffect(() => {
    if (!capturing) return
    const onKeyDown = (event: KeyboardEvent): void => {
      // Capture phase plus stopPropagation keeps Escape from also closing Settings
      // and the chord from reaching the app's own shortcuts.
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) { setCapturing(null); setRefused(null); return }
      const chord = eventToChord(event)
      if (!chord) return
      // Two commands on one key fire together. The shortcut is refused and the row keeps waiting for another one.
      const taken = conflictsWith(capturing, [chord])
      if (taken.length) {
        setRefused({ id: capturing, text: t('keyboard.taken', { chord, bindings: taken.map(other => `${bindingLabel(other)} (${scopeLabel(other.scope)})`).join(', ') }) })
        return
      }
      setOverride(capturing, [chord])
      setCapturing(null)
      setRefused(null)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [capturing, setOverride, t])

  const keyCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const binding of KEYBINDINGS as readonly Keybinding[]) {
      for (const chord of chordsFor(binding.id as KeybindingId)) {
        const key = primaryKeyOfChord(chord)
        if (key) counts.set(key, (counts.get(key) ?? 0) + 1)
      }
    }
    return counts
  }, [overrides])

  const groups = SCOPES
    .filter(scope => scopeFilter === 'all' || scopeFilter === scope)
    .map(scope => ({
      scope,
      bindings: (KEYBINDINGS as readonly Keybinding[]).filter(binding => {
        if (binding.scope !== scope) return false
        if (!selectedKey) return true
        return chordsFor(binding.id as KeybindingId).some(chord => primaryKeyOfChord(chord) === selectedKey)
      })
    }))
    .filter(group => group.bindings.length > 0)
  const handleResetAll = async (): Promise<void> => {
    cancelCapture()
    const previous = { ...useSettingsStore.getState().keybindingOverrides }
    const applied = await applyWithUndo({
      apply: async () => { resetAll() },
      undo: async () => {
        // A new edit made while the toast is open takes precedence over the old binding.
        useSettingsStore.setState(state => ({ keybindingOverrides: { ...previous, ...state.keybindingOverrides } }))
      },
      done: t('keyboard.restored')
    })
    if (applied) resetSummary.current?.focus({ preventScroll: true })
  }

  const customized = Object.keys(overrides).length

  return <section className="settings-general" data-testid="keyboard-settings">
    <div className="settings-title-row">
      <h2>{t('keyboard.title')}</h2>
      <InfoHint field={t('keyboard.title')} content={<RichText text={t('keyboard.intro')} />} />
    </div>
    <KeyboardVisualMap keyCounts={keyCounts} selectedKey={selectedKey} onSelectKey={key => { cancelCapture(); setSelectedKey(key) }} />
    <SegmentedControl<'all' | KeybindingScope>
      label={isPt ? 'Escopo de atalhos' : 'Shortcut scope'}
      value={scopeFilter}
      onChange={scope => { cancelCapture(); setScopeFilter(scope) }}
      options={[
        { value: 'all', label: isPt ? 'Todos' : 'All' },
        ...SCOPES.map(scope => ({ value: scope, label: scopeLabel(scope) }))
      ]}
    />
    {groups.map(group => <div key={group.scope}>
      <h3>{scopeLabel(group.scope)}</h3>
      <div className="settings-general-card">
        <ul className={`${styles.list} ${styles.settingsList}`} aria-label={t('keyboard.shortcuts', { scope: scopeLabel(group.scope) })}>
          {group.bindings.map(binding => {
            const id = binding.id as KeybindingId
            const conflicts = conflictsFor(id)
            const active = capturing === id
            const name = bindingLabel(binding)
            return <li key={id} className={`${styles.row} ${styles.settingsRow}`} data-keybinding={id}>
              <span className={styles.settingsLabel}>
                <span>{name}</span>
                {binding.fixed && <span className={styles.capturing}>{t('keyboard.fixedReason')}</span>}
                {conflicts.length > 0 && <span className={styles.warning} role="status">
                  {t('keyboard.alsoUsed', { bindings: conflicts.map(other => `${bindingLabel(other)} (${scopeLabel(other.scope)})`).join(', ') })}
                </span>}
                {active && <span className={styles.capturing} role="status">{t('keyboard.capturing')}</span>}
                {active && refused?.id === id && <span className={styles.warning} role="status" id={conflictId} data-testid="shortcut-taken">{refused.text}</span>}
              </span>
              <span className={styles.actions}>
                <KeyChords chords={chordsFor(id)} />
                {binding.fixed ? <span className={styles.fixed}>{t('keyboard.fixed')}</span> : <>
                <Button size="sm" variant="ghost" className={styles.rowAction} data-shown={active || undefined} aria-pressed={active} aria-describedby={active && refused?.id === id ? conflictId : undefined} aria-label={t('keyboard.changeLabel', { name })}
                  onClick={() => { setRefused(null); setCapturing(active ? null : id) }}>{active ? t('keyboard.pressKeys') : t('keyboard.change')}</Button>
                {/* S-04: Reset only for a shortcut that differs from its default; the empty cell keeps the columns. */}
                {isOverridden(id)
                  ? <Button size="sm" variant="ghost" className={styles.rowAction} aria-label={t('keyboard.resetLabel', { name })} onClick={event => {
                    const change = event.currentTarget.parentElement?.querySelector<HTMLButtonElement>('button[aria-pressed]')
                    cancelCapture()
                    setOverride(id, null)
                    change?.focus({ preventScroll: true })
                  }}>{t('keyboard.reset')}</Button>
                  : <span aria-hidden="true" />}
                <Button size="sm" variant="ghost" className={styles.rowAction} disabled={chordsFor(id).length === 0} aria-label={t('keyboard.offLabel', { name })} onClick={() => setOverride(id, [])}>{t('keyboard.off')}</Button>
                </>}
              </span>
            </li>
          })}
        </ul>
      </div>
    </div>)}
    <div className="settings-inline-actions">
      <Button variant="secondary" aria-describedby={scopeId} disabled={!customized} onClick={() => void handleResetAll()}>{t('keyboard.resetAll')}</Button>
      <span id={scopeId} ref={resetSummary} tabIndex={-1} className={styles.resetScope}>{t(customized ? 'keyboard.resetScope' : 'keyboard.defaults')}</span>
    </div>
  </section>
}
