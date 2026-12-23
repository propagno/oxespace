import type { Document } from 'mongodb'
import { EJSON } from 'bson'
import type {
  MongoResult, SqlConstraintInfo, SqlDefinitionTarget, SqlResult, SqlTable, SqlTableDetails, SqlTables
} from '../../../../shared/types/oxequery'
import { OxeQueryError, type ResolvedConnection } from './oxequery-errors'
import { quoteIdentifier } from './sql-guard'
import { editableEjson } from './mongo-guard'

const DEFAULT_ROWS = 500
const MAX_ROWS = 100_000
const MAX_CELL = 64 * 1024
/** How many tables of one schema are listed; the tree says so when there are more. */
const MAX_TABLES_LISTED = 20_000

export const TYPE_NAMES: Record<number, string> = {
  16: 'bool', 17: 'bytea', 18: 'char', 19: 'name', 20: 'int8', 21: 'int2', 23: 'int4', 25: 'text', 26: 'oid', 114: 'json', 142: 'xml', 650: 'cidr',
  700: 'float4', 701: 'float8', 829: 'macaddr', 869: 'inet', 1000: 'bool[]', 1007: 'int4[]', 1009: 'text[]', 1015: 'varchar[]', 1042: 'bpchar', 1043: 'varchar',
  1082: 'date', 1083: 'time', 1114: 'timestamp', 1184: 'timestamptz', 1186: 'interval', 1700: 'numeric', 2950: 'uuid', 3802: 'jsonb', 3807: 'jsonb[]'
}

/** Removes the password (and URL-encoded form) from anything shown to a person. */
export function redact(message: string, ...secrets: (string | undefined)[]): string {
  let result = message
  for (const secret of secrets) {
    if (!secret || secret.length < 3) continue
    for (const form of new Set([secret, encodeURIComponent(secret)])) result = result.split(form).join('***')
  }
  return result.slice(0, 600)
}

/** A result larger than this is cut, whatever the row limit says: it travels through two processes to a web page. */
export const MAX_RESULT_BYTES = 32 * 1024 * 1024

/** Rows up to a size budget (an estimate: text length, 8 bytes for a number); reports whether it cut. */
export function capRowsByBytes(rows: unknown[][], maxBytes = MAX_RESULT_BYTES): { rows: unknown[][]; cut: boolean } {
  let used = 0
  for (let index = 0; index < rows.length; index++) {
    for (const value of rows[index]) used += typeof value === 'string' ? value.length : value === null ? 1 : 8
    if (used > maxBytes) return { rows: rows.slice(0, Math.max(1, index)), cut: true }
  }
  return { rows, cut: false }
}

export function cell(value: unknown): unknown {
  if (value === null || value === undefined) return null
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'string') return value.length > MAX_CELL ? `${value.slice(0, MAX_CELL)}… (truncated)` : value
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString()
  if (Buffer.isBuffer(value)) return `\\x${value.subarray(0, 64).toString('hex')}${value.length > 64 ? `… (${value.length} bytes)` : ''}`
  try {
    const text = JSON.stringify(value)
    return text.length > MAX_CELL ? `${text.slice(0, MAX_CELL)}… (truncated)` : text
  } catch { return String(value) }
}

/** The names in an array cell: `cell` turns an array into JSON text, and a server may also send the raw `{a,b}` form. */
export function nameList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String)
  if (typeof value !== 'string' || value === '') return []
  try {
    const parsed: unknown = JSON.parse(value)
    if (Array.isArray(parsed)) return parsed.map(String)
  } catch { /* not JSON: the raw array form */ }
  return value.replace(/^\{|\}$/g, '').split(',').map(name => name.replace(/^"|"$/g, '').trim()).filter(Boolean)
}

/** A Mongo value as a flat cell: ObjectId and dates unwrap, everything else stays JSON. */
export function mongoCell(value: unknown): unknown {
  if (value === null || value === undefined) return null
  if (typeof value !== 'object') return value
  const plain = EJSON.serialize(value as never, { relaxed: true }) as unknown
  if (plain && typeof plain === 'object') {
    const record = plain as Record<string, unknown>
    if (typeof record.$oid === 'string') return record.$oid
    if (typeof record.$date === 'string') return record.$date
    if (record.$numberLong !== undefined) return String(record.$numberLong)
  }
  return plain
}

