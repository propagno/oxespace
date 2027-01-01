import { execute } from './stock.ts'

const [, , file, raw] = process.argv
if (!file || !raw) {
  console.error('Uso: node --experimental-strip-types cli.mjs loja.db \'{"op":"status"}\'')
  process.exitCode = 1
} else {
  let command
  try { command = JSON.parse(raw) } catch { command = null }
  console.log(JSON.stringify(execute(file, command)))
}
