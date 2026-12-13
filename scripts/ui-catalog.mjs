// Local read-only lookup. Derive entries from the current checkout rather than a copied registry.
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'

const docs = 'docs/audits/visual-ux'
const read = file => readFileSync(file, 'utf8')
const lines = file => read(file).split(/\r?\n/)
const query = process.argv[2]?.trim()
const entries = []
const source = 'src/ui/index.ts'
const barrel = ts.createSourceFile(source, read(source), ts.ScriptTarget.Latest, true)
for (const node of barrel.statements) {
  if (!ts.isExportDeclaration(node) || !node.moduleSpecifier || !node.exportClause || !ts.isNamedExports(node.exportClause)) continue
  const module = node.moduleSpecifier.text.replace(/^\.\//, '')
  const file = ['.tsx', '.ts'].map(ext => 'src/ui/' + module + ext).find(path => existsSync(resolve(path)))
  if (!file) continue
  for (const item of node.exportClause.elements) {
    const name = item.name.text
    if (item.isTypeOnly || !/^[A-Z]/.test(name)) continue
    const text = read(file)
    const tokens = new Set()
    for (const [, css] of text.matchAll(/from ['"]\.\/([\w.-]+\.css)['"]/g)) {
      for (const [token] of read('src/ui/' + css).matchAll(/--[\w-]+/g)) tokens.add(token)
    }
    const example = 'src/components/DesignSystem/DesignSystemPage.tsx'
    const index = lines(example).findIndex(line => line.includes('<' + name) && new RegExp('<' + name + '\\b').test(line))
    entries.push({ id: name, file, moduleTokens: [...tokens].sort(), example: index < 0 ? undefined : example + ':' + (index + 1) })
  }
}
for (const doc of ['OXESPACE_VISUAL_CONSTITUTION', 'VISUAL_TEST_STRATEGY']) {
  const file = docs + '/' + doc + '.md'
  lines(file).forEach((line, index) => {
    const id = line.match(/^\|\s*([RS]\d{2})\s*\|/)?.[1]
    if (id) entries.push({ id, file: file + ':' + (index + 1), fields: line.split('|').slice(2, -1).map(s => s.trim()) })
  })
}
const result = query ? entries.find(item => item.id.toLowerCase() === query.toLowerCase()) : entries.map(item => item.id)
if (!result) {
  console.error('Unknown UI identifier. Run npm run ui:catalog to list identifiers.')
  process.exitCode = 1
} else {
  console.log(JSON.stringify(result, null, 2))
}
