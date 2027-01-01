import type { editor as MonacoEditor, IDisposable } from 'monaco-editor'
import type { Monaco } from '@monaco-editor/react'
import type { DiffComment, DiffSide } from '../../../shared/types/diff-comments'
import { toast } from '../../ui/Toast'
import { i18n } from '../../i18n'

const tc = i18n.getFixedT(null, 'code')

export interface LineCommentApi {
  /** Latest comments for the file being shown. */
  comments(): DiffComment[]
  add(side: DiffSide, lineNo: number, lineContent: string, body: string, endLine?: number): void
  remove(id: string): void
}

type Editor = MonacoEditor.IStandaloneCodeEditor

const COMPOSER_HEIGHT = 112

/** Card height for `body` when about `perLine` characters fit on a line (body text + footer row + padding). */
function commentHeight(body: string, perLine: number): number {
  const lines = body.split('\n').reduce((total, line) => total + Math.max(1, Math.ceil(line.length / perLine)), 0)
  return 20 + lines * 18 + 28
}

/** The line's current text, or null when the model has no such line. */
function lineText(editor: Editor, line: number): string | null {
  try { return editor.getModel()?.getLineContent(line) ?? null } catch { return null }
}

const timeOf = (at: number): string => new Date(at).toLocaleTimeString(i18n.language || undefined, { hour: '2-digit', minute: '2-digit', hour12: false })

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/**
 * Line comments on a Monaco diff: hover a line to get a "+" in the glyph
 * margin, click it to open a comment box under that line. Saved comments render
 * as a card under their line. Plain DOM keeps the view zones independent of
 * React's render cycle.
 */
