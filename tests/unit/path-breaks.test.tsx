// OXE-528: with the 72ch measure, a long path in inline code wraps at its separators instead of jumping whole to the
// next line; the text a person reads, copies and hears does not change.
import { render } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { withPathBreaks } from '../../src/components/PathMenu/pathBreaks'

function code(text: string): HTMLElement {
  return render(<code>{withPathBreaks(text)}</code>).container.querySelector('code') as HTMLElement
}

describe('OXE-528 · inline code wraps at path separators', () => {
  test('a break opportunity after each / and \\, and the text is unchanged', () => {
    const posix = code('src/components/Threads/ThreadView.tsx:158')
    expect(posix.querySelectorAll('wbr')).toHaveLength(3)
    expect(posix.textContent).toBe('src/components/Threads/ThreadView.tsx:158')
    const windows = code('C:\\Users\\dev\\repo\\src\\auth\\session.ts')
    expect(windows.querySelectorAll('wbr')).toHaveLength(6)
    expect(windows.textContent).toBe('C:\\Users\\dev\\repo\\src\\auth\\session.ts')
  })

  test('code without a separator, or ending in one, gets no break inside a word', () => {
    expect(code('useThreadPrefs').querySelectorAll('wbr')).toHaveLength(0)
    expect(code('dist/').querySelectorAll('wbr')).toHaveLength(0)
  })
})
