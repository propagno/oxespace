# OXESpace Design Engineering & Sergipe Identity Charter

> Before building or changing UI in this repository, read this file.
> Grounded in OXESpace's **Estética Sergipana de Atelier** and Emil Kowalski's design-engineering philosophy (`emilkowalski/skills`).

---

## 1. Identity: Terroir, Never Caricature

OXESpace is a serious, local-first developer workspace born in Sergipe, Brazil. Sergipe lives in **materiality, mineral/botanical OKLCH color, proportion, rhythm, and subtle delight** — never in noisy decoration, slow gimmicks, or jokes inside error messages.

- **Factory default scheme is `mandacaru`** (`DEFAULT_COLOR_SCHEME` in `src/design/mode.ts`), with all 5 signature Sergipe schemes (`mandacaru`, `xingo`, `terracota`, `atalaia`, `xilogravura`) front and center; classic schemes (`default` Minimal, `obsidian`, `flexoki`, `nord`, `catppuccin`, `dracula`, `gruvbox`, `solarized`) remain first-class alternatives.
- **One mark (`Ramo`)**: five round-ended columns on a 48×48 grid (`src/design/brand.ts`). Lives statically in chrome/icons and breathes organically in `OxeMotionMark` (live turns) and `BrandLoader` (boot / offline reconnect).
- **Signature atmospheres (`src/styles/theme-atmosphere.css`)**: stay whisper-subtle (2.5%–6.5% opacity), token-only, pointer-transparent, with eased multi-stop falloffs and zero contrast regression (WCAG AA/AAA enforced by `tests/design-tokens.test.ts`).
- **Mascots (`SergipeMascot`)**: calm and still when `idle` (never persistent infinite idle loops). Expressive motion activates only for `thinking`, `working`, `needs-you`, and `done`.

---

## 2. Motion Gate (Emil Kowalski Standards)

Before adding any animation, pass all four gates:

1. **Frequency**
   - **100+ times/day or keyboard-triggered** (`CommandPalette`, `CommandBar`, `ModeSwitch` view swap, sidebar collapse): **0ms. Never animate.**
   - **Tens of times/day** (buttons, cards, hovers, tooltips): near-imperceptible (`--duration-fast: 120ms`), `--ease-out`, `scale(0.97–0.985)` on `:active`. Subsequent toolbar tooltips skip animation (`[data-state='instant-open'] { transition: none; }`).
   - **Occasional** (dialogs, popovers, menus, drawers, toasts, hold-to-confirm): `--duration-base: 200ms` (drawers/sheets use `--ease-drawer`), compositor-only (`opacity`, `transform`/`translate`/`scale`, `clip-path`).
   - **Rare / first-time** (`FirstRun`, `AboutDialog` colophon bloom, `ThemeEasterEggBadge`, pairing success): the **only** tier where non-uniform stagger (≤280ms total, shrinking gaps) or celebratory bloom belongs. Never block interaction while animating.
2. **Curves (`src/design/tokens/scales.ts`)**
   - `--ease-out`: `cubic-bezier(0.23, 1, 0.32, 1)` — entrances, press feedback, popovers, tab indicators.
   - `--ease-in-out`: `cubic-bezier(0.77, 0, 0.175, 1)` — on-screen morphs & loops.
   - `--ease-drawer`: `cubic-bezier(0.32, 0.72, 0, 1)` — edge-attached drawers & sheets.
   - **Never `ease-in`** on UI elements. **Never overshoot (`--ease-emphasized`)** on high-frequency navigation controls.
3. **Physicality**
   - **Never animate from `scale(0)`** (or below `0.9` for UI confirmations). Start from `scale(0.92–0.97)` + `opacity: 0`; use subtle `filter: blur(2px)` on `.oxe-confirm` icon swaps.
   - **Origin-aware popovers & menus**: always bind `transform-origin` to Radix's `--radix-*-content-transform-origin` (modals stay centered).
   - **Hold-to-confirm is asymmetric**: `clip-path: inset(0 100% 0 0)` → `inset(0 0 0 0)` in `var(--duration-hold)` `linear` while holding, snapping back in `var(--duration-fast) var(--ease-out)` on release.
   - **Transitions over keyframes** for interruptible UI (`@starting-style` for entrances); never put entry keyframes on already-visible inline elements.
4. **Performance & Accessibility**
   - **Zero JS motion libraries** (renderer entry budget ≤ 299 KiB in `scripts/verify-bundle-budgets.mjs`). Prefer CSS transitions, `@starting-style`, and native WAAPI.
   - **Tokens only** (`tests/design-lint.test.ts`): no raw hex/rgb/oklch, pixel font sizes, numeric z-index, or hardcoded `ms`/`s` durations in CSS Modules.
   - **Reduced motion (`data-motion="reduce"`)**: read `document.documentElement.dataset.motion`, never raw `@media (prefers-reduced-motion)` outside `splash.css`. Also provide `@media (prefers-reduced-transparency: reduce)` fallbacks for `backdrop-filter`.

---

## 3. Typography & Micro-Craft

- **Optical tracking**: large headings (`--fs-display`, `--fs-xl`, wordmark) use negative tracking (`-0.02em` to `-0.025em`); body copy stays at `0`.
- **Tabular numerals**: all live clocks, counters, countdowns, and metrics use `font-variant-numeric: tabular-nums`.
- **No squished avatars/icons**: apply `flex: none` / `flex-shrink: 0`.
- **Bilingual parity**: every signature theme subtitle (`subtitle` / `subtitleEn`) and Easter egg (`pt` / `en`) respects the active UI language.

## 4. Geometry and hierarchy

The desktop geometry lives in [scales.ts](src/design/tokens/scales.ts). The [CSS generator](src/design/tokens/css.ts) emits the shapes beside the unlayered base tokens. Keep decorative rules in the legacy atmosphere layer. A normal declaration in that layer loses to an unlayered declaration on the same element, even with a more specific selector.

| CSS radius | Role | Mandacaru compact / comfortable |
| --- | --- | --- |
| `--radius-sm` | Nested detail | 4 / 6 px |
| `--radius-md` | Selected list row | 6 / 8 px |
| `--radius-control` | Field or button | 8 / 10 px |
| `--radius-lg` | Prompt or request | 12 / 14 px |
| `--radius-panel` | Exposed perimeter of a pane | 12 / 16 px |
| `--radius-menu` | Floating menu | 12 / 16 px |
| `--radius-xl` | Conversation composer | 16 / 20 px |
| `--radius-dialog` | Modal surface | 18 / 22 px |

- Use one outside gutter per group. Keep adjoining cells, editor gutters, diffs and terminal rows flush. At narrow widths remove the outer gutter before shrinking controls. Leave room for the focus ring and splitter hit area.
- Reserve full rounding for mode segments, pills, circular indicators and actions. Keep provider marks, Ramo and the Factory gate independent of theme curvature. Preserve semantic feedback for active controls and high-risk decisions.
- `MOBILE_RADII` drives the named dp values in `OxeRadius`. Compose groups and sheets use `MobileLayout`. Retain the 48 dp minimum touch target and keep the docked edge of a sheet square.
- Run `npm run tokens` and `npm run android:generate` after editing the scales. Both outputs should be stable on a second run. Check the catalog, the geometry tests, the brand contract and Android snapshot differences before changing a reference.
