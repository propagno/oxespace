const LIMIT = 240

// A collapsed prompt always has an ellipsis and preserves one leading space.
// A pasted block trims both ends and only adds an ellipsis on actual truncation.
export function promptPreview(text: string, kind: 'prompt' | 'paste'): string {
  const pasted = kind === 'paste'
  const words = /\S{1,241}/g
  let end = 0
  let preview = ''
  for (let word = words.exec(text); word; word = words.exec(text)) {
    if (word.index > end && (!pasted || preview)) preview += ' '
    preview += word[0]
    // One extra character distinguishes an exact fit from a truncated paste.
    if (preview.length > LIMIT) break
    end = words.lastIndex
  }
  return pasted && preview.length <= LIMIT ? preview : preview.slice(0, LIMIT).trimEnd() + '…'
}
