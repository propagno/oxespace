import { agentModeEnabled } from '../app/agentMode'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { useSettingsStore } from '../store/settings.store'
import { useUIStore } from '../store/ui.store'
import { chordsCollide, formatChord, matchesChord, parseChord, type ParsedChord } from './chords'

/**
 * Every app keyboard shortcut, in one place. Components bind handlers to these
 * ids with `useKeybindings`; menus, the palette and tooltips read the chords
 * from here, so a shortcut is defined once and shown the same everywhere. Each
 * shortcut's name is `keys.bindings.<id>` in the common catalog (bindingLabel).
 */
export type KeybindingScope = 'global' | 'code' | 'thread' | 'oxequery' | 'terminal'
/** Persisted mode names remain stable across upgrades. */
export type AppView = 'code' | 'thread' | 'data' | 'agent'
export const APP_VIEWS: readonly AppView[] = agentModeEnabled ? ['code', 'thread', 'data', 'agent'] : ['code', 'thread', 'data']

export interface KeybindingContext {
  view: AppView
  target: Element | null
}

export interface Keybinding {
  id: string
  /** Default chords, first one is the one shown. */
  chords: string[]
  scope: KeybindingScope
  /** Extra condition on top of the scope. */
  when?: (context: KeybindingContext) => boolean
  /** A focused terminal hands these chords to the app instead of the shell. */
  reservedInTerminal?: boolean
  /** Also reserved in the Thread native CLI, which otherwise owns its whole keymap: the ways out of a terminal (WCAG 2.1.2). */
  everyTerminal?: boolean
  /** Not rebindable and never off: F6 is the one way out of any region that always works. */
  fixed?: boolean
}

