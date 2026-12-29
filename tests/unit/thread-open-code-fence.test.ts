import { describe, expect, it } from 'vitest'
import { parseMarkdownHast, parseOpenCodeFence } from '../../src/components/Threads/threadMarkdownParse'
import { parseThreadMarkdownSync } from '../../src/components/Threads/threadRenderClient'

describe('Thread streaming code fences', () => {
  it.each(['```ts', '~~~sh', '```diff', '~~~', '```c++'])('matches the complete parser for each %s append', opener => {
    let text = opener + '\n'
    for (const fragment of ['', '\n', '  ', '$a', ' &amp; ', '<img src=x>', '\n\n', '\tconst value = ', '"\ud83d', '\ude80"', '\n', '/* text', ' */', '\n\n']) {
      text += fragment
      expect(parseOpenCodeFence(text)).toEqual(parseMarkdownHast(text))
    }
  })

  it.each([
    '```', ' ~~~sh\n$PWD', '````ts\n```', '```ts file="foo.ts"\nconst a',
    '```ts\na\r\nb', '~~~sql\na\0b', '```math\n1', '~~~mermaid\ngraph',
    'intro\n```txt\nx', '```ts\nx\n  ```', '~~~\nx\n~~~\nnext'
  ])('leaves ambiguous, closed or specialized blocks to the document parser (%#)', text => {
    expect(parseOpenCodeFence(text)).toBeUndefined()
    expect(parseThreadMarkdownSync(text)).toEqual(parseMarkdownHast(text))
  })
})
