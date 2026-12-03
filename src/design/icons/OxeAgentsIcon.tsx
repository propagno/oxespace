import type { ReactElement, SVGProps } from 'react'

// OXESpace bespoke mode icon: OxeAgents, a geometric companion silhouette with pill eyes.
// 24 px grid, 2 px stroke, round caps and joins — matches OxeCodeIcon, OxeChatIcon, and OxeQueryIcon.
type Props = SVGProps<SVGSVGElement> & { size?: number; title?: string }

export function OxeAgentsIcon({ size = 24, title, ...rest }: Props): ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M12 4.5v2" />
      <rect x="4" y="6.5" width="16" height="13" rx="4.5" />
      <path d="M9.5 11.5v2.5M14.5 11.5v2.5" />
    </svg>
  )
}
