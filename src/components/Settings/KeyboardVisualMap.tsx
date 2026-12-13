import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Badge, Button } from '../../ui'
import styles from './KeyboardVisualMap.module.css'

const KEY_ROWS: ReadonlyArray<readonly string[]> = [
  ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
  ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', ','],
  ['Z', 'X', 'C', 'V', 'B', 'N', 'M', '/', 'Tab', 'Enter']
]

/** Extract the final key token from a normalized chord string (e.g. "Ctrl+Shift+P" -> "P"). */
export function primaryKeyOfChord(chord: string): string {
  const parts = chord.split('+').map(p => p.trim()).filter(Boolean)
  const last = parts[parts.length - 1] ?? ''
  if (last.length === 1) return last.toUpperCase()
  return last
}

/**
 * Interactive visual keyboard map for Settings › Keyboard.
 * Highlights keys bound to shortcuts and filters the shortcut list on click.
 */
export function KeyboardVisualMap({
  keyCounts,
  selectedKey,
  onSelectKey
}: {
  keyCounts: ReadonlyMap<string, number>
  selectedKey: string | null
  onSelectKey: (key: string | null) => void
}): ReactElement {
  const { i18n } = useTranslation('settings')
  const isPt = i18n.language.toLowerCase().startsWith('pt')
  const visibleBoundKeys = KEY_ROWS.flat().filter(k => (keyCounts.get(k) ?? 0) > 0).length

  return (
    <div className={styles.map} data-testid="keyboard-visual-map">
      <div className={styles.header}>
        <div className={styles.title}>
          <strong>{isPt ? 'Mapa de teclas' : 'Key map'}</strong>
          <Badge intent="info">{visibleBoundKeys} {isPt ? 'teclas no mapa' : 'mapped keys'}</Badge>
        </div>
        {selectedKey ? (
          <Button size="sm" variant="secondary" onClick={() => onSelectKey(null)}>
            {isPt ? `Limpar filtro (${selectedKey})` : `Clear filter (${selectedKey})`}
          </Button>
        ) : (
          <span className={styles.hint}>{isPt ? 'Clique numa tecla destacada para filtrar.' : 'Click a highlighted key to filter.'}</span>
        )}
      </div>

      <div className={styles.rows} role="group" aria-label={isPt ? 'Filtrar por tecla' : 'Filter by key'}>
        {KEY_ROWS.map((row, rowIndex) => (
          <div key={rowIndex} className={styles.row}>
            {row.map(key => {
              const count = keyCounts.get(key) ?? 0
              const active = selectedKey === key
              return (
                <Button
                  key={key}
                  size="sm"
                  variant={active ? 'primary' : 'ghost'}
                  className={styles.keyCap}
                  data-bound={count > 0 ? 'true' : undefined}
                  data-active={active ? 'true' : undefined}
                  data-multi={count > 1 ? 'true' : undefined}
                  disabled={count === 0}
                  aria-pressed={active}
                  aria-label={count > 0 ? `${key}: ${count} ${isPt ? (count === 1 ? 'atalho' : 'atalhos') : (count === 1 ? 'shortcut' : 'shortcuts')}` : key}
                  onClick={() => onSelectKey(active ? null : key)}
                  title={count > 0 ? `${key} · ${count} ${isPt ? (count === 1 ? 'atalho' : 'atalhos') : (count === 1 ? 'shortcut' : 'shortcuts')}` : key}
                >
                  <span className={styles.keyLabel}>{key}</span>
                  {count > 1 ? <span className={styles.count} aria-hidden="true">·{count}</span> : null}
                </Button>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}
