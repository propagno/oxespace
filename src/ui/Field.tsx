import { ChevronDown } from 'lucide-react'
import { forwardRef, useId, type CSSProperties, type InputHTMLAttributes, type KeyboardEvent, type ReactElement, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react'
import { cx } from './cx'
import styles from './Field.module.css'

interface FieldChrome {
  label?: ReactNode
  hint?: ReactNode
  /** Marks the control invalid and is read with it. */
  error?: ReactNode
}

/** Label, hint and error around one control; ids are wired for screen readers. */
function Field({ id, label, hint, error, children }: FieldChrome & { id: string; children: ReactNode }): ReactElement {
  return <div className={styles.field}>
    {label && <label className={styles.label} htmlFor={id}>{label}</label>}
    {children}
    {error ? <span id={`${id}-error`} className={styles.error} role="alert">{error}</span> : hint ? <span id={`${id}-hint`} className={styles.hint}>{hint}</span> : null}
  </div>
}

/** A caller's persistent instructions must survive local validation and vice versa. */
function fieldAria(id: string, { hint, error }: FieldChrome, props: Pick<InputHTMLAttributes<HTMLInputElement>, 'aria-describedby' | 'aria-invalid'>) {
  const local = error ? `${id}-error` : hint ? `${id}-hint` : undefined
  const ids = new Set([local, ...(props['aria-describedby']?.split(/\s+/) ?? [])].filter(Boolean))
  return {
    'aria-invalid': error ? true : props['aria-invalid'],
    'aria-describedby': [...ids].join(' ') || undefined
  }
}

export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'>, FieldChrome {
  /** Monospace input, for paths, commands and identifiers. */
  mono?: boolean
}

export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField({ label, hint, error, mono, className, id, ...rest }, ref) {
  const auto = useId(), inputId = id ?? auto
  const input = <input ref={ref} id={inputId} className={cx(styles.input, mono && styles.mono, className)} {...rest} {...fieldAria(inputId, { hint, error }, rest)} />
  return label || hint || error ? <Field id={inputId} label={label} hint={hint} error={error}>{input}</Field> : input
})

export interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement>, FieldChrome {
  mono?: boolean
}

export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea({ label, hint, error, mono, className, id, ...rest }, ref) {
  const auto = useId(), inputId = id ?? auto
  const area = <textarea ref={ref} id={inputId} className={cx(styles.textarea, mono && styles.mono, className)} {...rest} {...fieldAria(inputId, { hint, error }, rest)} />
  return label || hint || error ? <Field id={inputId} label={label} hint={hint} error={error}>{area}</Field> : area
})

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement>, FieldChrome {
  options?: Array<{ value: string; label: string; disabled?: boolean }>
}

/** A native select: the platform's own list, keyboard and screen-reader behavior. */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select({ label, hint, error, options, className, id, children, ...rest }, ref) {
  const auto = useId(), inputId = id ?? auto
  const select = <span className={styles.selectWrap}>
    <select ref={ref} id={inputId} className={cx(styles.select, className)} {...rest} {...fieldAria(inputId, { hint, error }, rest)}>
      {options?.map(option => <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
      {children}
    </select>
    <ChevronDown size={12} className={styles.selectChevron} aria-hidden="true" />
  </span>
  return label || hint || error ? <Field id={inputId} label={label} hint={hint} error={error}>{select}</Field> : select
})

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: ReactNode
}

export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox({ label, className, ...rest }, ref) {
  return <label className={cx(styles.check, className)}><input ref={ref} type="checkbox" {...rest} />{label}</label>
})

export interface SwitchProps {
  checked: boolean
  onChange: (checked: boolean) => void
  /** Visible label; when absent, `ariaLabel` names the switch. */
  label?: ReactNode
  description?: ReactNode
  ariaLabel?: string
  disabled?: boolean
}