export function clampRows(value: number | undefined): number {
  return Math.max(1, Math.min(Math.trunc(value ?? DEFAULT_ROWS) || DEFAULT_ROWS, MAX_ROWS))
}

/** Formats a page of MongoDB documents as editable EJSON, tracking any oversized entries. */
export function formatMongoResult(documents: Document[], limit: number, started: number, total?: number): MongoResult {
  const shown = documents.slice(0, limit).map(document => editableEjson(document))
  const sliced = documents.slice(0, limit)
  const oversized = shown.flatMap((entry, index) => entry.truncated ? [{ index, id: editableEjson(sliced[index]._id).text }] : [])
  return {
    documents: shown.map(entry => entry.text),
    ...(oversized.length ? { oversized } : {}),
    truncated: documents.length > limit,
    durationMs: Date.now() - started,
    ...(total !== undefined ? { total } : {})
  }
}

/** Narrow host interface for PostgreSQL schema inspection and DDL definition export. */
export interface SqlExportHost {
  pgMeta(connection: ResolvedConnection, sql: string, params: unknown[], maxRows: number, readOnly: boolean): Promise<SqlResult>
}

export async function sqlSchemas(host: SqlExportHost, connection: ResolvedConnection): Promise<string[]> {
  const result = await host.pgMeta(connection, `SELECT nspname FROM pg_namespace WHERE nspname NOT LIKE 'pg\\_toast%' AND nspname NOT LIKE 'pg\\_temp%'
    ORDER BY (nspname = 'public') DESC, (nspname IN ('pg_catalog', 'information_schema')), nspname`, [], 500, true)
  return result.rows.map(row => String(row[0]))
}

export async function sqlTables(host: SqlExportHost, connection: ResolvedConnection, schema: string): Promise<SqlTables> {
  const result = await host.pgMeta(connection, `SELECT c.relname, c.relkind, c.reltuples::bigint, count(*) OVER () FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = $1 AND c.relkind IN ('r', 'v', 'm', 'f', 'p') ORDER BY c.relname LIMIT ${MAX_TABLES_LISTED}`, [schema], MAX_TABLES_LISTED, true)
  const kinds: Record<string, SqlTable['kind']> = { r: 'table', v: 'view', m: 'materialized view', f: 'foreign table', p: 'partitioned table' }
  const tables = result.rows.map(row => ({ schema, name: String(row[0]), kind: kinds[String(row[1])] ?? 'table', ...(Number(row[2]) >= 0 ? { approxRows: Number(row[2]) } : {}) }))
  return { tables, total: result.rows.length ? Number(result.rows[0][3]) : 0 }
}

