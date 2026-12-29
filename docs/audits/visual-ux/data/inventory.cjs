// Run with Node from the repository root. No Electron session or user data.
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

const out = process.argv[2] || __dirname
fs.mkdirSync(out, { recursive: true })
const files = fs.readdirSync('src', { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile() && /\.tsx?$/.test(entry.name))
  .map(entry => path.join(entry.parentPath, entry.name).replaceAll('\\', '/')).sort()

function table(name, rows) {
  const tsv = rows.map(row => row.map(value => String(value).replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n')
  fs.writeFileSync(path.join(out, name + '.tsv'), tsv + '\n')
  console.log(name, rows.length - 1)
}

const components = [['grupo', 'arquivo', 'linha', 'símbolo', 'padrões', 'estados', 'tokens', 'papéis', 'teclas']]
const menus = [['arquivo', 'linha', 'elemento']]
const inline = [['arquivo', 'linha', 'origem', 'texto']]
const copy = [['idioma', 'arquivo', 'chave', 'texto']]
const primitiveUse = new Map()
const matches = (text, regex) => [...new Set(Array.from(text.matchAll(regex), m => m[1]))].sort().join(', ')

for (const file of files) {
  const text = fs.readFileSync(file, 'utf8')
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  if (source.parseDiagnostics.length) throw new Error('Parse failed: ' + file)
  const line = node => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
  const group = file.replace(/^src\/(components\/)?/, '').split('/')[0]
  const tokenNames = matches(text, /var\((--[\w-]+)/g)
  const owners = new Map()
  function visit(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const name = node.tagName.getText(source)
      if (/Menu|Popover/.test(name)) menus.push([file, line(node), name])
      const usage = primitiveUse.get(name) || { examples: 0, uses: 0 }
      if (group === 'DesignSystem') usage.examples++
      else usage.uses++
      primitiveUse.set(name, usage)
      let owner = node.parent
      while (owner !== source && !(ts.isFunctionDeclaration(owner) || ts.isClassDeclaration(owner) ||
        (ts.isVariableDeclaration(owner) && /^[A-Z]/.test(owner.name.getText(source))))) owner = owner.parent
      if (!owners.has(owner)) owners.set(owner, new Set())
      owners.get(owner).add(name)
    }
    if (ts.isJsxText(node) && node.text.trim()) inline.push([file, line(node), 'JSX', node.text.trim()])
    if (ts.isJsxAttribute(node) && /^(label|aria-label|placeholder|title|alt)$/.test(node.name.getText(source)) &&
        node.initializer && ts.isStringLiteral(node.initializer)) inline.push([file, line(node), node.name.getText(source), node.initializer.text])
    if (ts.isCallExpression(node) && /menu/i.test(node.expression.getText(source))) menus.push([file, line(node), node.expression.getText(source)])
    ts.forEachChild(node, visit)
  }
  visit(source)
  for (const [node, tags] of owners) {
    const body = node.getText(source)
    components.push([group, file, line(node), node.name?.getText(source) || '(módulo)', [...tags].sort().join(', '),
      matches(body, /\b(disabled|loading|busy|error|empty|active|selected|checked|expanded|pending|failed)\b/gi),
      tokenNames, matches(body, /role=['"]([\w-]+)/g), matches(body, /\.key\s*===?\s*['"]([^'"]+)/g)])
  }
}

for (const lang of ['en', 'pt-BR']) {
  const dir = 'shared/locales/' + lang
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort()) {
    function collect(value, key) {
      if (typeof value === 'string') copy.push([lang, file, key, value])
      else if (value && typeof value === 'object') {
        for (const [name, item] of Object.entries(value)) collect(item, key ? key + '.' + name : name)
      }
    }
    collect(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')), '')
  }
}
const index = ts.createSourceFile('index.ts', fs.readFileSync('src/ui/index.ts', 'utf8'), ts.ScriptTarget.Latest)
const exportsList = index.statements.filter(n => ts.isExportDeclaration(n) && !n.isTypeOnly && n.exportClause && ts.isNamedExports(n.exportClause))
  .flatMap(n => n.exportClause.elements.filter(item => !item.isTypeOnly).map(item => item.name.text))
  .filter(name => /^[A-Z][a-z]/.test(name)).sort()
table('components', components)
table('menus', menus)
table('copy', copy)
table('inline-copy', inline)
table('catalog', [['componente', 'usos JSX', 'exemplos diretos'], ...exportsList.map(name => [name, primitiveUse.get(name)?.uses || 0, primitiveUse.get(name)?.examples || 0])])