/** On/off setting that applies immediately. A row with label and description when `label` is set. */
export function Switch({ checked, onChange, label, description, ariaLabel, disabled }: SwitchProps): ReactElement {
  const id = useId()
  const control = <button type="button" role="switch" aria-checked={checked} aria-label={label ? undefined : ariaLabel} aria-labelledby={label ? `${id}-label` : undefined}
    aria-describedby={description ? `${id}-description` : undefined} className={styles.switch} disabled={disabled} onClick={() => onChange(!checked)} />
  if (!label) return control
  return <div className={styles.switchRow}>
    <span className={styles.switchText}><span id={`${id}-label`} className={styles.label}>{label}</span>{description && <span id={`${id}-description`} className={styles.hint}>{description}</span>}</span>
    {control}
  </div>
}

export interface SliderProps {
  id?: string
  value: number
  min: number
  max: number
  step?: number
  onChange: (value: number) => void
  /** Formatted value shown next to the track in --font-mono tabular-nums. Defaults to String(value). */
  valueLabel?: ReactNode
  ariaLabel?: string
  disabled?: boolean
  className?: string
}

/** Continuous or stepped range slider with a brand track, accent fill, visible focus ring and mono tabular readout. */
export const Slider = forwardRef<HTMLInputElement, SliderProps>(function Slider(
  { id, value, min, max, step = 1, onChange, valueLabel, ariaLabel, disabled, className },
  ref
): ReactElement {
  const auto = useId()
  const inputId = id ?? auto
  const span = max - min
  const pct = span > 0 ? Math.min(100, Math.max(0, ((value - min) / span) * 100)) : 0
  const precision = (String(step).split('.')[1] ?? '').length
  const clampStep = (raw: number): number => {
    const clamped = Math.min(max, Math.max(min, raw))
    return precision > 0 ? Number(clamped.toFixed(precision)) : Math.round(clamped)
  }
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (disabled) return
    let next: number | null = null
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = clampStep(value + step)
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next = clampStep(value - step)
    else if (event.key === 'Home') next = min
    else if (event.key === 'End') next = max
    if (next === null) return
    event.preventDefault()
    if (next !== value) onChange(next)
  }
  return (
    <div data-ui="slider" className={cx(styles.slider, className)}>
      <div className={styles.sliderControl}>
        <div className={styles.sliderTrack} aria-hidden="true">
          <div className={styles.sliderFill} style={{ width: `${pct}%` }} />
        </div>
        <input
          ref={ref}
          id={inputId}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          aria-label={ariaLabel}
          aria-valuetext={typeof valueLabel === 'string' ? valueLabel : undefined}
          className={styles.sliderInput}
          onChange={event => onChange(Number(event.currentTarget.value))}
          onKeyDown={handleKeyDown}
        />
      </div>
      <output htmlFor={inputId} className={styles.sliderValue}>
        {valueLabel ?? value}
      </output>
    </div>
  )
})

function nextRadioIndex(event: KeyboardEvent, count: number, index: number): number | undefined {
  const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
  if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.nativeEvent.isComposing || !count || index < 0) return
  if (!step && event.key !== 'Home' && event.key !== 'End') return
  event.preventDefault()
  event.stopPropagation()
  return event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : (index + step + count) % count
}

/** Settings cards can be grouped under several headings inside one radio group. */
export function navigateRadioCards(event: KeyboardEvent<HTMLElement>): void {
  const group = event.currentTarget
  const cards = Array.from(group.querySelectorAll<HTMLButtonElement>('button[role="radio"]:not(:disabled):not([aria-disabled="true"])'))
    .filter(card => card.closest('[role="radiogroup"]') === group && !card.closest('[hidden], [inert]'))
  const current = cards.findIndex(card => card === event.target)
  const next = nextRadioIndex(event, cards.length, current)
  if (next === undefined || next === current) return
  cards[next].focus()
  cards[next].click()
}

