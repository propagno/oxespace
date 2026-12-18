# Claude managed MCP profile (experimental)

The default OxeChat Claude launch inherits native Claude configuration and adds OXESpace-managed servers. A disabled tool may still have a running server. For an isolated measurement, an operator can explicitly select one project's managed servers with the application environment variable `OXESPACE_CLAUDE_MCP_PROFILE`.

## Scope and limitations

- Applies to new managed Claude transports in OxeChat at one exact absolute project root, including delegated work using that path. Child directories, other projects, side chat adapters, manual terminal sessions, Codex and Antigravity retain their existing launch paths.
- The opt-in supplies Claude's `--strict-mcp-config` flag. Expect servers configured only in Claude or a project's native MCP file to be unavailable in that project. Check the actual negotiated server list with your installed CLI. The application cannot promise how plugins, connectors or an enterprise-managed CLI behave. This experiment is a provisioning control, not an authorization boundary.
- The OXESpace bridge retains the normal role, policy, tool and approval restrictions. Read-only launches retain their narrower bridge. The profile never enables an untrusted or blocked server. Existing per-conversation whole-server exclusions remove matching managed entries and their unreferenced managed environment values. Single-tool exclusions keep the server and Claude's tool denial. Preexisting system environment variables are unaffected.
- No settings or credentials are written. Do not put tokens, commands or URLs in this variable. No MCP process is shared between clients. The normal profile starts each selected server as before. A separate experimental option can delay starting eligible backends.

## Example for a disposable Ubuntu project

Use a fresh isolated OXESpace test profile and a project that has the selected servers configured, enabled and trusted in OXESpace. Verify their actual server keys in Settings → Tools. Names that collide after normalization may receive numeric suffixes. Recheck keys when the server list changes. Use this example JSON value with your test launcher before OXESpace starts.

```json
{"rootPath":"/home/test/project","servers":["azure-devops","playwright"]}
```

The list contains exact, unique managed server keys. Use an explicit empty list only for a bridge-only experiment. Never include the reserved bridge key. Use the project's absolute spelling including case, without alternate symlink paths. A different valid path retains the normal launch. Malformed profiles can block managed Claude launches before a scope can be determined. Unknown, duplicated or unavailable selected keys abort matching writable launches with an error rather than falling back to native inheritance.

## On-demand static stdio discovery pilot

For an isolated measurement, add an optional subset of the exact server keys to the existing provider profile. The same field is recognized by `OXESPACE_CODEX_MCP_PROFILE` and `OXESPACE_ANTIGRAVITY_MCP_PROFILE`. Each profile only affects its own managed launches.

```json
{"rootPath":"/home/test/project","servers":["fixture"],"lazyServers":["fixture"]}
```

Use only with trusted tools-only stdio servers with static schemas, a single discovery page and no need to subscribe to notifications before use. Servers with explicit environment mappings, Windows command shims and read-only launches stay on the normal path. HTTP, SSE, manual terminals and the OXESpace bridge are outside this experiment. The wrapper requires Node on PATH.

- A cold client spawns a Node relay and the selected backend. After successful discovery it retains only the initialization result and tools list in an encrypted temporary file. The process-scoped key is separated by provider, account, project, access, launch configuration and effective discovery environment. Cache entries are limited to 256 KiB each, 32 scopes per manager and five minutes of reuse. Normal shutdown removes the files. An abrupt exit can leave encrypted files without a reusable key.
- A matching warm client still needs one relay process per server. The first tool invocation starts a fresh backend and verifies both live responses before releasing the call. A mismatch or activation timeout rejects queued calls and requires reconnection. No calls are retried. Cancelled calls are removed while activation is pending. A live backend stays with its client until teardown.
- Dynamic catalogs and changed environments may miss every time. In these cases, and when every client calls the tool, the relay can increase process count, memory and latency. Compare idle proportional memory, peak and first invocation latency under identical CLI versions before considering a rollout. The local fixture checks protocol behavior only.
- Remove `lazyServers` and restart the managed transport to return to ordinary provisioning. Remove the full profile to restore inherited configuration.

## Validation and rollback

1. With fixtures, compare the default and opted-in launch at an identical root and account. Check the actual handshake and process tree for the requested servers. Repeat after disabling one server in the conversation picker and relaunching. Confirm that an unrelated project still inherits its normal configuration.
2. Exercise the existing approval prompt, deny, cancellation, failure, fork and session resume. Verify no change to manual terminal processes. Compare proportional memory with the same workload before claiming savings.
3. To roll back, let active turns finish. Unset the variable in the launcher and restart the isolated app. Existing transports are never reconfigured in place by this variable.

Tests in `tests/unit/claude-mcp-profile.test.ts` cover argument generation and environment selection. These do not measure real Claude processes or RAM.
