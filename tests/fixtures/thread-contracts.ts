import ts from 'typescript'

type Shape = { type: string; enum?: string[]; items?: Shape; properties?: Record<string, Shape>; required?: string[] }

/** Capture the declared wire fields directly. Named external types remain references, not their implementations. */
export function eventContracts(source: string) {
  const file = ts.createSourceFile('thread.ts', source, ts.ScriptTarget.Latest, true)
  const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed })
  const render = (node: ts.TypeNode) => printer.printNode(ts.EmitHint.Unspecified, node, file)

  function fields(members: ts.NodeArray<ts.TypeElement>): Shape {
    const properties: Record<string, Shape> = {}
    const required: string[] = []
    for (const member of members) {
      if (!ts.isPropertySignature(member) || !member.type || !ts.isIdentifier(member.name)) {
        throw new Error('Unsupported event member ' + member.getText(file))
      }
      const key = member.name.text
      properties[key] = capture(member.type)
      if (!member.questionToken) required.push(key)
    }
    return { type: 'object', properties, required }
  }

  function capture(node: ts.TypeNode): Shape {
    if (ts.isTypeLiteralNode(node)) return fields(node.members)
    if (ts.isArrayTypeNode(node)) return { type: 'array', items: capture(node.elementType) }
    const choices = ts.isUnionTypeNode(node) ? node.types : [node]
    if (choices.every(choice => ts.isLiteralTypeNode(choice) && ts.isStringLiteral(choice.literal))) {
      return { type: 'string', enum: choices.map(choice => (choice as ts.LiteralTypeNode).literal.getText(file).slice(1, -1)).sort() }
    }
    return { type: render(node) }
  }

  const events: Record<string, Shape> = {}
  for (const declaration of file.statements) {
    if (ts.isInterfaceDeclaration(declaration) && declaration.name.text === 'ThreadEventEnvelope') {
      events.envelope = fields(declaration.members)
    }
    if (!ts.isTypeAliasDeclaration(declaration) || declaration.name.text !== 'ThreadEvent') continue
    if (!ts.isUnionTypeNode(declaration.type)) throw new Error('ThreadEvent must be a discriminated union')
    for (const variant of declaration.type.types) {
      const schema = capture(variant)
      const names = schema.properties?.type?.enum
      if (!names || names.length !== 1 || Object.hasOwn(events, names[0])) throw new Error('Ambiguous event type ' + render(variant))
      events[names[0]] = schema
    }
  }
  if (!events.envelope || !events.completed) throw new Error('Missing event envelope or completion contract')
  return events
}