/** Arrow keys move the choice of a radio group to the next option and focus it (roving tab stop). */
function radioKeys<T extends string>(options: Array<{ value: T }>, onChange: (value: T) => void) {
  return (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const targetIndex = nextRadioIndex(event, options.length, index)
    if (targetIndex === undefined) return
    const next = options[targetIndex]
    onChange(next.value)
    const group = event.currentTarget.parentElement
    // Move focus in the same key event so rapid navigation cannot steal focus back after Tab.
    const target = Array.from(group?.children ?? []).find(node => node instanceof HTMLElement && node.dataset.value === next.value)
    if (target instanceof HTMLElement) target.focus()
  }
}

export interface SegmentedControlProps<T extends string> {
  /** `null`: no option is chosen (a value not known, such as a mode that could not be read); none reads as checked. */
  value: T | null
  onChange: (value: T) => void
  /** `tone: 'danger'` paints the option red while it is chosen (a production environment). */
  options: Array<{ value: T; label: ReactNode; icon?: ReactNode; tone?: 'danger'; /** Turns this one option off (a choice not available yet); arrow keys pass over it. */ disabled?: boolean }>
  label: string
  className?: string
  /** Off while a change saves: the options read as unavailable instead of ignoring a click. */
  disabled?: boolean
}

/** A few mutually exclusive choices shown side by side; arrow keys move between them. Each option is a 24 px target at least. */
export function SegmentedControl<T extends string>({ value, onChange, options, label, className, disabled = false }: SegmentedControlProps<T>): ReactElement {
  const enabled = options.filter(option => !option.disabled)
  const stop = enabled.find(option => option.value === value) ?? enabled[0]
  const keys = radioKeys(enabled, onChange)
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => { const at = enabled.indexOf(options[index]); if (at >= 0) keys(event, at) }
  return <div data-ui="segmented-control" role="radiogroup" aria-label={label} aria-disabled={disabled || undefined} className={cx(styles.segmented, className)}>
    {options.map((option, index) => <button key={option.value} type="button" data-ui="segmented-option" role="radio" data-value={option.value} data-tone={option.tone} aria-checked={option.value === value} tabIndex={option === stop ? 0 : -1} disabled={disabled || option.disabled}
      className={styles.segment} onClick={() => onChange(option.value)} onKeyDown={event => move(event, index)}>{option.icon}{option.label}</button>)}
  </div>
}

export interface SwatchPickerProps<T extends string> {
  value: T
  onChange: (value: T) => void
  /** `color` is a token (`var(--avatar-2)`); an option without one is "no colour", drawn as an empty ring. */
  options: Array<{ value: T; label: string; color?: string }>
  label: string
}

/** A row of colour dots to choose one from. The dot is 18 px; the button around it, the target, is 24×24. */
export function SwatchPicker<T extends string>({ value, onChange, options, label }: SwatchPickerProps<T>): ReactElement {
  const move = radioKeys(options, onChange)
  const stop = options.some(option => option.value === value) ? value : options[0]?.value
  return <div role="radiogroup" aria-label={label} className={styles.swatches}>
    {options.map((option, index) => <button key={option.value} type="button" role="radio" data-value={option.value} aria-checked={option.value === value} aria-label={option.label}
      tabIndex={option.value === stop ? 0 : -1} className={styles.swatch} data-swatch="" data-empty={option.color ? undefined : ''} style={option.color ? { '--swatch-color': option.color } as CSSProperties : undefined}
      onClick={() => onChange(option.value)} onKeyDown={event => move(event, index)} />)}
  </div>
}

/** A keyboard key, as in a shortcut hint. */
export function Kbd({ children }: { children: ReactNode }): ReactElement {
  return <kbd className={styles.kbd}>{children}</kbd>
}

/**
 * The error under a control the primitives do not draw (a code editor, a textarea inside a custom layout). Point the
 * control at it with aria-describedby={id} and aria-invalid; it is announced when it appears.
 */
export function FieldError({ id, children, className }: { id?: string; children: ReactNode; className?: string }): ReactElement {
  return <span id={id} className={cx(styles.error, className)} role="alert">{children}</span>
}