export async function sqlTable(host: SqlExportHost, connection: ResolvedConnection, schema: string, table: string): Promise<SqlTableDetails> {
  const oid = `(SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2)`
  const columns = await host.pgMeta(connection, `SELECT a.attname, format_type(a.atttypid, a.atttypmod), NOT a.attnotnull, pg_get_expr(d.adbin, d.adrelid),
      COALESCE(a.attnum = ANY (SELECT unnest(i.indkey) FROM pg_index i WHERE i.indrelid = a.attrelid AND i.indisprimary), false), a.attnum,
      a.attidentity, a.attgenerated, col_description(a.attrelid, a.attnum)
    FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attrelid = ${oid} AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, [schema, table], 2000, true)
  const indexes = await host.pgMeta(connection, `SELECT ic.relname, pg_get_indexdef(i.indexrelid), i.indisunique, i.indisprimary
    FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid WHERE i.indrelid = ${oid} ORDER BY ic.relname`, [schema, table], 500, true)
  const foreign = await host.pgMeta(connection, `SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = ${oid} AND contype = 'f' ORDER BY conname`, [schema, table], 500, true)
  const constraints = await host.pgMeta(connection, `SELECT conname, contype, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = ${oid} AND contype IN ('p', 'u', 'c', 'x') ORDER BY contype, conname`, [schema, table], 500, true)
  const properties = await host.pgMeta(connection, `SELECT c.relkind, pg_get_userbyid(c.relowner), obj_description(c.oid, 'pg_class'), pg_total_relation_size(c.oid), c.reltuples::bigint
    FROM pg_class c WHERE c.oid = ${oid}`, [schema, table], 1, true)
  const dependents = await host.pgMeta(connection, `SELECT DISTINCT kind, schema, name FROM (
      SELECT 'foreign key' AS kind, n.nspname AS schema, c.relname AS name FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE k.contype = 'f' AND k.confrelid = ${oid} AND k.conrelid <> k.confrelid
      UNION ALL
      SELECT 'view', n.nspname, v.relname FROM pg_depend d JOIN pg_rewrite r ON r.oid = d.objid JOIN pg_class v ON v.oid = r.ev_class JOIN pg_namespace n ON n.oid = v.relnamespace
        WHERE d.classid = 'pg_rewrite'::regclass AND d.refobjid = ${oid} AND v.oid <> d.refobjid
    ) found ORDER BY kind, schema, name LIMIT 200`, [schema, table], 200, true)
  const privileges = await host.pgMeta(connection, `SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, a.privilege_type, a.is_grantable
    FROM pg_class c CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a WHERE c.oid = ${oid} ORDER BY 1, 2`, [schema, table], 500, true)
  const kinds: Record<string, SqlConstraintInfo['kind']> = { p: 'primary', u: 'unique', c: 'check', x: 'exclusion' }
  const relkinds: Record<string, string> = { r: 'table', v: 'view', m: 'materialized view', f: 'foreign table', p: 'partitioned table' }
  const props = properties.rows[0]
  return {
    columns: columns.rows.map(row => ({
      name: String(row[0]), type: String(row[1]), nullable: Boolean(row[2]), ...(row[3] && row[7] !== 's' ? { default: String(row[3]) } : {}), primaryKey: Boolean(row[4]), position: Number(row[5]),
      ...(row[6] === 'a' ? { identity: 'always' as const } : row[6] === 'd' ? { identity: 'by-default' as const } : {}),
      ...(row[7] === 's' && row[3] ? { generated: String(row[3]) } : {}), ...(row[8] ? { comment: String(row[8]) } : {})
    })),
    indexes: indexes.rows.map(row => ({ name: String(row[0]), definition: String(row[1]), unique: Boolean(row[2]), primary: Boolean(row[3]) })),
    foreignKeys: foreign.rows.map(row => ({ name: String(row[0]), definition: String(row[1]) })),
    constraints: constraints.rows.map(row => ({ name: String(row[0]), kind: kinds[String(row[1])] ?? 'check', definition: String(row[2]) })),
    dependents: dependents.rows.map(row => ({ kind: String(row[0]) as 'foreign key' | 'view', schema: String(row[1]), name: String(row[2]) })),
    privileges: privileges.rows.map(row => ({ grantee: String(row[0]), privilege: String(row[1]), grantable: Boolean(row[2]) })),
    properties: props ? { kind: relkinds[String(props[0])] ?? String(props[0]), owner: String(props[1]), ...(props[2] ? { comment: String(props[2]) } : {}), sizeBytes: Number(props[3]), estimatedRows: Math.max(0, Number(props[4])) } : null
  }
}

/** `CREATE TYPE` for an enum, a composite, a domain or a range, from the catalog. */
async function typeDefinition(host: SqlExportHost, connection: ResolvedConnection, oid: number): Promise<string> {
  const info = await host.pgMeta(connection, `SELECT n.nspname, t.typname, t.typtype, t.typrelid::int, format_type(t.typbasetype, t.typtypmod), t.typnotnull, pg_get_expr(t.typdefaultbin, 0)
    FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE t.oid = $1::oid`, [oid], 1, true)
  const row = info.rows[0]
  if (!row) throw new OxeQueryError('invalid', 'That type no longer exists.')
  const name = `${quoteIdentifier(String(row[0]))}.${quoteIdentifier(String(row[1]))}`
  switch (String(row[2])) {
    case 'e': {
      const labels = await host.pgMeta(connection, 'SELECT enumlabel FROM pg_enum WHERE enumtypid = $1::oid ORDER BY enumsortorder', [oid], 10_000, true)
      return `CREATE TYPE ${name} AS ENUM (${labels.rows.map(label => `'${String(label[0]).replace(/'/g, "''")}'`).join(', ')});`
    }
    case 'c': {
      const attributes = await host.pgMeta(connection, `SELECT attname, format_type(atttypid, atttypmod) FROM pg_attribute WHERE attrelid = $1::oid AND attnum > 0 AND NOT attisdropped ORDER BY attnum`, [Number(row[3])], 1000, true)
      return `CREATE TYPE ${name} AS (\n${attributes.rows.map(attribute => `  ${quoteIdentifier(String(attribute[0]))} ${String(attribute[1])}`).join(',\n')}\n);`
    }
    case 'd': return `CREATE DOMAIN ${name} AS ${String(row[4])}${row[6] ? ` DEFAULT ${String(row[6])}` : ''}${row[5] ? ' NOT NULL' : ''};`
    default: return `-- ${name} is a range type; its definition is not generated.`
  }
}

/** Re-creates the statement that defines a table, view or function, from the catalog. */
export async function sqlDefinition(host: SqlExportHost, connection: ResolvedConnection, target: SqlDefinitionTarget): Promise<{ text: string }> {
  if (target.kind === 'trigger' || target.kind === 'type') {
    if (!Number.isInteger(target.oid) || target.oid <= 0) throw new OxeQueryError('invalid', 'Choose an object.')
    if (target.kind === 'type') return { text: await typeDefinition(host, connection, target.oid) }
    const result = await host.pgMeta(connection, 'SELECT pg_get_triggerdef($1::oid, true)', [target.oid], 1, true)
    return { text: `${String(result.rows[0]?.[0] ?? '')};` }
  }
  if (target.kind === 'sequence') {
    const result = await host.pgMeta(connection, 'SELECT data_type::text, start_value, min_value, max_value, increment_by, cycle, cache_size FROM pg_sequences WHERE schemaname = $1 AND sequencename = $2', [target.schema, target.name], 1, true)
    const row = result.rows[0]
    if (!row) throw new OxeQueryError('invalid', 'That sequence no longer exists.')
    return { text: `CREATE SEQUENCE ${quoteIdentifier(target.schema)}.${quoteIdentifier(target.name)} AS ${String(row[0])} START ${String(row[1])} INCREMENT ${String(row[4])} MINVALUE ${String(row[2])} MAXVALUE ${String(row[3])} CACHE ${String(row[6])}${row[5] ? ' CYCLE' : ' NO CYCLE'};` }
  }
  if (target.kind === 'function') {
    if (!Number.isInteger(target.oid) || target.oid <= 0) throw new OxeQueryError('invalid', 'Choose a function.')
    const result = await host.pgMeta(connection, 'SELECT pg_get_functiondef($1::oid)', [target.oid], 1, true)
    return { text: String(result.rows[0]?.[0] ?? '') }
  }
  const qualified = `${quoteIdentifier(target.schema)}.${quoteIdentifier(target.name)}`
  if (target.kind === 'view') {
    const result = await host.pgMeta(connection, `SELECT c.relkind, pg_get_viewdef(c.oid, true) FROM pg_class c WHERE c.oid = to_regclass($1) AND c.relkind IN ('v', 'm')`, [qualified], 1, true)
    const row = result.rows[0]
    if (!row) throw new OxeQueryError('invalid', 'That view no longer exists.')
    return { text: `CREATE ${row[0] === 'm' ? 'MATERIALIZED VIEW' : 'VIEW'} ${qualified} AS\n${String(row[1]).trim()}` }
  }
  const columns = await host.pgMeta(connection, `SELECT a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid), a.attgenerated
    FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attrelid = to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, [qualified], 1000, true)
  if (columns.rows.length === 0) throw new OxeQueryError('invalid', 'That table no longer exists.')
  const constraints = await host.pgMeta(connection, `SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = to_regclass($1) ORDER BY contype DESC, conname`, [qualified], 500, true)
  const indexes = await host.pgMeta(connection, `SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = $2
    AND indexname NOT IN (SELECT conname FROM pg_constraint WHERE conrelid = to_regclass($3)) ORDER BY indexname`, [target.schema, target.name, qualified], 500, true)
  const lines = columns.rows.map(row => {
    const generated = row[4] === 's' ? ` GENERATED ALWAYS AS (${String(row[3])}) STORED` : ''
    const fallback = !generated && row[3] ? ` DEFAULT ${String(row[3])}` : ''
    return `  ${quoteIdentifier(String(row[0]))} ${String(row[1])}${generated}${fallback}${row[2] ? ' NOT NULL' : ''}`
  })
  for (const row of constraints.rows) lines.push(`  CONSTRAINT ${quoteIdentifier(String(row[0]))} ${String(row[1])}`)
  return { text: [`CREATE TABLE ${qualified} (\n${lines.join(',\n')}\n);`, ...indexes.rows.map(row => `${String(row[0])};`)].join('\n') }
}
