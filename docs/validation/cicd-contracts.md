# Release compatibility checks

The reference for the next candidate is [1.6.18](https://github.com/propagno/oxespace/tree/9f48321bc0616ea266f56ea5a4cb77ead388ceec). The initial fixture was collected from a Git archive of this revision in a separate directory. No provider CLI, private repository, production credentials or production database is needed.

## Local validation

```sh
npx vitest run tests/unit/release-compatibility.test.ts tests/unit/related-e2e.test.ts
npx vitest run tests/integration/mcp-internal.bridge.test.ts tests/design-tokens.test.ts
```

The first command checks the recorded API and the PR selector. The second includes real bridge startup, protocol negotiation, an allowed and a denied call against a local stub, and design contrast checks. A change to the bridge, registry or shared MCP types also schedules the cross-provider, quarantine and import Playwright specs. These three specs have reserved places in the smoke budget.

- The fixture records 84 MCP tools, tool groups, workspace requirements, annotations, explicit output limits and 24 forbidden capabilities. A new tool or optional top-level input is allowed. Removed inputs, newly required arguments, narrower enums, changed annotations and changed groups require review. The comparator conservatively treats changes to unfamiliar JSON Schema keywords as incompatible. Public hints alone cannot validate authorization, so retain the separate authorization tests.
- The gate exercises the three shipping adapters using fake transports and compares enabled capabilities. The 1.6.18 gate requires all reference capabilities, including Antigravity stopTasks. That legacy adapter operation ends local tracking only (taskStopScope = tracking). Both the capability manifest and command handler must reject independent cancellation for this scope. ACP session cancellation is separate. It replays a deterministic turn through the event envelope, reducer and timeline. It checks terminal transitions, duplicate and delayed tool updates, delta order, and semantic grouping of adjacent reads in normal mode. This does not certify remote CLI versions.
- The TypeScript parser compares all 27 prior event variants and the v2 envelope, including nested object fields, array elements and string literal choices. It checks referenced types by name, so separate integration tests still need to cover changes within external type definitions.
- The design checks preserve 200 CSS custom property names and 13 theme IDs and detect drift in generated CSS. Keep per-OS visual review for intentional changes to appearance, hierarchy and writing.

## Advancing the reference

Only @propagno may approve a baseline change. After a successful stable release, verify its SHA and tag, then prepare a clean checkout at that SHA. Install the reviewed lockfile. For a release that predates this gate, copy the recorder test, `tests/fixtures/thread-contracts.ts` and the current reference into the checkout. Never generate the reference from the PR being evaluated.

```powershell
$env:OXESPACE_EXPORT_CONTRACTS = '1'
try {
  npx vitest run tests/unit/release-compatibility.test.ts
} finally {
  Remove-Item Env:OXESPACE_EXPORT_CONTRACTS
}
```

The recorder runs only outside CI and creates a new file named `release-contracts.next.json`. It refuses to overwrite an existing file. Review the diff against `tests/fixtures/release-contracts.json`, resolve any compatibility failure before adoption, then submit a separate PR updating the fixture, release reference and counts in this document. Any breaking change requires a recorded decision, consumer migration guidance and evidence for older clients. Preserve a prior fixture while its support window remains open.