export function attachLineComments(diff: MonacoEditor.IStandaloneDiffEditor, monaco: Monaco, api: LineCommentApi): { sync(): void; dispose(): void } {
  const sides: Array<{ side: DiffSide; editor: Editor }> = [
    { side: 'old', editor: diff.getOriginalEditor() },
    { side: 'new', editor: diff.getModifiedEditor() }
  ]
  const disposables: IDisposable[] = []
  const zones = new Map<Editor, string[]>()
  const widgets = new Map<Editor, MonacoEditor.IOverlayWidget[]>()
  let widgetCounter = 0
  const hover = new Map<Editor, MonacoEditor.IEditorDecorationsCollection>()
  const marks = new Map<Editor, MonacoEditor.IEditorDecorationsCollection>()
  let composer: { side: DiffSide; line: number; end: number; text: string; draft: string; stale: boolean; input?: HTMLTextAreaElement } | null = null

  const clearZones = (editor: Editor): void => {
    const ids = zones.get(editor) ?? []
    if (ids.length) editor.changeViewZones(accessor => { for (const id of ids) accessor.removeZone(id) })
    zones.set(editor, [])
    for (const widget of widgets.get(editor) ?? []) editor.removeOverlayWidget(widget)
    widgets.set(editor, [])
  }

  /**
   * A view zone only reserves the space; Monaco paints it below the text layer,
   * so the interactive card is an overlay widget that follows the zone's top.
   */
  const addZone = (editor: Editor, afterLine: number, height: number, node: HTMLElement): void => {
    const spacer = element('div')
    node.style.position = 'absolute'
    node.style.right = '14px'
    node.style.boxSizing = 'border-box'
    node.style.height = `${height}px`
    node.style.zIndex = '5'
    const widgetId = `oxe.line-comment.${widgetCounter++}` // Monaco looks widgets up by id, so it must be stable
    const widget: MonacoEditor.IOverlayWidget = { getId: () => widgetId, getDomNode: () => node, getPosition: () => ({ preference: null }) }
    editor.changeViewZones(accessor => {
      const id = accessor.addZone({
        afterLineNumber: afterLine, heightInPx: height, domNode: spacer, suppressMouseDown: true,
        onDomNodeTop: top => { node.style.top = `${top}px`; node.style.left = `${editor.getLayoutInfo().contentLeft + 8}px` }
      })
      zones.set(editor, [...(zones.get(editor) ?? []), id])
    })
    editor.addOverlayWidget(widget)
    widgets.set(editor, [...(widgets.get(editor) ?? []), widget])
  }

  const render = (): void => {
    const comments = api.comments()
    for (const { side, editor } of sides) {
      clearZones(editor)
      // A sent comment stays while its line still reads as it did when the comment was made.
      const mine = comments.filter(comment => comment.side === side && (comment.sentAt == null || lineText(editor, comment.lineNo) === comment.lineContent))
      for (const comment of mine) {
        const card = element('div', 'oxe-line-comment')
        card.append(element('p', undefined, comment.body))
        const footer = element('div', 'oxe-line-comment-footer')
        const remove = element('button', 'oxe-line-comment-remove', tc('changes.comments.remove'))
        remove.type = 'button'
        remove.setAttribute('aria-label', tc('changes.comments.removeLabel', { line: comment.lineNo }))
        remove.addEventListener('mousedown', event => event.stopPropagation())
        remove.addEventListener('click', () => api.remove(comment.id))
        if (comment.sentAt != null) footer.append(element('span', 'oxe-line-comment-sent', tc('changes.comments.sentAt', { time: timeOf(comment.sentAt) })))
        footer.append(remove)
        card.append(footer)
        const perLine = Math.max(14, Math.floor((editor.getLayoutInfo().contentWidth - 40) / 6.6))
        addZone(editor, comment.lineNo, commentHeight(comment.body, perLine), card)
      }
      marks.get(editor)?.set(mine.map(comment => ({
        range: new monaco.Range(comment.lineNo, 1, comment.lineNo, 1),
        options: { glyphMarginClassName: 'oxe-diff-comment-glyph', glyphMarginHoverMessage: { value: tc('changes.comments.glyph') } }
      })))
      if (composer?.side === side) {
        const box = element('div', 'oxe-line-composer')
        const current = composer
        const input = element('textarea')
        current.input = input
        input.value = current.draft
        input.addEventListener('input', () => { current.draft = input.value })
        input.placeholder = tc('changes.comments.placeholder', { line: composer.line })
        input.setAttribute('aria-label', tc('changes.comments.inputLabel', { line: composer.line }))
        const row = element('div', 'oxe-line-composer-actions')
        const cancel = element('button', undefined, tc('changes.comments.cancel')); cancel.type = 'button'
        const save = element('button', 'is-primary', tc('changes.comments.add')); save.type = 'button'
        const line = current.line
        if (current.end !== line) {
          const range = line + '–' + current.end
          input.setAttribute('aria-label', tc('changes.comments.inputLabel', { line: range }))
          row.append(element('span', undefined, range))
        }
        const finish = (): void => {
          if (composer !== current) return
          composer = null
          render()
          editor.focus?.()
        }
        const submit = (): void => {
          if (composer !== current || current.input !== input || current.stale) return
          const body = input.value.trim()
          if (!body) return
          const latest = Array.from({ length: current.end - line + 1 }, (_, i) => lineText(editor, line + i))
          if (latest.includes(null) || latest.join('\n') !== current.text) {
            invalidate()
            return
          }
          if (current.end === line) api.add(side, line, current.text, body)
          else api.add(side, line, current.text, body, current.end)
          finish()
        }
        cancel.addEventListener('click', finish)
        save.addEventListener('click', submit)
        input.addEventListener('keydown', event => {
          if (event.key === 'Escape') { event.preventDefault(); finish() }
          else if (!event.isComposing && event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); submit() }
          event.stopPropagation()
        })
        row.append(cancel, save)
        box.append(input, row)
        if (current.stale) {
          const warning = element('div', 'oxe-line-changed', tc('review.reselectLines'))
          warning.setAttribute('role', 'alert')
          input.setAttribute('aria-invalid', 'true')
          save.disabled = true
          box.prepend(warning)
        }
        addZone(editor, line, COMPOSER_HEIGHT + (current.stale ? 48 : 0), box)
        window.setTimeout(() => { if (input.isConnected && !current.stale) input.focus() }, 0)
      }
    }
  }

  function begin(side: DiffSide, editor: Editor, line: number) {
    if (composer?.draft) return
    const selected = editor.getSelection?.()
    const last = selected && selected.endColumn === 1 && selected.endLineNumber > selected.startLineNumber
      ? selected.endLineNumber - 1 : selected?.endLineNumber ?? line
    const useSelection = selected && selected.startLineNumber <= line && line <= last
    const start = useSelection ? selected.startLineNumber : line
    const end = useSelection ? last : line
    if (end - start >= 200) {
      toast({ title: tc('review.noteLimit'), intent: 'warning' })
      return
    }
    const content = Array.from({ length: end - start + 1 }, (_, i) => lineText(editor, start + i))
    if (content.includes(null)) return
    composer = { side, line: start, end, text: content.join('\n'), draft: '', stale: false }
    render()
  }

  // A change outside the selected range or on the other side also invalidates the review.
  function invalidate() {
    if (!composer || composer.stale) return
    const previous = composer.input
    const restore = previous && previous === document.activeElement
    composer.stale = true
    render()
    if (restore) {
      composer.input?.focus({ preventScroll: true })
      composer.input?.setSelectionRange(previous.selectionStart, previous.selectionEnd)
    }
  }

  for (const { side, editor } of sides) {
    if (editor.onDidChangeModelContent) disposables.push(editor.onDidChangeModelContent(invalidate))
    if (editor.onDidChangeModel) disposables.push(editor.onDidChangeModel(invalidate))
    if (editor.addAction) disposables.push(editor.addAction({
      id: 'oxe.review.comment-selection',
      label: tc('review.commentLine'),
      contextMenuGroupId: 'navigation',
      run: () => begin(side, editor, editor.getSelection()?.startLineNumber ?? 1)
    }))
    editor.updateOptions({ glyphMargin: true })
    hover.set(editor, editor.createDecorationsCollection())
    marks.set(editor, editor.createDecorationsCollection())
    disposables.push(editor.onMouseMove(event => {
      const line = event.target.position?.lineNumber
      hover.get(editor)?.set(line ? [{ range: new monaco.Range(line, 1, line, 1), options: { glyphMarginClassName: 'oxe-diff-add-glyph' } }] : [])
    }))
    disposables.push(editor.onMouseLeave(() => hover.get(editor)?.clear()))
    disposables.push(editor.onMouseDown(event => {
      if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !event.target.position) return
      begin(side, editor, event.target.position.lineNumber)
    }))
  }
  render()

  return {
    sync: render,
    dispose: () => {
      composer = null
      for (const disposable of disposables) disposable.dispose()
      for (const { editor } of sides) { try { clearZones(editor) } catch { /* editor already disposed */ } }
    }
  }
}
