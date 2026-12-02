import type { ReactElement } from 'react'
import type { SignatureThemeId } from '../../design/themeIdentity'

export interface ThemeSignatureGlyphProps {
  scheme: SignatureThemeId
  size?: number
  /** Highlights the signature accent motif (e.g. Mandacaru golden night bloom, Atalaia sunlit arch). */
  blooming?: boolean
  className?: string
}

/**
 * Crisp geometric inline SVGs for the 5 OXESpace signature themes (12px–96px).
 * Drawn on a 24×24 unit grid using `currentColor` + semantic CSS tokens only.
 */
export function ThemeSignatureGlyph({
  scheme,
  size = 16,
  blooming = false,
  className
}: ThemeSignatureGlyphProps): ReactElement {
  const accentFill = blooming ? 'var(--brand-sun, var(--accent))' : 'currentColor'

  switch (scheme) {
    case 'mandacaru':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={className}
          data-theme-glyph="mandacaru"
          data-blooming={blooming ? 'true' : undefined}
          aria-hidden="true"
          focusable="false"
        >
          {/* Central Mandacaru trunk */}
          <path d="M12 21V6.5" />
          {/* Left arm */}
          <path d="M12 15.5H8.5A1.5 1.5 0 0 1 7 14v-3.5" />
          {/* Higher right arm */}
          <path d="M12 12.5h3.5A1.5 1.5 0 0 0 17 11V8" />
          {/* Ground line */}
          <path d="M8.5 21h7" strokeOpacity={0.55} />
          {/* Night-blooming flower crown when Easter Egg is active */}
          {blooming ? (
            <g data-glyph-bloom="true" stroke="none">
              <circle cx={12} cy={4} r={2} fill={accentFill} />
              <circle cx={9.4} cy={4.6} r={0.95} fill="var(--accent)" />
              <circle cx={14.6} cy={4.6} r={0.95} fill="var(--accent)" />
            </g>
          ) : (
            <circle cx={12} cy={4.5} r={0.9} fill="currentColor" stroke="none" opacity={0.65} />
          )}
        </svg>
      )

    case 'xingo':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={className}
          data-theme-glyph="xingo"
          data-blooming={blooming ? 'true' : undefined}
          aria-hidden="true"
          focusable="false"
        >
          {/* Terraced left & right Xingó canyon cliffs */}
          <path d="M3 6h4.5l1.8 4.5-1.3 4.5H3" />
          <path d="M21 5.5h-4.5L14.7 10l1.3 5H21" />
          {/* Subtle canyon strata notches */}
          <path d="M3 10.5h4.2M16.8 10.5H21" strokeOpacity={0.45} />
          {/* Curved São Francisco emerald river wave */}
          <path
            d="M4 18.5c2.8-1.6 5.2-1.6 8 0s5.2 1.6 8 0"
            stroke={blooming ? 'var(--accent)' : 'currentColor'}
            strokeWidth={blooming ? 2 : 1.7}
          />
          <path
            d="M6.5 21c2.1-1 3.7-1 5.5 0s3.4 1 5.5 0"
            stroke={blooming ? 'var(--accent)' : 'currentColor'}
            strokeOpacity={0.55}
          />
        </svg>
      )

    case 'terracota':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={className}
          data-theme-glyph="terracota"
          data-blooming={blooming ? 'true' : undefined}
          aria-hidden="true"
          focusable="false"
        >
          {/* Artisan pottery amphora rim, neck, belly & foot */}
          <path d="M9 4h6" />
          <path d="M10 4v2.4c0 .9-.7 1.7-1.7 2.4C6.4 10 5.5 11.8 5.5 14c0 3 2.2 5.4 4.5 6h4c2.3-.6 4.5-3 4.5-6 0-2.2-.9-4-2.8-5.2-1-.7-1.7-1.5-1.7-2.4V4" />
          <path d="M9 20h6" />
          {/* Nordestino geometric diamond motif across the clay belly */}
          <path
            d="M12 10.7 14.8 13.5 12 16.3 9.2 13.5Z"
            fill={blooming ? accentFill : 'none'}
            stroke={blooming ? 'var(--accent)' : 'currentColor'}
          />
        </svg>
      )

    case 'atalaia':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={className}
          data-theme-glyph="atalaia"
          data-blooming={blooming ? 'true' : undefined}
          aria-hidden="true"
          focusable="false"
        >
          {/* Iconic Arcos da Orla de Atalaia (Aracaju, SE) */}
          <path d="M3.5 16.5V12a2.5 2.5 0 0 1 5 0v4.5" />
          <path
            d="M7 16.5V9.5a5 5 0 0 1 10 0v7"
            stroke={blooming ? 'var(--accent)' : 'currentColor'}
          />
          <path d="M15.5 16.5V12a2.5 2.5 0 0 1 5 0v4.5" />
          {/* Gentle Atlantic horizon wave */}
          <path
            d="M2.5 19.5c2.4-1.1 4.6-1.1 7 0s4.6 1.1 7 0c1.6-.7 3.2-.9 5-.2"
            strokeOpacity={0.7}
          />
          {blooming && <circle cx={12} cy={7.2} r={1.2} fill={accentFill} stroke="none" />}
        </svg>
      )

    case 'xilogravura':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.65}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={className}
          data-theme-glyph="xilogravura"
          data-blooming={blooming ? 'true' : undefined}
          aria-hidden="true"
          focusable="false"
        >
          {/* Woodcut cordel stamp frame */}
          <rect x={3.2} y={3.2} width={17.6} height={17.6} rx={1.6} />
          {/* Radiating sertão sun carved inside the print frame */}
          <circle
            cx={12}
            cy={12}
            r={3}
            fill={blooming ? accentFill : 'none'}
            stroke={blooming ? 'var(--accent)' : 'currentColor'}
          />
          <path d="M12 6.2V7.6M12 16.4v1.4M6.2 12h1.4M16.4 12h1.4" />
          <path d="M7.9 7.9l1 1M15.1 15.1l1 1M16.1 7.9l-1 1M8.9 15.1l-1 1" strokeOpacity={0.75} />
        </svg>
      )
  }
}