export const inXterm = (target: Element | null): boolean => Boolean(target?.closest('.xterm'))
/** Editors and terminals keep their own find. */
export const inEditor = (target: Element | null): boolean => Boolean(target?.closest('.xterm, .monaco-editor, .cm-editor'))
/** Anywhere a key types text: inputs, text areas, editable content, editors and terminals. */
export const inTextField = (target: Element | null): boolean => Boolean(target?.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')) || inEditor(target)

export const VIEW_NAMES = { code: 'Code', thread: 'Chat', data: 'Query', agent: 'Agent' } as const satisfies Record<AppView, string>
export const SCOPE_LABELS: Record<KeybindingScope, string> = { global: 'Everywhere', code: VIEW_NAMES.code, terminal: 'Terminal', thread: VIEW_NAMES.thread, oxequery: VIEW_NAMES.data }

export const KEYBINDINGS = [
  // Global
  { id: 'commandBar.open', chords: ['Mod+K'], scope: 'global', reservedInTerminal: true },
  { id: 'palette.open', chords: ['Mod+Shift+P'], scope: 'global', reservedInTerminal: true },
  { id: 'palette.search', chords: ['Mod+J'], scope: 'global' },
  { id: 'settings.open', chords: ['Mod+,'], scope: 'global', reservedInTerminal: true },
  { id: 'sidebar.toggle', chords: ['Mod+B'], scope: 'global', reservedInTerminal: true },
  { id: 'activity.open', chords: [], scope: 'global', reservedInTerminal: true },
  { id: 'approvals.queue', chords: ['Mod+Shift+A'], scope: 'global', reservedInTerminal: true },
  // The next pane or conversation that needs the person, oldest first, in a cycle (OXE-128). No second default chord for
  // Linux, where IBus may take Ctrl+Shift+U: the command is in the palette and can be rebound in Settings › Keyboard.
  { id: 'attention.next', chords: ['Mod+Shift+U'], scope: 'global', reservedInTerminal: true },
  // The three modes, in the order of the switch in the title bar.
  { id: 'view.code', chords: ['Mod+1'], scope: 'global', reservedInTerminal: true },
  { id: 'view.thread', chords: ['Mod+2'], scope: 'global', reservedInTerminal: true },
  { id: 'view.agent', chords: agentModeEnabled ? ['Mod+4'] : [], scope: 'global', reservedInTerminal: true },
  { id: 'view.data', chords: ['Mod+3'], scope: 'global', reservedInTerminal: true },
  // The ways out of a terminal (WCAG 2.1.2 No Keyboard Trap): F6 moves between the window's regions, and the
  // toggle (Ctrl+M, as in VS Code) makes Tab move focus in the focused terminal instead of reaching the shell.
  { id: 'focus.nextRegion', chords: ['F6'], scope: 'global', reservedInTerminal: true, everyTerminal: true, fixed: true },
  { id: 'focus.previousRegion', chords: ['Shift+F6'], scope: 'global', reservedInTerminal: true, everyTerminal: true, fixed: true },
  { id: 'terminal.tabMovesFocus', chords: ['Ctrl+M'], scope: 'global', reservedInTerminal: true, everyTerminal: true, when: context => inXterm(context.target) },
  // Code
  { id: 'code.changes', chords: ['Mod+Shift+D'], scope: 'code' },
  { id: 'code.browser', chords: ['Mod+Shift+B'], scope: 'code' },
  // Design Mode of the Browser: the next click in the page selects an element (as in Claude Code's preview).
  { id: 'code.designMode', chords: ['Mod+Shift+S'], scope: 'code' },
  { id: 'code.files', chords: ['Mod+E'], scope: 'code' },
  { id: 'code.search', chords: ['Mod+Shift+F'], scope: 'code' },
  { id: 'code.splitLayout', chords: ['F2'], scope: 'code', when: context => !inTextField(context.target) },
  { id: 'code.sideChat', chords: ['Mod+.'], scope: 'code', reservedInTerminal: true },
  { id: 'pane.splitRight', chords: ['Mod+Shift+\\'], scope: 'code' },
  { id: 'pane.splitDown', chords: ['Mod+Shift+-'], scope: 'code' },
  { id: 'pane.maximize', chords: ['Mod+Shift+Enter'], scope: 'code' },

  // Terminal (Code panes)
  { id: 'terminal.restart', chords: ['Mod+R'], scope: 'terminal', when: context => !inTextField(context.target) },
  { id: 'terminal.slash', chords: ['Mod+/'], scope: 'terminal' },
  { id: 'terminal.zoomIn', chords: ['Mod+=', 'Mod+Shift+='], scope: 'terminal', when: context => inXterm(context.target) },
  { id: 'terminal.zoomOut', chords: ['Mod+-'], scope: 'terminal', when: context => inXterm(context.target) },
  { id: 'terminal.zoomReset', chords: ['Mod+0'], scope: 'terminal', when: context => inXterm(context.target) },

  // Thread
  { id: 'thread.new', chords: ['Ctrl+Alt+N'], scope: 'thread' },
  { id: 'thread.next', chords: ['Ctrl+Alt+PageDown'], scope: 'thread' },
  { id: 'thread.previous', chords: ['Ctrl+Alt+PageUp'], scope: 'thread' },
  { id: 'thread.find', chords: ['Mod+F'], scope: 'thread', when: context => !inEditor(context.target) },
  { id: 'thread.viewMode', chords: ['Mod+O'], scope: 'thread', when: context => !inXterm(context.target) },
  { id: 'thread.terminal', chords: ['Mod+`'], scope: 'thread' },
  { id: 'thread.files', chords: ['Mod+E'], scope: 'thread' },
  { id: 'thread.search', chords: ['Mod+Shift+F'], scope: 'thread' },
  { id: 'thread.changes', chords: ['Mod+Shift+D'], scope: 'thread' },
  { id: 'thread.browser', chords: ['Mod+Shift+B'], scope: 'thread' },
  { id: 'thread.designMode', chords: ['Mod+Shift+S'], scope: 'thread' },
  { id: 'thread.permissions', chords: ['Mod+Shift+M'], scope: 'thread' },
  { id: 'thread.model', chords: ['Mod+Shift+I'], scope: 'thread' },
  { id: 'thread.effort', chords: ['Mod+Shift+E'], scope: 'thread' },
  { id: 'thread.sideChat', chords: ['Mod+.'], scope: 'thread', reservedInTerminal: true },

  // Last, so Ctrl+/ reaches terminal commands first while a terminal pane is active.
  { id: 'help.shortcuts', chords: ['?', 'Mod+/'], scope: 'global', when: context => !inTextField(context.target) }
] as const satisfies readonly Keybinding[]

export type KeybindingId = typeof KEYBINDINGS[number]['id']

const BY_ID = new Map<string, Keybinding>(KEYBINDINGS.map(binding => [binding.id, binding]))

export function getKeybinding(id: KeybindingId): Keybinding {
  return BY_ID.get(id)!
}

const parsedCache = new Map<string, ParsedChord>()
const parsed = (chord: string): ParsedChord => {
  let value = parsedCache.get(chord)
  if (!value) { value = parseChord(chord); parsedCache.set(chord, value) }
  return value
}

/** The chords in effect: the user's override from Settings › Keyboard (an empty list turns it off) or the default. */
export function chordsFor(id: KeybindingId): string[] {
  if (getKeybinding(id).fixed) return [...getKeybinding(id).chords]
  return useSettingsStore.getState().keybindingOverrides[id] ?? [...getKeybinding(id).chords]
}

export function isOverridden(id: KeybindingId): boolean {
  return !getKeybinding(id).fixed && id in useSettingsStore.getState().keybindingOverrides
}

/**
 * Shared chords that are fine: Ctrl+/ opens terminal commands when a terminal pane is
 * active and falls through to the shortcut guide otherwise.
 */
const ALLOWED_OVERLAPS = new Set(['terminal.slash|help.shortcuts'])

/** The other bindings a key press of `id` would also fire in some view, with the chords in effect. */
export function conflictsFor(id: KeybindingId): Keybinding[] {
  return conflictsWith(id, chordsFor(id))
}

/** The other bindings `id` would collide with if it had `chords`: what Settings checks before it saves a shortcut. */
export function conflictsWith(id: KeybindingId, chords: string[]): Keybinding[] {
  const binding = getKeybinding(id)
  return (KEYBINDINGS as readonly Keybinding[]).filter(other => other.id !== id
    && !ALLOWED_OVERLAPS.has(`${id}|${other.id}`) && !ALLOWED_OVERLAPS.has(`${other.id}|${id}`)
    && bindingsCollide(binding, other, chords, chordsFor(other.id as KeybindingId)))
}

/** The bindings that listen in a view, grouped by scope in registry order. */
export function bindingsForView(view: AppView): Array<{ scope: KeybindingScope; bindings: Keybinding[] }> {
  const scopes: KeybindingScope[] = ['global', 'code', 'terminal', 'thread', 'oxequery']
  return scopes.filter(scope => scopeIsActive(scope, view))
    .map(scope => ({ scope, bindings: (KEYBINDINGS as readonly Keybinding[]).filter(binding => binding.scope === scope) }))
    .filter(group => group.bindings.length > 0)
}

/** The label a menu or tooltip shows, e.g. "Ctrl+Shift+D"; undefined when unbound. */
export function shortcutLabel(id: KeybindingId | (string & {}) | undefined): string | undefined {
  if (!id || !BY_ID.has(id)) return undefined
  const [first] = chordsFor(id as KeybindingId)
  return first ? formatChord(first) : undefined
}

/** "Changes · Ctrl+Shift+D" */
export function withShortcut(label: string, id: KeybindingId | undefined): string {
  const shortcut = shortcutLabel(id)
  return shortcut ? `${label} · ${shortcut}` : label
}

// The view the user is looking at decides which scopes listen.
let activeView: AppView = 'code'
export function setKeyboardView(view: AppView): void { activeView = view }
export function getKeyboardView(): AppView { return activeView }

export function scopeIsActive(scope: KeybindingScope, view: AppView): boolean {
  if (scope === 'global') return true
  if (scope === 'thread') return view === 'thread'
  if (scope === 'oxequery') return view === 'data'
  return view === 'code'
}

/** Bindings two of which the same key press in the same view would fire. */
export function bindingsCollide(a: Keybinding, b: Keybinding, chordsA: string[], chordsB: string[]): boolean {
  if (!APP_VIEWS.some(view => scopeIsActive(a.scope, view) && scopeIsActive(b.scope, view))) return false
  return chordsA.some(x => chordsB.some(y => chordsCollide(x, y)))
}

/** True when the key press is one of the chords in effect for `id`. */
export function matchesBinding(event: KeyboardEvent, id: KeybindingId): boolean {
  return chordsFor(id).some(chord => matchesChord(event, parsed(chord)))
}

/**
 * True when a focused terminal should give this key to the app rather than the shell. In the Thread native CLI
 * (`nativeCli`) only the ways out of the terminal are reserved; it owns the rest of its keymap.
 */
export function isTerminalReservedChord(event: KeyboardEvent, nativeCli = false): boolean {
  return (KEYBINDINGS as readonly Keybinding[]).some(binding => binding.reservedInTerminal && (!nativeCli || binding.everyTerminal)
    && matchesBinding(event, binding.id as KeybindingId))
}

/** Return false when the shortcut does not apply right now; the key then goes on as usual. */
export type KeybindingHandler = (event: KeyboardEvent) => boolean | void
type HandlerMap = Partial<Record<KeybindingId, KeybindingHandler>>

const layers: Array<{ current: HandlerMap }> = []

/**
 * A modal dialog is open. Radix's modal Dialog sets no aria-modal: it marks the rest of the page data-aria-hidden,
 * which a popover (also role="dialog") does not. The Thread's side drawer is left out: its own shortcuts close it.
 */
function modalIsOpen(): boolean {
  if (document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"]')) return true
  return document.querySelector('[data-aria-hidden="true"]') !== null
    && document.querySelector('[role="dialog"][data-state="open"]:not(.thread-review-host)') !== null
}

function blocked(target: Element | null, binding: Keybinding): boolean {
  // The native CLI owns its keymap, including Ctrl+R, Ctrl+B and Ctrl+J, but not the ways out of it.
  if (target?.closest('.thread-native-cli') && !binding.everyTerminal) return true
  const ui = useUIStore.getState()
  return ui.isSettingsOpen || ui.isWorkspaceSettingsOpen
}

export function dispatchKeybinding(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing) return false
  const target = event.target instanceof Element ? event.target : null
  const context: KeybindingContext = { view: activeView, target }
  for (const binding of KEYBINDINGS as readonly Keybinding[]) {
    if (blocked(target, binding)) continue
    if (!scopeIsActive(binding.scope, context.view)) continue
    if (!chordsFor(binding.id as KeybindingId).some(chord => matchesChord(event, parsed(chord)))) continue
    // The document is asked only for a key that matched, so typing does not query it.
    if ((binding.when && !binding.when(context)) || (!binding.fixed && modalIsOpen())) {
      // A restart held back keeps Mod+R from Electron's default menu, where it reloads the window.
      if (binding.id === 'terminal.restart' && matchesChord(event, parsed('Mod+R'))) event.preventDefault()
      continue
    }
    // The most recently mounted handler for an id wins.
    for (let index = layers.length - 1; index >= 0; index--) {
      const handler = layers[index].current[binding.id as KeybindingId]
      if (!handler) continue
      if (handler(event) === false) continue
      event.preventDefault()
      return true
    }
  }
  return false
}

let listening = false
function listen(): void {
  if (listening || typeof window === 'undefined') return
  listening = true
  window.addEventListener('keydown', dispatchKeybinding)
}

/** Binds handlers to registry ids while `enabled`. Handlers always see the latest render. */
export function useKeybindings(handlers: HandlerMap, enabled = true): void {
  const ref = useRef(handlers)
  useLayoutEffect(() => { ref.current = handlers })
  useEffect(() => {
    if (!enabled) return
    listen()
    const layer = { get current() { return ref.current } }
    layers.push(layer)
    return () => { const index = layers.indexOf(layer); if (index >= 0) layers.splice(index, 1) }
  }, [enabled])
}
