import { parseLiteralTable } from '../components/Threads/threadMarkdownParse'
import { parseThreadMarkdown, type ThreadHastRoot, type ThreadHastElement } from '../components/Threads/threadRenderCore'

// Only a single flat, pipe-delimited table. Keep lists, references, display
// math and mixed blocks together. Each slice goes through the GFM pipeline.
const ROWS = 64

function body(tree: ThreadHastRoot): ThreadHastElement | undefined {
  const table = tree.children[0]
  if (tree.children.length !== 1 || table?.type !== 'element' || table.tagName !== 'table') return
  return table.children.find((child): child is ThreadHastElement =>
    child.type === 'element' && child.tagName === 'tbody')
}

export function slicedTable(text: string): Promise<ThreadHastRoot> | undefined {
  if (text.length < 4096 || !text.startsWith('|') || /[\r$\\[\]]/.test(text)) return
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  if (lines.length <= ROWS + 2 || !lines[1].startsWith('|') || !lines[1].includes('-') ||
      !lines.every(line => line.length <= 512 && line.startsWith('|') && line.endsWith('|'))) return
  return parseSlices(lines, text)
}

async function parseSlices(lines: string[], text: string): Promise<ThreadHastRoot> {
  const header = lines[0] + '\n' + lines[1] + '\n'
  const parse = (start: number) => {
    const rows = lines.slice(start, start + ROWS)
    return parseLiteralTable(header, rows) ?? parseThreadMarkdown(header + rows.join('\n'))
  }
  const tree = parse(2)
  const target = body(tree)
  if (!target) return parseThreadMarkdown(text)
  for (let i = 2 + ROWS; i < lines.length; i += ROWS) {
    // Yield to short answers on the shared worker, including those from other panes.
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    const next = body(parse(i))
    const separator = next?.children[0]
    if (!next || separator?.type !== 'text' || separator.value !== '\n') return parseThreadMarkdown(text)
    // GFM emits a newline on both sides of each tbody. Keep just one at the join.
    target.children.push(...next.children.slice(1))
  }
  return tree
}
