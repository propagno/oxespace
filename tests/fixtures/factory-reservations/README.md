# Reserva local de estoque

Node 22.22 ou posterior, sem servidor ou dependências de terceiros. Rode `npm test`. A interface de linha de comando aceita um arquivo SQLite e um comando JSON. Por exemplo, no PowerShell

```powershell
node --experimental-strip-types cli.mjs loja.db '{"op":"reserve","key":"r1","id":"pedido1","qty":2}'
node --experimental-strip-types cli.mjs loja.db '{"op":"confirm","key":"c1","id":"pedido1"}'
node --experimental-strip-types cli.mjs loja.db '{"op":"status"}'
```

O saldo inicial é de três unidades de um único item. Cancelar uma reserva pendente devolve seu saldo. Cada chave de operação deve identificar somente uma intenção. A chave permite repetir o pedido original depois da reconexão. A recuperação é local, sem sincronização com servidor.

## Implementation contract

Create ONLY stock.ts as a typed ESM module for Node 22.22 built-in TypeScript stripping (no enums or other syntax needing compilation). Use node:sqlite DatabaseSync. Export a synchronous function execute(file: string, input: unknown) returning a JSON object. No CLI side effects. No dependencies. Close the database on each call. cli.mjs and acceptance.mjs are provided and must not change.

A new file has 3 available units. Input is a plain JSON object. Exact commands:
- {op:"status"} returns {available:number}. No key required.
- {op:"reserve",key,id,qty} creates a new reservation and subtracts qty. qty must be a positive safe integer.
- {op:"confirm",key,id} changes a pending reservation to confirmed, keeping available unchanged.
- {op:"cancel",key,id} changes a pending reservation to cancelled, restoring the qty once.

key and id must each match /^[A-Za-z0-9_-]{1,64}$/. Reject missing, extra or invalid fields with {error:"INVALID"}. Return exactly {state:"reserved"|"confirmed"|"cancelled",available:number} on success. Errors are exactly {error:code}. Reserve an existing id (including a closed one) -> EXISTS. Insufficient stock -> SHORTAGE. Unknown id on confirm or cancel -> UNKNOWN. Changing a closed reservation -> CLOSED.

Use request keys across all mutations. Validate before deduplication. Persist the original response including business failures and replay it unchanged for an identical valid request even after restart, later mutations or reordered fields. Reusing a key with a different valid payload -> CONFLICT. Invalid requests don't consume keys.

Concurrent independent processes must serialize validation of business rules, stock changes and receipt persistence. Use busy_timeout before schema operations and BEGIN IMMEDIATE. Roll back on failure. Use bound parameters. No network, no external commands.
