import { useRef, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../../ui'

interface PreviewAddressProps {
  tabId: string
  url: string | null
  draft: string
  changingTab: boolean
  canOpen: boolean
  onChange: (draft: string) => void
  onOpen: () => void
}

export function PreviewAddress({ tabId, url, draft, changingTab, canOpen, onChange, onOpen }: PreviewAddressProps): ReactElement {
  const { t } = useTranslation('code')
  const beforeEdit = useRef({ tab: tabId, text: draft })
  const rememberDraft = (): void => { beforeEdit.current = { tab: tabId, text: draft } }
  const disabled = !tabId || changingTab
  return (
    <>
      <input
        className="web-preview-address-input"
        aria-label={t('preview.address')}
        disabled={disabled}
        value={draft}
        onFocus={event => {
          rememberDraft()
          if (event.currentTarget.matches(':focus-visible') && draft === url) event.currentTarget.select()
        }}
        onChange={event => {
          if (beforeEdit.current.tab !== tabId) rememberDraft()
          onChange(event.currentTarget.value)
        }}
        autoComplete="off" autoCapitalize="off" autoCorrect="off" dir="ltr"
        onKeyDownCapture={event => {
          // ToolPanel handles Escape with a native bubble listener before React's onKeyDown.
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
            if (event.key === 'Escape' || event.key === 'Enter') event.stopPropagation()
            return
          }
          const previous = url || (beforeEdit.current.tab === tabId ? beforeEdit.current.text : draft)
          if (event.key === 'Escape' && draft !== previous) {
            event.preventDefault()
            event.stopPropagation()
            onChange(previous)
          } else if (event.key === 'Enter' && canOpen && !disabled) {
            event.preventDefault()
            onOpen()
          }
        }}
        placeholder="http://localhost:3000" spellCheck={false}
      />
      <Button size="sm" variant="primary" className="web-preview-go-button" disabled={!canOpen || disabled} onClick={onOpen}>
        {t('preview.go')}
      </Button>
    </>
  )
}
