import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { Tooltip } from './Tooltip'
import { cx } from './cx'
import styles from './Button.module.css'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'link'
export type ButtonSize = 'sm' | 'md' | 'lg'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Standalone text actions use secondary (default) so they read as buttons before hover.
   * Reserve ghost for controls whose surroundings already signal interaction, such as toolbar icons. */
  variant?: ButtonVariant
  /** md, the default, is `.button` itself and emits no data-size; sm and lg are styled by data-size. */
  size?: ButtonSize
  /** Shows a spinner and blocks clicks while an action runs. */
  loading?: boolean
  icon?: ReactNode
  /** A square, icon-only button; the caller supplies the accessible name. */
  square?: boolean
}

/** The one button. Primary is for the single main action of a view; most buttons are secondary or ghost. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = 'secondary', size, loading = false, icon, square = false, className, children, disabled, type = 'button', onClick, ...rest }, ref) {
  // While loading the button keeps its focus (a disabled one would drop it mid-action): it says it is busy and
  // unavailable, and ignores clicks, a form submit included.
  return <button ref={ref} type={type} data-ui={square ? "icon-button" : "button"} data-size={size} data-variant={variant} className={cx(styles.button, className)}
    {...rest} disabled={disabled} aria-disabled={loading || rest['aria-disabled']} aria-busy={loading || rest['aria-busy']}
    onClick={loading ? event => { event.preventDefault(); event.stopPropagation() } : onClick}>
    {loading ? <span className={styles.spinner} aria-hidden="true" /> : icon}
    {children}
  </button>
})

export interface IconButtonProps extends Omit<ButtonProps, 'children' | 'icon'> {
  /** Required: icon-only buttons are named for screen readers and get it as a tooltip title. */
  label: string
  icon: ReactNode
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton({ label, icon, variant = 'ghost', className, title, ...rest }, ref) {
  const button = <Button ref={ref} variant={variant} aria-label={label} title={title} square className={className} icon={icon} {...rest} />
  return title === undefined && !rest.disabled ? <Tooltip content={label}>{button}</Tooltip> : button
})

/** Buttons joined edge to edge, such as a split action. */
export function ButtonGroup({ children, label }: { children: ReactNode; label: string }) {
  return <div role="group" aria-label={label} className={styles.group}>{children}</div>
}
