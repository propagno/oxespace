# OXESpace brand: Obsidian Minimal

Since 1.6.3 (OXE-459, OXE-461, OXE-468, OXE-469) the interface is built on
[kepano/obsidian-minimal](https://github.com/kepano/obsidian-minimal): achromatic surfaces, one quiet accent, Inter for
the interface and IBM Plex Mono for code. The Mandacaru palette, its condensed type and its cactus motifs are retired;
only the monochrome Ramo mark stays.

## Idea

"Oxe" is an expression from the Brazilian Northeast. The product keeps that character in its name, its mark and the
names of the workspace colors; everything else steps back. The interface is a developer tool first: calm, legible and
out of the way, the way Minimal keeps a note on the page and the chrome at the edge.

## Symbol

**Ramo** (since 1.5.2): five solid, round-ended shapes on a 48-unit grid, a trunk with two branching arms. The trunk is 8
by 38; two arms 8 wide, each held to the trunk by a bridge; the right arm stands higher than the left. The branching
shape is also the product: one task that splits into agents and comes back together.

- Every end is a half circle: the radius is half the column width (4).
- On the app icon the symbol is `--logo-mark` (`#d8d8d8`) on the graphite tile `--logo-tile` (`#212121`), scaled to 75%:
  one column of breathing room around it. Monochrome since OXE-469.
- Inline, the symbol takes the current text color.
- Solid shapes hold where a stroke would disappear: the minimum is 12px.
- "Needs you" is its own sign (`NeedsYouIcon`, drawn in `--attn`), never part of the mark.

The wordmark is `oxespace` in lowercase, set in Inter Bold (`--font-display`, `--weight-bold`) at normal width.

The mark has one source: its geometry is in `src/design/brand.ts`, and the app icon's colors are the `--logo-tile` and
`--logo-mark` tokens (`LOGO` in `src/design/tokens/palette.ts`), the same in both modes.
`npm run generate:icon` writes `resources/icon.svg` and every icon file from them; the phone's launcher and
notification icons carry the same path (`MARK_PATH`). Nothing that draws the mark names a
color; `tests/brand-touchpoints.test.ts` enforces it and fails when an icon file drifts from the source.

## Color

The tokens live in `src/design/tokens/` and are generated into `src/styles/tokens.generated.css` and, for the phone,
`OxeTokens.kt`. Components read semantic roles only (`--surface-*`, `--tx-*`, `--bd-*`, `--fill-*`, `--intent-*`).

How the roles map onto Minimal's own variables (`src/scss/variables/dynamic-color.scss` and `theme.scss` upstream):

| Minimal | OXESpace role | Default light | Default dark |
|---|---|---|---|
| `--base-h/s/l` (0, 0%, 96% · 15%) | the achromatic neutral scale (`palette.ts`, chroma 0) | | |
| `bg1` · `--background-primary` | `--surface-canvas`, `--surface-base` | `#ffffff` | `#262626` |
| `bg2` · `--background-secondary` | `--surface-chrome` (sidebars, title and status bars) | `#f5f5f5` | `#212121` |
| `bg3` · `--background-modifier-hover` | `--fill-hover` | `#efefef` | `#303030` |
| `ui1` · `ui2` · `ui3` (borders) | `--bd-subtle` · `--bd-default` · `--bd-strong` | `#e6e6e6` · `#d6d6d6` · `#c2c2c2` | `#363636` · `#454545` · `#595959` |
| `tx1` · `tx2` · `tx3` | `--tx-primary` · `--tx-secondary` · `--tx-muted` | `#222222` · `#4e4e4e` · `#575757` | `#d1d1d1` · `#b8b8b8` · `#a9a9a9` |
| `ax1-3` · `--accent-h` 201 (Slate) | `--accent`, `--accent-hover`, `--tx-accent`, `--focus-ring` | Slate Blue, OKLCH hue 235 | Slate Blue, OKLCH hue 235 |
| `hl1` · `--text-selection` | `--fill-selected`, `--fill-selected-strong` | `#e6e6e6` | `#333333` |
| `--color-red … --color-pink` | `--intent-*`, `--attn`, `--k-*`, `--syn-*`, `--ansi-*` | the eight desaturated hues | the eight desaturated hues |

- **Surface presets.** Default, and Pure (Minimal's `minimal-light-white` and `minimal-dark-black`): Light White keeps
  every surface white; True Black (OLED) puts canvas, chrome and the terminal on `#000000`. Settings › Appearance sets
  `data-surface`.
- **Color schemes.** Default plus seven alternates set with `data-scheme`: Obsidian (violet accent), Flexoki, Nord,
  Catppuccin, Dracula, Gruvbox and Solarized, each in light and dark and both surface presets. A scheme changes only the
  roles it needs (`schemes.ts`); every pair stays AA.
- **Accent.** Slate Blue is the one accent: primary action, focus ring, active toggles. Row and item selection is a
  neutral fill, so the accent keeps its meaning.
- **"Needs you".** A desaturated amber (`--attn`), only for what waits for the person; never an accent and never a
  warning.
- **Intents.** Success (sage), warning (orange), danger (crimson) and info (blue) mark status only, never decoration.
  Warning stays apart from the accent and from the amber.
- **Terminal.** Minimal dark chrome (`#212121`), or `#000000` on True Black, in both modes.
- **Workspace colors.** Eight swatches (teal, indigo, blue, olive, violet, plum, rose, slate) with regional names
  (Velho Chico, Anil…). They never take the accent, the amber or warning. Colors are stored by slot.
- **Identity colors.** Provider and avatar colors identify a provider or a person only and are never interface colors.
- **Contrast.** Every text level reaches AA (4.5:1) on every surface and fill, in every scheme, mode and preset
  (primary text is calibrated for 7:1); borders that frame a control, focus rings and status solids reach 3:1.
  `tests/design-tokens.test.ts` enforces it.

## Type

| Role | Family | Use |
|---|---|---|
| Interface and display | Inter (variable, weight 100–900), normal width | Everything people read and operate; page titles and the wordmark at the display and title steps |
| Code | IBM Plex Mono 400 · 500 | Code, paths, commands, terminal output, numbers in tables |

Both ship with the app (OFL), bundled through `@fontsource` so they load offline. Inter is one variable file per
subset, loaded only when a page uses that subset's characters. `--font-display` and `--font-ui` are the same family;
`--stretch-display` and `--stretch-title` stay at 100% so older rules keep working, and will leave with their last
readers. The type scale is short: 11, 12, 13, 14, 16 and 20px, plus 28px display; 13px is the default in compact
density. Reading comfort in the conversation (measure, body size, code size and heading steps) is OXE-528.

## Shape and depth

- **Radii:** 4px controls and rows, 6px chips and inputs, 8px cards and panels, 12px dialogs.
- **Depth:** hairline neutral borders paired with quiet elevation shadows (light hairlines on True Black). Surfaces
  never stack more than two levels.
- **Measure:** `--measure-prose` (`44rem`, Minimal's `--line-width` is 40rem) for prose, `--measure-chat` (`1080px`)
  for the conversation column with its tables, code and diagrams.
- **Motion:** 120ms for hover and press, 200ms for panels, standard easing. Nothing moves when the person prefers
  reduced motion (docs/design/motion.md).

## Scale (1.5.2)

Approved by the user on 13/11 (OXE-48), after a measured audit of 216 screens: buttons came in 11 heights and 4 sizes,
text in 12 sizes down to 9.6px, gaps in 17 values. Each scale has few steps and each step one use. Values are for
compact density; comfortable adds 4px to controls, bars that hold controls and rows, and 1px to text up to `md`.

| Scale | Steps | Use |
|---|---|---|
| Type (`--fs-*`) | 11 · 12 · 13 · 14 · 16 · 20 · 28 | 11 meta only (time, counts, kbd, badges, section labels): the floor. 12 controls. 13 lists and panels. 14 reading (conversation, composer). 16 view and dialog titles, the conversation title included. 20 page titles. 28 the first-run hero only. |
| Weight (`--weight-*`) | 400 · 500 · 600 · 700 | 400 text, 500 controls and labels, 600 titles and headings, as Minimal (`--normal-weight`, `--h1-weight`…); 700 for the wordmark and strong emphasis. No weight between steps. |
| Controls (`--control-*`) | 24 · 28 · 32 | 24 in dense bars and row actions; 28 the default for every button, field, select, icon button and segmented control; 32 dialog footers and a page's one primary action. Text in controls is 12/500. |
| Bars (`--bar-*`) | 24 · 32 · 36 | 24 the status bar; 32 pane, panel and tab bars (every tab bar: label 12/500, a 2px accent underline when selected); 36 the title bar and the sidebar and view headers, which sit side by side. |
| Rows (`--row-*`) | 28 · 44 | 28 every one-line list row (sidebar, menu, tree, Settings nav); 44 a two-line row, only when the second line carries state. |
| Spacing (`--space-*`) | 2 · 4 · 6 · 8 · 12 · 16 · 24 · 32 · 48 | Inside a control 2–6; between controls and inside sidebars, panels and menus 8; between groups 12, a view's inset 16; a dialog 24; a page 32; between large blocks 48. |
| Radius (`--radius-*`) | 4 · 6 · 8 · 12 · full | 4 controls and rows, 6 chips and list cards, 8 cards and panels, 12 dialogs, full only for pills and badges. |

`tests/design-lint.test.ts` keeps the pixel heights, pixel spacing and uppercase labels still in CSS from growing;
each area's redesign lowers those numbers.

## Voice

Plain, direct English. Labels are verbs ("Allow", "Undo file"). Errors say what
happened and what to do. No exclamation marks and no jokes in errors.

## Themes

Light and dark follow the operating system unless chosen in Settings › Appearance, which also picks the surface preset
and the color scheme. The native window (background and caption buttons) takes the scheme's canvas and secondary text.
Saved workspace themes from 0.17 are still read but no longer change colors.

## Touchpoints

Every place a person meets the brand, where it comes from, and the capture that checks it. Captures are visual
baselines under `e2e/visual/__screenshots__/<platform>/`, generated once per wave on `main`.

| | Touchpoint | Source | Capture |
|---|---|---|---|
| ✅ | App icon: taskbar, dock, installer, Start menu | `resources/icon.svg` → `icon.ico` (16–256), `icon.png` (512), `icons/` (16–1024) | the files are the capture; `tests/brand-touchpoints.test.ts` |
| ✅ | README banner and badges (Ramo on the graphite tile) | `docs/assets/logo.png`, rendered with the icon | the file |
| ✅ | Window favicon | `index.html` links `resources/icon.svg` | — (Electron shows it only in tools) |
| ✅ | Boot splash: the icon on the window's background until React renders | `index.html` + `src/styles/splash.css` | `brand-touchpoints.spec.ts/splash-light`, `splash-dark` |
| ✅ | Title bar mark and wordmark | `OxeLogo` (`src/components/Brand`) | `anchor-surfaces.spec.ts/*` |
| ✅ | Empty states (`hero` variant) | `OxeLogo` | `anchor-surfaces.spec.ts/empty-*` |
| ✅ | Loading a whole view (OxeQuery, OxePod, OxePost, Thread) | `LoadingState brand` → `BrandLoader` | `design-system.spec.ts/design-system-motion` |
| ✅ | A view or panel that crashed (`ErrorBoundary`) and a whole-view `ErrorState brand` | `BrandMark` in `ErrorState` | `design-system.spec.ts/design-system-states` |
| ✅ | The window crashed above every view (root `ErrorBoundary page`): the mark, Try again and Reload window | `src/main.tsx` | `tests/ui-states.test.tsx` |
| ⏳ | About dialog: version, channel, licenses, links | needs `app:about` (contract PR #158, BE B8) | after #158 |
| ⏳ | Native notifications carry an icon by meaning (attention, done, failed, info) | the window names the meaning, the main process picks the image (contract #158, BE B8) | after B8 |
| ⏳ | Native crash dialog when the window's process ends | main process (`render-process-gone`), BE B8 | after B8 |
| ✅ | Design system viewer: mark, wordmark, scales | `DesignSystemPage` › Brand | `design-system.spec.ts/*` |
