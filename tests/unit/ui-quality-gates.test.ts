import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'
import { blockingFindings } from '../../e2e/helpers/a11y-gate'

it('rejects an unreachable surface even if the scanner reports it as minor', () => {
  const finding = { surface: 'dark/editor', nodes: [], impact: 'minor', help: 'unreachable' }
  expect(blockingFindings([{ ...finding, rule: 'scan-not-reached' }])).toEqual(['dark/editor scan-not-reached (minor)'])
  expect(blockingFindings([{ ...finding, rule: 'other' }])).toEqual([])
  expect(blockingFindings([{ ...finding, rule: 'button-name', impact: 'critical' }])).toHaveLength(1)
})

it('keeps runtime dependencies between UI primitive modules acyclic', () => {
  const root = join(process.cwd(), 'src/ui')
  const edges = new Map<string, string[]>()
  for (const file of readdirSync(root).filter(name => /\.tsx?$/.test(name))) {
    const program = ts.createSourceFile(file, readFileSync(join(root, file), 'utf8'), ts.ScriptTarget.Latest)
    const imports: string[] = []
    for (const node of program.statements) {
      if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue
      if (!node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) continue
      if (ts.isImportDeclaration(node)) {
        const clause = node.importClause
        const bindings = clause?.namedBindings
        if (clause?.isTypeOnly || (!clause?.name && bindings && ts.isNamedImports(bindings) && bindings.elements.every(b => b.isTypeOnly))) continue
      } else if (node.isTypeOnly || (node.exportClause && ts.isNamedExports(node.exportClause) && node.exportClause.elements.every(b => b.isTypeOnly))) continue
      if (node.moduleSpecifier.text.startsWith('./')) imports.push(node.moduleSpecifier.text.slice(2))
    }
    edges.set(file.replace(/\.tsx?$/, ''), imports)
  }
  const complete = new Set<string>()
  function visit(name: string, path: string[]): void {
    if (complete.has(name)) return
    if (path.includes(name)) throw new Error([...path, name].join(' → '))
    for (const dep of edges.get(name) ?? []) visit(dep, [...path, name])
    complete.add(name)
  }
  expect(edges.has('Button') && edges.has('Overlay')).toBe(true)
  for (const name of edges.keys()) visit(name, [])
})
