import { agentModeEnabled } from '../../app/agentMode'
import { runtimeOf } from '../Agent/RuntimePicker'
import { composerCapabilities } from './composerCapabilities'
import { AttachmentPreview, attachmentMediaUrl } from './AttachmentPreview'
import { lazy, memo, Suspense, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ArrowUp, AtSign, ChevronDown, CornerDownLeft, Database, Folder, GitCompareArrows, MessageSquarePlus, MessageSquareText, Paperclip, Plus, Plug, Maximize2, Minimize2, Slash, Square, TerminalSquare, Wrench, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { PreviewElementRef } from '../../../shared/types/design-mode'
import {
  composerContentLength,
  createChangesContextItem,
  createPastedTextItem,
  createTerminalContextItem,
  type ComposerContextItem
} from '../../../shared/types/composer-context'
import type { McpResourceAttachment } from '../../../shared/types/mcp'
import type { CustomAgentDefinition } from '../../../shared/types/custom-agents'
import type { ThreadAttachment, ThreadConfiguration, ThreadSnapshot } from '../../../shared/types/thread'
import type { McpPickerTab } from '../MCP/McpToolPickerPopover'

const LazyMcpToolPickerPopover = lazy(() => import('../MCP/McpToolPickerPopover').then(m => ({ default: m.McpToolPickerPopover })))
const LazyMcpResourceChips = lazy(() => import('../MCP/McpResourceChips').then(m => ({ default: m.McpResourceChips })))
import { useThreadStore } from '../../store/thread.store'
import { validAttachment } from './composerRecovery'
import { useMcpPickerStore } from '../../store/mcp-picker.store'
import { useUIStore } from '../../store/ui.store'
import { Button, ErrorState, IconButton, Menu, type MenuEntry } from '../../ui'
import { humanizeError } from '../../utils/humanizeError'
import { ComposerChips } from './ComposerChips'
import { ComposerContextChips } from './ComposerContextChips'
import { PreviewElementChips } from './PreviewElementChips'
import { ThreadConfigurationBar } from './ThreadConfigurationBar'
import { NO_CUSTOM_AGENTS, toThreadMode } from './useCustomAgents'
import { THREAD_MESSAGE_MAX_CHARS } from '../../../shared/threadLimits'
import './ThreadComposerChrome.css'
import { displayThreadTitle } from './threadTitle'
import { formatNumber } from '../../utils/formatTime'
import { composerHints } from './composerModel'
import { deriveComposerHintStatus } from './threadComposerState'
import { useThreadPrefs } from '../../store/thread-prefs.store'
import { altSendKeyLabel, isAltSendKey, isSendKey, sendKeyEvent, sendKeyLabel } from './sendKey'
import { useThreadCommands } from './useThreadCommands'
import { FloatingHoverCard } from '../Media/FloatingHoverCard'
import { useThreadMediaGallery } from '../Media/ThreadMediaGalleryContext'

const IMAGE_ATTACHMENT_EXT_RE = /\.(?:png|jpe?g|webp|gif|avif|bmp|svg)$/i
function isImageAttachment(attachment: { mimeType?: string; name?: string }): boolean {
  return Boolean(attachment.mimeType?.startsWith('image/') || (attachment.name && IMAGE_ATTACHMENT_EXT_RE.test(attachment.name)))
}

const CONTEXT_SOURCE_HINT = {
  changes: '@changes',
  terminal: '@terminal',
  folder: '@folder',
  thread: '@thread'
} as const
import { resolveActiveTerminalPaneId, useFileMentions } from './useFileMentions'
import { extractDroppedPayload, hasDroppablePayload } from './composerDrop'
import { threadWorkingRoot } from './threadChanges'

/** How long a first Escape keeps the stop armed for the second one (OXE-338). */
const STOP_ESCAPE_WINDOW_MS = 2000

// Stable empty references so Zustand selectors never return a fresh array on every read.
const NO_ATTACHMENTS: ThreadAttachment[] = []
const NO_PREVIEW_ELEMENTS: PreviewElementRef[] = []
const NO_CONTEXT_ITEMS: ComposerContextItem[] = []
const NO_MCP_RESOURCES: McpResourceAttachment[] = []

/** Imperative bridge from ThreadView to the composer's slash-command state without lifting keystroke state up (OXE-348). */
export interface ThreadComposerCommandsHandle {
  isOpen: () => boolean
  show: () => void
  executeLocal: (text: string) => boolean
}

export interface CompactComposerChipsConfig {
  mode: string
  model: string
  models: string[]
  nextModel: string | null
  effort?: string
  efforts?: string[]
  access: string
  onChange: (change: Record<string, unknown>) => void
}

/** The message box: text, attachments, context chips, commands, mentions, configuration and send/steer/stop. */
export const ThreadComposerForm = memo(function ThreadComposerForm({ snapshot, pending, running, active, composerState, textarea, fileInput, commandsRef, openControl, compactChips, customAgents = NO_CUSTOM_AGENTS, workingSet, onControlClosed, onError, onSend, onUpload, onRemoveAttachment, onRemovePreviewElement, stopping, onInterrupt, onRunAction, onRunCommand, onSideChat, onAskInSideChat, onNewThread, onAccounts }: {
  snapshot: ThreadSnapshot | null
  pending: boolean
  running: boolean
  active: boolean
  composerState: string
  textarea: RefObject<HTMLTextAreaElement | null>
  fileInput: RefObject<HTMLInputElement | null>
  commandsRef?: RefObject<ThreadComposerCommandsHandle | null>
  openControl: 'model' | 'effort' | 'permissions' | null
  compactChips?: CompactComposerChipsConfig
  customAgents?: CustomAgentDefinition[]
  workingSet?: ReactNode
  onControlClosed: () => void
  onError: (message: string) => void
  onSend: (mode?: 'queue' | 'steer') => void
  onUpload: (files: File[]) => void
  onRemoveAttachment: (attachmentId: string) => void
  onRemovePreviewElement?: (elementId: string) => void
  stopping?: boolean
  onInterrupt: () => void
  onRunAction: (run: () => Promise<unknown>) => Promise<void>
  onRunCommand: (text: string) => void
  onSideChat?: (question?: string) => void
  onAskInSideChat?: (question?: string) => void
  onNewThread?: () => void
  onAccounts?: () => void
}) {
  const { t } = useTranslation('thread')
  const gallery = useThreadMediaGallery()
  const sendKey = useThreadPrefs(state => state.sendKey)
  const activeTurnSendAction = useThreadPrefs(state => state.activeTurnSendAction)
  const pasteThreshold = useThreadPrefs(state => state.pasteAsAttachmentThreshold)
  const threadId = snapshot?.thread.id
  const workingRoot = snapshot ? threadWorkingRoot(snapshot.thread) : undefined
  // Subscribing inside the composer isolates every keystroke, caret move, attachment and preview chip
  // from ThreadView so typing never re-renders the message timeline or header (OXE-348).
  const draft = useThreadStore(state => threadId ? state.drafts[threadId] ?? '' : '')
  const storedAttachments = useThreadStore(state => threadId ? state.attachments[threadId] ?? NO_ATTACHMENTS : NO_ATTACHMENTS)
  // OXE-535: an entry that is not an attachment is never drawn (it threw on attachment.name and took the area down).
  const attachments = useMemo(() => storedAttachments.every(value => validAttachment(value)) ? storedAttachments : storedAttachments.filter(validAttachment), [storedAttachments])
  const previewElements = useThreadStore(state => threadId ? state.previewElements[threadId] ?? NO_PREVIEW_ELEMENTS : NO_PREVIEW_ELEMENTS)
  const contextItems = useThreadStore(state => threadId ? state.contextItems[threadId] ?? NO_CONTEXT_ITEMS : NO_CONTEXT_ITEMS)
  const mcpResources = useMcpPickerStore(state => threadId ? state.mcpResourcesByThread[threadId] ?? NO_MCP_RESOURCES : NO_MCP_RESOURCES)
  const [mcpPickerTab, setMcpPickerTab] = useState<McpPickerTab | null>(null)
  const [caret, setCaret] = useState(0)
  const [dropActive, setDropActive] = useState(false)
  const [expandedThread, setExpandedThread] = useState<string | null>(null)
  const expanded = Boolean(threadId && expandedThread === threadId)
  const context = snapshot?.thread.contextReport
  const percent = context && context.windowTokens > 0 && Number.isFinite(context.percentage)
    ? Math.min(100, Math.max(0, Math.round(context.percentage))) : null
  const commands = useThreadCommands({ snapshot, draft, textarea, pending, run: onRunAction, onNewThread, onAccounts, onRunCommand, onSideChat, onError })
  useImperativeHandle(commandsRef, () => ({
    isOpen: () => commands.open,
    show: commands.show,
    executeLocal: commands.executeLocal
  }))

  const attachContext = (item: ComposerContextItem): void => {
    if (!snapshot) return
    useThreadStore.getState().addContextItem(snapshot.thread.id, item)
  }

  const removeContext = (itemId: string): void => {
    if (!snapshot) return
    useThreadStore.getState().removeContextItem(snapshot.thread.id, itemId)
  }

  const inlinePastedItem = (item: Extract<ComposerContextItem, { kind: 'pasted-text' }>): void => {
    if (!snapshot) return
    const current = useThreadStore.getState().drafts[snapshot.thread.id] ?? ''
    const next = current ? `${current}\n${item.content}` : item.content
    useThreadStore.getState().setDraft(snapshot.thread.id, next)
    useThreadStore.getState().removeContextItem(snapshot.thread.id, item.id)
    requestAnimationFrame(() => {
      textarea.current?.focus()
      textarea.current?.setSelectionRange(next.length, next.length)
      setCaret(next.length)
    })
  }

  const insertToken = (token: string): void => {
    if (!snapshot) return
    const field = textarea.current
    const currentDraft = useThreadStore.getState().drafts[snapshot.thread.id] ?? ''
    const position = field?.selectionStart ?? currentDraft.length
    const needsSpace = position > 0 && !/\s/.test(currentDraft[position - 1] ?? '')
    const inserted = (needsSpace ? ' ' : '') + token
    const text = currentDraft.slice(0, position) + inserted + currentDraft.slice(position)
    const next = position + inserted.length
    useThreadStore.getState().setDraft(snapshot.thread.id, text)
    requestAnimationFrame(() => { field?.focus(); field?.setSelectionRange(next, next); setCaret(next) })
  }

  const available = composerCapabilities(snapshot?.thread.capabilities?.features, window.oxe)
  const mentions = useFileMentions({
    includeChanges: available.changes,
    workspaceId: snapshot?.thread.workspaceId,
    rootPath: workingRoot,
    threadId,
    projectId: snapshot?.thread.projectId,
    draft,
    caret,
    enabled: Boolean(snapshot) && !pending,
    onApply: (text, position) => {
      if (!snapshot) return
      useThreadStore.getState().setDraft(snapshot.thread.id, text)
      requestAnimationFrame(() => { textarea.current?.focus(); textarea.current?.setSelectionRange(position, position); setCaret(position) })
    },
    onAttachContext: attachContext
  })
  const insertMention = (): void => insertToken('@')

  const toolbarRef = useRef<HTMLElement>(null)
  const [narrow, setNarrow] = useState(false)
  const [compactModel, setCompactModel] = useState(false)
  const [modeSaving, setModeSaving] = useState(false)
  const api = window.oxe?.thread
  useEffect(() => {
    const node = toolbarRef.current
    if (!node) return
    const update = (width: number) => { if (width > 0) { setNarrow(width < 490); setCompactModel(width <= 560) } }
    update(node.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => {
      const entry = entries[0]
      update(entry?.contentBoxSize?.[0]?.inlineSize ?? entry?.contentRect?.width ?? node.clientWidth)
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  // OXE-338: one Escape while the agent works only arms the stop and says so; a second one within the window stops it.
  const [stopArmed, setStopArmed] = useState(false)
  const stopTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => { const timer = stopTimer; return () => { if (timer.current) clearTimeout(timer.current) } }, [])
  const disarmStop = () => { if (stopTimer.current) clearTimeout(stopTimer.current); stopTimer.current = null; setStopArmed(false) }
  const escapeToStop = () => {
    if (stopping) return
    if (stopArmed) { disarmStop(); onInterrupt(); return }
    setStopArmed(true)
    if (stopTimer.current) clearTimeout(stopTimer.current)
    stopTimer.current = setTimeout(() => { stopTimer.current = null; setStopArmed(false) }, STOP_ESCAPE_WINDOW_MS)
  }
  const blocked = !snapshot || pending || Boolean(snapshot.thread.cliActive)
  const totalLength = composerContentLength(draft, contextItems)
  const tooLong = totalLength > THREAD_MESSAGE_MAX_CHARS
  const hasContent = Boolean(draft.trim() || attachments.length || previewElements.length || contextItems.length || mcpResources.length)
  const limitErrorId = useId()
  const directAgent = agentModeEnabled && snapshot?.thread.projectId?.startsWith('oxeagent:')
  const phase = runtimeOf(snapshot?.thread)?.phase
  const sendDisabled = (phase && phase !== 'ready' && phase !== 'afterTurn') || blocked || tooLong || !hasContent
  const submitDraft = (action: 'steer' | 'queue'): void => {
    if (!sendDisabled) onSend(action)
  }
  const steerSupported = snapshot?.thread.capabilities?.features?.steering?.enabled !== false
  const redirects = snapshot?.thread.capabilities?.features?.redirect?.enabled === true
  const steerLabel = t(redirects ? 'composer.redirect' : 'composer.steer')
  const primaryActiveAction: 'queue' | 'steer' = activeTurnSendAction === 'steer' && steerSupported && !redirects ? 'steer' : 'queue'
  const oppositeActiveAction: 'queue' | 'steer' = primaryActiveAction === 'steer' ? 'queue' : (steerSupported ? 'steer' : 'queue')
  const hints = composerHints({
    status: deriveComposerHintStatus(snapshot?.thread, running, (snapshot?.pendingRequests?.length ?? 0) > 0),
    canSteer: primaryActiveAction === 'steer'
  })
  const showSteer = running && steerSupported && hasContent
  const handleAskInSideChat = (): void => {
    if (!snapshot || !onAskInSideChat) return
    const currentDraft = (useThreadStore.getState().drafts[snapshot.thread.id] ?? '').trim()
    const selected = typeof window !== 'undefined' ? (window.getSelection?.()?.toString() ?? '').trim() : ''
    const question = currentDraft || selected
    if (currentDraft) useThreadStore.getState().setDraft(snapshot.thread.id, '')
    onAskInSideChat(question || undefined)
  }
  const activeSendMenuItems: MenuEntry[] = running
    ? [
        primaryActiveAction === 'steer'
          ? { label: steerLabel, icon: <CornerDownLeft size={14} />, shortcut: sendKeyLabel(sendKey), disabled: sendDisabled, onSelect: () => submitDraft('steer') }
          : { label: t('composer.queue'), icon: <ArrowUp size={14} />, shortcut: sendKeyLabel(sendKey), disabled: sendDisabled, onSelect: () => submitDraft('queue') },
        ...(steerSupported
          ? [
              oppositeActiveAction === 'steer'
                ? { label: steerLabel, icon: <CornerDownLeft size={14} />, shortcut: altSendKeyLabel(), disabled: sendDisabled, onSelect: () => submitDraft('steer') }
                : { label: t('composer.queue'), icon: <ArrowUp size={14} />, shortcut: altSendKeyLabel(), disabled: sendDisabled, onSelect: () => submitDraft('queue') }
            ]
          : []),
        { type: 'separator' },
        { label: t('composer.askInSideChat'), hint: t('composer.askInSideChatHint'), icon: <MessageSquarePlus size={14} />, disabled: blocked || !onAskInSideChat, onSelect: handleAskInSideChat }
      ]
    : []
  const primarySubmitLabel = running
    ? (primaryActiveAction === 'steer' ? steerLabel : t('composer.queue'))
    : t('composer.send')
  const primarySubmitTitle = running
    ? (primaryActiveAction === 'steer'
      ? t(redirects ? 'composer.redirectTitle' : 'composer.steerActiveTitle', { key: sendKeyLabel(sendKey) })
      : t('composer.queueTitle', { key: sendKeyLabel(sendKey) }))
    : t('composer.sendTitle', { key: sendKeyLabel(sendKey) })
  const desired = snapshot ? (snapshot.thread.pendingConfiguration ?? snapshot.thread) : null
  const activeCustomAgent = desired?.customAgentId ? customAgents.find(agent => agent.id === desired.customAgentId) ?? null : null
  const asking = !activeCustomAgent && desired?.mode === 'ask'
  const planning = !activeCustomAgent && desired?.mode === 'plan'
  const agentActive = !activeCustomAgent && !planning && !asking
  const applyModeConfig = async (patch: Pick<ThreadConfiguration, 'mode' | 'customAgentId'>) => {
    if (!snapshot || modeSaving) return
    setModeSaving(true)
    try {
      if (!window.oxe.thread?.configure) throw Error(t('config.restart'))
      const next = await window.oxe.thread.configure(snapshot.thread.id, patch, snapshot.thread.configurationRevision ?? 0)
      useThreadStore.getState().updateSnapshot(next)
    } catch (error) { onError(humanizeError(error, t('config.applyFailed'))) }
    finally { setModeSaving(false) }
  }
  const setMode = async (plan: boolean) => {
    if (!snapshot || modeSaving) return
    if (plan && planning) return
    if (!plan && agentActive) return
    await applyModeConfig({
      mode: plan ? 'plan' : desired?.mode === 'acceptEdits' ? 'acceptEdits' : 'default',
      customAgentId: null
    })
  }
  const selectModeValue = (value: string): void => {
    if (value === 'builtin:agent') {
      void applyModeConfig({ mode: desired?.mode === 'acceptEdits' ? 'acceptEdits' : 'default', customAgentId: null })
      return
    }
    if (value === 'builtin:plan') {
      void applyModeConfig({ mode: 'plan', customAgentId: null })
      return
    }
    if (value === 'builtin:ask') {
      void applyModeConfig({ mode: 'ask', customAgentId: null })
      return
    }
    if (value.startsWith('custom:')) {
      const targetId = value.slice('custom:'.length)
      const target = customAgents.find(agent => agent.id === targetId)
      if (!target) return
      void applyModeConfig({ mode: toThreadMode(target.mode), customAgentId: target.id })
    }
  }
  const activeBuiltinValue = activeCustomAgent ? '' : planning ? 'builtin:plan' : asking ? 'builtin:ask' : 'builtin:agent'
  const modeMenuItems: MenuEntry[] = [
    { type: 'label', label: t('config.builtInModes') },
    {
      type: 'radio',
      value: activeBuiltinValue,
      onValueChange: selectModeValue,
      options: [
        { value: 'builtin:agent', label: t('config.agent'), hint: t('config.agentHint') },
        { value: 'builtin:plan', label: t('config.plan'), hint: t('config.planHint') },
        { value: 'builtin:ask', label: t('config.ask'), hint: t('config.askHint') }
      ]
    },
    ...(customAgents.length > 0 ? [
      { type: 'separator' } as MenuEntry,
      { type: 'label', label: t('config.customAgents') } as MenuEntry,
      {
        type: 'radio',
        value: activeCustomAgent ? `custom:${activeCustomAgent.id}` : '',
        onValueChange: selectModeValue,
        options: customAgents.map(agent => ({
          value: `custom:${agent.id}`,
          label: agent.name,
          hint: agent.description || agent.sourcePath
        }))
      } as MenuEntry
    ] : [])
  ]
  const activeModeLabel = activeCustomAgent ? activeCustomAgent.name : asking ? t('config.ask') : null
  const placeholder = !snapshot
    ? t('composer.placeholderNone')
    : snapshot.thread.connection?.suspendedAt
      ? t('composer.placeholderSuspended')
      : hints.placeholder

  const handleDragEnter = (event: React.DragEvent<HTMLFormElement>): void => {
    if (blocked || !hasDroppablePayload(event.dataTransfer)) return
    event.preventDefault()
    setDropActive(true)
  }

  const handleDragOver = (event: React.DragEvent<HTMLFormElement>): void => {
    if (blocked || !hasDroppablePayload(event.dataTransfer)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    if (!dropActive) setDropActive(true)
  }

  const handleDragLeave = (event: React.DragEvent<HTMLFormElement>): void => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDropActive(false)
    }
  }

  const uploadImages = (images: File[]): void => {
    if (blocked || !images.length) return
    if (!available.upload) { onError(t('composer.imagesUnavailable')); return }
    if (images.length + attachments.length > 8) { onError(t('opening.imageLimit')); return }
    onUpload(images)
  }

  const handleDrop = (event: React.DragEvent<HTMLFormElement>): void => {
    setDropActive(false)
    if (blocked || !snapshot) return
    const { images, contextItems: dropped } = extractDroppedPayload(
      event.dataTransfer,
      workingRoot,
      window.oxe?.app?.getPathForFile
    )
    if (!images.length && !dropped.length) return
    event.preventDefault()
    if (images.length) uploadImages(images)
    for (const item of dropped) attachContext(item)
  }

  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>): void => {
    const files = [...(event.clipboardData?.files ?? [])].filter(file => file.type.startsWith('image/'))
    if (files.length) {
      event.preventDefault()
      uploadImages(files)
      return
    }
    if (!snapshot || pasteThreshold <= 0) return
    const pastedText = event.clipboardData?.getData('text/plain') ?? ''
    if (pastedText.length > pasteThreshold) {
      event.preventDefault()
      attachContext(createPastedTextItem(pastedText))
    }
  }

  const contextMenu: MenuEntry[] = [
    { label: t('composer.mention'), icon: <AtSign size={14} />, onSelect: insertMention },
    ...(available.images ? [{ label: t('composer.attach'), icon: <Paperclip size={14} />, disabled: attachments.length >= 8 || !available.upload, onSelect: () => fileInput.current?.click() }] : []),
    { type: 'separator' },
    ...(available.changes ? [{ label: t('composer.contextSources.changes'), hint: CONTEXT_SOURCE_HINT.changes, icon: <GitCompareArrows size={14} />, onSelect: () => attachContext(createChangesContextItem()) }] : []),
    { label: t('composer.contextSources.terminal'), hint: CONTEXT_SOURCE_HINT.terminal, icon: <TerminalSquare size={14} />, onSelect: () => attachContext(createTerminalContextItem(resolveActiveTerminalPaneId(threadId))) },
    { label: t('composer.contextSources.folder'), hint: CONTEXT_SOURCE_HINT.folder, icon: <Folder size={14} />, onSelect: () => insertToken('@folder:') },
    { label: t('composer.contextSources.thread'), hint: CONTEXT_SOURCE_HINT.thread, icon: <MessageSquareText size={14} />, onSelect: () => insertToken('@thread:') },
    ...(available.commands || available.tools || available.resources || available.manage ? [{ type: 'separator' as const }] : []),
    ...(available.commands ? [{ label: t('composer.commands'), icon: <Slash size={14} />, shortcut: 'Ctrl+/', disabled: blocked, onSelect: commands.show }] : []),
    ...(available.tools ? [{ label: t('mcpPicker.menuTools'), icon: <Wrench size={14} />, disabled: !snapshot, onSelect: () => setMcpPickerTab('tools') }] : []),
    ...(available.resources ? [{ label: t('mcpPicker.menuResources'), icon: <Database size={14} />, disabled: !snapshot, onSelect: () => setMcpPickerTab('resources') }] : []),
    ...(available.manage ? [{ label: t('moreActions.mcp'), icon: <Plug size={14} />, disabled: !window.oxe?.mcp?.list, onSelect: () => useUIStore.getState().openMcpPanel() }] : []),
  ]

  return <form className="thread-composer" data-ui="composer" data-state={composerState} data-drop-active={dropActive ? 'true' : undefined} aria-busy={pending}
    onSubmit={e => { e.preventDefault(); submitDraft(running ? primaryActiveAction : 'queue') }}
    onDragEnter={handleDragEnter}
    onDragOver={handleDragOver}
    onDragLeave={handleDragLeave}
    onDrop={handleDrop}>
    {commands.popup}
    {mentions.popup}
    <div className="thread-composer-shell" data-ui="composer-shell">
      {workingSet}
      {previewElements.length > 0 && onRemovePreviewElement && <div className="thread-composer-chips-band"><PreviewElementChips elements={previewElements} disabled={pending} onRemove={onRemovePreviewElement} /></div>}
      {contextItems.length > 0 && <div className="thread-composer-chips-band"><ComposerContextChips items={contextItems} disabled={pending} onRemove={removeContext} onInlinePaste={inlinePastedItem} /></div>}
      {mcpResources.length > 0 && threadId && <div className="thread-composer-chips-band"><Suspense fallback={null}><LazyMcpResourceChips resources={mcpResources} disabled={pending} onRemove={resourceId => useMcpPickerStore.getState().removeMcpResource(threadId, resourceId)} /></Suspense></div>}
      {attachments.length > 0 && (
        <div className="thread-attachments" aria-label={t('composer.attachments')}>
          {attachments.map(attachment => {
            const memAttachment = attachment as ThreadAttachment & { dataUrl?: string; previewUrl?: string }
            const inMemorySrc = memAttachment.dataUrl || memAttachment.previewUrl
            const thumbSrc = inMemorySrc || (threadId ? attachmentMediaUrl(threadId, attachment.id, 160) : '')
            const hoverSrc = inMemorySrc || (threadId ? attachmentMediaUrl(threadId, attachment.id, 960) : '')
            const fullSrc = inMemorySrc || (threadId ? attachmentMediaUrl(threadId, attachment.id) : '')
            if (isImageAttachment(attachment) && thumbSrc) {
              return (
                <FloatingHoverCard
                  key={attachment.id}
                  maxWidth={540}
                  preferredSide="top"
                  testId="composer-attachment-hover"
                  content={() => (
                    <div className="thread-attachment-hover">
                      <AttachmentPreview src={hoverSrc} original={fullSrc} name={attachment.name} hover />
                      <div className="thread-attachment-hover-footer">
                        <span className="thread-attachment-hover-name">{attachment.name}</span>
                      </div>
                    </div>
                  )}
                >
                  <div className="thread-attachment-tile" data-testid="composer-attachment-tile">
                    <Button
                      variant="ghost"
                      type="button"
                      className="thread-attachment-tile-preview"
                      aria-label={attachment.name}
                      title={attachment.name}
                      onClick={() => gallery?.openItem({
                        id: `attachment:${attachment.id}`,
                        kind: 'image',
                        name: attachment.name,
                        mediaUrl: fullSrc,
                        thumbUrl: thumbSrc,
                        previewUrl: hoverSrc,
                        sizeBytes: attachment.bytes,
                        mimeType: attachment.mimeType,
                        source: 'attachment'
                      })}
                    >
                      <AttachmentPreview src={thumbSrc} original={fullSrc} name={attachment.name} />
                    </Button>
                    <IconButton
                      size="sm"
                      className="thread-attachment-tile-remove"
                      label={t('composer.remove', { name: attachment.name })}
                      title={t('composer.remove', { name: attachment.name })}
                      disabled={pending}
                      icon={<X size={11} aria-hidden="true" />}
                      onClick={event => { event.stopPropagation(); onRemoveAttachment(attachment.id) }}
                    />
                  </div>
                </FloatingHoverCard>
              )
            }
            return (
              <div key={attachment.id}>
                <span>{attachment.name}</span>
                <small>{t('message.kilobytes', { size: formatNumber(Math.ceil(attachment.bytes / 1024)) })}</small>
                <IconButton size="sm" label={t('composer.remove', { name: attachment.name })} title={t('composer.remove', { name: attachment.name })} disabled={pending} icon={<X size={12} aria-hidden="true" />} onClick={() => onRemoveAttachment(attachment.id)} />
              </div>
            )
          })}
        </div>
      )}
      <input ref={fileInput} type="file" hidden multiple accept="image/png,image/jpeg,image/webp,image/gif" onChange={event => { uploadImages(Array.from(event.target.files ?? [])); event.target.value = '' }} />
      <div className="thread-composer-input-row" data-expanded={expanded}>
        <textarea ref={textarea} rows={1} data-thread-composer="true" data-dialog-return aria-label={active ? t('composer.message') : t('composer.messageIn', { title: snapshot ? displayThreadTitle(snapshot.thread.title) : t('composer.conversation') })} {...commands.inputProps}
          aria-invalid={tooLong || undefined} aria-errormessage={tooLong ? limitErrorId : undefined}
          placeholder={placeholder} value={draft} disabled={blocked}
          onChange={e => { setCaret(e.target.selectionStart); commands.onChange(e.target.value, e.target.selectionStart) }} onSelect={e => { setCaret(e.currentTarget.selectionStart); commands.onSelect(e.currentTarget.selectionStart) }} onFocus={commands.onFocus} onBlur={commands.onBlur}
          onPaste={handlePaste}
          onKeyDown={e => {
            if (mentions.onKeyDown(e)) return
            if (commands.onKeyDown(e)) return
            const keyEvent = sendKeyEvent(e)
            if (running && isAltSendKey(keyEvent)) {
              e.preventDefault()
              submitDraft(oppositeActiveAction)
            } else if (isSendKey(keyEvent, sendKey)) {
              e.preventDefault()
              submitDraft(running ? primaryActiveAction : 'queue')
            } else if (e.key === 'Escape' && running) {
              e.preventDefault()
              e.stopPropagation()
              escapeToStop()
            }
          }} />
        <IconButton
          className="thread-composer-expand"
          size="sm"
          label={expanded ? t('composer.collapseInput') : t('composer.expandInput')}
          aria-expanded={expanded}
          disabled={!threadId}
          icon={expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          onClick={() => {
            setExpandedThread(expanded ? null : threadId ?? null)
            textarea.current?.focus({ preventScroll: true })
          }}
        />
        <Menu label={t('composer.context')} side="top" items={contextMenu} trigger={<IconButton type="button" size="sm" variant="ghost" className="thread-context-trigger" label={t('composer.context')} title={t('composer.addTitle')} disabled={blocked} icon={<Plus size={16} aria-hidden="true" />} />} />
        <footer ref={toolbarRef} data-ui="composer-toolbar" data-width={narrow ? 'narrow' : 'full'}>
          {!directAgent && !compactChips && <div className="thread-mode-toggle" data-ui="mode-switch" role="group" aria-label={t('config.mode')} title={t('config.modeTitle')}>
            <Button variant="ghost" size="sm" data-ui="segment" aria-pressed={agentActive} disabled={!snapshot || modeSaving} onClick={() => void setMode(false)}>{t('config.agent')}</Button>
            <Button variant="ghost" size="sm" data-ui="segment" data-mode="plan" aria-pressed={planning} disabled={!snapshot || modeSaving} onClick={() => void setMode(true)}>{t('config.plan')}</Button>
          </div>}
          {!directAgent && !compactChips && <Menu label={t('config.moreModes')} testId="thread-mode-menu" side="top" compact items={modeMenuItems} trigger={activeModeLabel
            ? <Button type="button" variant="ghost" size="sm" className="thread-mode-more is-active" data-ui-mode={activeCustomAgent ? 'custom' : 'ask'} aria-label={`${t('config.moreModes')}: ${activeModeLabel}`} title={activeCustomAgent?.description || t('config.askHint')} disabled={!snapshot || modeSaving}><span className="thread-mode-active-name">{activeModeLabel}</span><ChevronDown size={12} aria-hidden="true" /></Button>
            : <IconButton type="button" size="sm" variant="ghost" className="thread-mode-more" label={t('config.moreModes')} title={t('config.moreModesTitle')} disabled={!snapshot || modeSaving} icon={<ChevronDown size={12} aria-hidden="true" />} />} />}
          <div className="thread-composer-right">
            {hasContent && !running && !pending && (
              <span className="thread-draft-saved" data-testid="composer-draft-saved" role="status" aria-live="polite">
                {t('composer.draftSaved')}
              </span>
            )}
            {compactChips
              ? <ComposerChips {...compactChips} />
              : snapshot && <ThreadConfigurationBar key={snapshot.thread.id} thread={snapshot.thread} narrow={narrow} compact={compactModel} openControl={openControl} onControlClosed={onControlClosed} onError={onError} onConfigured={value => useThreadStore.getState().updateSnapshot(value)} />}
          </div>
        </footer>
        <div className="thread-composer-actions">
          {context && percent !== null && (
            <span className="thread-composer-meter" role="meter" data-high={percent >= 90} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}
              aria-label={t('usage.contextLabel', { percent, used: formatNumber(context.usedTokens), total: formatNumber(context.windowTokens) })}
              title={t('usage.contextLabel', { percent, used: formatNumber(context.usedTokens), total: formatNumber(context.windowTokens) })}>
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none" strokeWidth="2" aria-hidden="true">
                <circle cx="9" cy="9" r="7" className="thread-usage-ring-track" />
                <circle cx="9" cy="9" r="7" pathLength="100" strokeDasharray={`${percent} 100`} transform="rotate(-90 9 9)" strokeLinecap="round" className="thread-usage-ring-value" />
              </svg>
            </span>
          )}
          {running ? (
            <>
              {showSteer && (
                <IconButton
                  size="sm"
                  variant="ghost"
                  className="thread-command-trigger"
                  label={oppositeActiveAction === 'steer' ? steerLabel : t('composer.queue')}
                  title={oppositeActiveAction === 'steer' ? t(redirects ? 'composer.redirectTitle' : 'composer.steerAltTitle', { key: altSendKeyLabel() }) : t('composer.queueTitle', { key: altSendKeyLabel() })}
                  disabled={sendDisabled}
                  onClick={() => submitDraft(oppositeActiveAction)}
                  icon={oppositeActiveAction === 'steer' ? <CornerDownLeft size={14} /> : <ArrowUp size={14} />}
                />
              )}
              <div className="thread-composer-send-group">
                {hasContent && (
                  <IconButton
                    type="submit"
                    size="sm"
                    variant="primary"
                    className="thread-send oxe-press"
                    label={primarySubmitLabel}
                    title={primarySubmitTitle}
                    disabled={sendDisabled}
                    icon={primaryActiveAction === 'steer' ? <CornerDownLeft size={15} /> : <ArrowUp size={16} />}
                  />
                )}
                <Menu
                  label={t('composer.sendOptions')}
                  align="end"
                  side="top"
                  compact
                  items={activeSendMenuItems}
                  trigger={
                    <IconButton
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="thread-send-menu-trigger"
                      label={t('composer.sendOptions')}
                      title={t('composer.sendOptions')}
                      disabled={blocked}
                      icon={<ChevronDown size={13} aria-hidden="true" />}
                      data-testid="composer-send-options"
                    />
                  }
                />
              </div>
              <span className="thread-composer-actions-divider" aria-hidden="true" />
              {stopping
                ? <IconButton size="sm" variant="danger" className="thread-stop oxe-press" label={t('live.stopping')} title={t('live.stopping')} loading icon={null} />
                : <IconButton size="sm" variant="danger" className="thread-stop oxe-press" label={t('composer.stop')} title={t('composer.stopTitle')}
                    onClick={() => { disarmStop(); onInterrupt() }} icon={<Square size={11} fill="currentColor" aria-hidden="true" />} />}
            </>
          ) : (
            <IconButton type="submit" size="sm" variant="primary" className="thread-send oxe-press" label={primarySubmitLabel} title={primarySubmitTitle} disabled={sendDisabled} icon={<ArrowUp size={16} />} />
          )}
        </div>
      </div>
    </div>
    {snapshot && mcpPickerTab !== null && (mcpPickerTab === 'tools' ? available.tools : available.resources) && <Suspense fallback={null}><LazyMcpToolPickerPopover workspaceId={snapshot.thread.workspaceId} threadId={snapshot.thread.id} snapshot={snapshot} open initialTab={mcpPickerTab} onOpenChange={open => { if (!open) setMcpPickerTab(null) }} onError={onError} trigger={<span aria-hidden="true" />} /></Suspense>}
    {running && stopArmed && <p className="thread-stop-hint" role="status">{t('composer.stopAgain')}</p>}
    {tooLong && <div id={limitErrorId}><ErrorState compact title={t('composer.tooLong', { length: formatNumber(totalLength), limit: formatNumber(THREAD_MESSAGE_MAX_CHARS) })} /></div>}
  </form>
})
