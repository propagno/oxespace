import DOMPurify from 'dompurify'
import { useLayoutEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

/** Only document structure and text. No attributes, styles, controls or resource-bearing elements. */
const STATIC_TAGS = [
  'article', 'section', 'header', 'main', 'footer', 'div', 'span', 'p', 'br', 'hr',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 'small', 'mark', 's', 'sub', 'sup',
  'blockquote', 'pre', 'code', 'kbd', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'details', 'summary',
  'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td'
]

export function ThreadHtmlPreview({ code, label }: { code: string; label: string }) {
  const { t } = useTranslation('thread')
  const body = useRef<HTMLDivElement>(null)
  const empty = t('markdown.htmlPreviewEmpty')
  useLayoutEffect(() => {
    const fragment = DOMPurify.sanitize(code, {
      ALLOWED_TAGS: STATIC_TAGS, ALLOWED_ATTR: [], ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
      RETURN_DOM_FRAGMENT: true
    })
    body.current?.replaceChildren(fragment && fragment.textContent?.trim() ? fragment : empty)
  }, [code, empty])
  return <div className="thread-html-preview" role="region" aria-label={label} tabIndex={0} ref={body} />
}
