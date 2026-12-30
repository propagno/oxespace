import { navigateRadioCards } from '../../ui/Field'
import { useState, type ReactElement } from 'react'
import { Volume2, VolumeX } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Card, toast } from '../../ui'
import styles from './NotificationSoundStudio.module.css'

type SoundPresetId = 'triangulo' | 'marimba' | 'pulso' | 'silencio'

interface SoundPreset {
  id: SoundPresetId
  bars: readonly number[]
  notes: readonly [number, number][]
}

const SOUND_PRESETS: readonly SoundPreset[] = [
  { id: 'triangulo', bars: [4, 9, 14, 10, 6], notes: [[1318, 0.08], [1760, 0.14]] },
  { id: 'marimba', bars: [6, 12, 8, 13, 5], notes: [[523, 0.09], [659, 0.12]] },
  { id: 'pulso', bars: [5, 10, 7, 5, 3], notes: [[440, 0.11]] },
  { id: 'silencio', bars: [3, 3, 3, 3, 3], notes: [] }
]

const SOUND_STORAGE_KEY = 'oxe.notifications.soundPreset'

function readSavedPreset(): SoundPresetId {
  try {
    const saved = localStorage.getItem(SOUND_STORAGE_KEY)
    if (saved === 'triangulo' || saved === 'marimba' || saved === 'pulso' || saved === 'silencio') return saved
  } catch { /* ignore */ }
  return 'triangulo'
}

function playSynthChime(notes: readonly [number, number][]): void {
  if (!notes.length || typeof window === 'undefined') return
  const AudioCtor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (typeof AudioCtor !== 'function') return
  try {
    const ctx = new AudioCtor()
    let offset = ctx.currentTime
    for (const [freq, dur] of notes) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, offset)
      gain.gain.setValueAtTime(0.001, offset)
      gain.gain.exponentialRampToValueAtTime(0.08, offset + 0.015)
      gain.gain.exponentialRampToValueAtTime(0.001, offset + dur)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(offset)
      osc.stop(offset + dur + 0.02)
      offset += dur * 0.72
    }
    window.setTimeout(() => { void ctx.close().catch(() => undefined) }, 600)
  } catch { /* Audio blocked or unsupported */ }
}

/**
 * Interactive acoustic sound audition strip inside Settings › Notifications.
 * Clicking a card previews the synthesized chime and fires a live Sonner toast.
 */
export function NotificationSoundStudio({
  enabled,
  onEnableChange
}: {
  enabled: boolean
  onEnableChange: (next: boolean) => void
}): ReactElement {
  const { t } = useTranslation('settings')
  const [selected, setSelected] = useState<SoundPresetId>(() => (enabled ? readSavedPreset() : 'silencio'))

  const choose = (preset: SoundPreset): void => {
    setSelected(preset.id)
    try { localStorage.setItem(SOUND_STORAGE_KEY, preset.id) } catch { /* ignore */ }
    if (preset.id === 'silencio') {
      onEnableChange(false)
      return
    }
    if (!enabled) onEnableChange(true)
    playSynthChime(preset.notes)
    toast({
      title: t('liveStudios.sound.toastTitle', { label: t(`liveStudios.sound.${preset.id}`) }),
      description: t('liveStudios.sound.toastDesc'),
      intent: 'info',
      duration: 2400
    })
  }

  return (
    <div className={styles.grid} role="radiogroup" onKeyDown={navigateRadioCards} aria-label={t('liveStudios.sound.groupLabel')} data-testid="notification-sound-studio">
      {SOUND_PRESETS.map(preset => {
        const active = (enabled ? selected : 'silencio') === preset.id
        return (
          <Card
            key={preset.id}
            interactive
            padding="sm"
            role="radio"
            aria-checked={active} tabIndex={active ? 0 : -1}
            className={styles.card}
            onClick={() => choose(preset)}
          >
            <div className={styles.head}>
              {preset.id === 'silencio' ? <VolumeX size={13} aria-hidden="true" /> : <Volume2 size={13} aria-hidden="true" />}
              <span>{t(`liveStudios.sound.${preset.id}`)}</span>
            </div>
            <span className={styles.wave} aria-hidden="true">
              {preset.bars.map((height, idx) => (
                <span key={idx} className={styles.bar} style={{ height: `${height}px` }} />
              ))}
            </span>
          </Card>
        )
      })}
    </div>
  )
}
