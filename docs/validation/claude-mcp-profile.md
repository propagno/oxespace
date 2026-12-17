# Claude managed MCP profile (experimental)

The default OxeChat Claude launch inherits native Claude configuration and adds OXESpace-managed servers. A disabled tool may still have a running server. For an isolated measurement, an operator can explicitly select one project's managed servers with the application environment variable `OXESPACE_CLAUDE_MCP_PROFILE`.

## Scope and limitations

- Applies to new managed Claude transports in OxeChat at one exact absolute project root, including delegated work using that path. Child directories, other projects, side chat adapters, manual terminal sessions, Codex and Antigravity retain their existing launch paths.
- The opt-in supplies Claude's `--strict-mcp-config` flag. Expect servers configured only in Claude or a project's native MCP file to be unavailable in that project. Check the actual negotiated server list with your installed CLI. The application cannot promise how plugins, connectors or an enterprise-managed CLI behave. This experiment is a provisioning control, not an authorization boundary.
- The OXESpace bridge retains the normal role, policy, tool and approval restrictions. Read-only launches retain their narrower bridge. The profile never enables an untrusted or blocked server. Existing per-conversation whole-server exclusions remove matching managed entries and their unreferenced managed environment values. Single-tool exclusions keep the server and Claude's tool denial. Preexisting system environment variables are unaffected.
- No settings or credentials are written. Do not put tokens, commands or URLs in this variable. No MCP process is shared between clients. There is no dynamic activation on first use.

## Example for a disposable Ubuntu project

Use a fresh isolated OXESpace test profile and a project that has the selected servers configured, enabled and trusted in OXESpace. Verify their actual server keys in Settings → Tools. Names that collide after normalization may receive numeric suffixes. Recheck keys when the server list changes. Use this example JSON value with your test launcher before OXESpace starts.

```json
{"rootPath":"/home/test/project","servers":["azure-devops","playwright"]}
```

The list contains exact, unique managed server keys. Use an explicit empty list only for a bridge-only experiment. Never include the reserved bridge key. Use the project's absolute spelling including case, without alternate symlink paths. A different valid path retains the normal launch. Malformed profiles can block managed Claude launches before a scope can be determined. Unknown, duplicated or unavailable selected keys abort matching writable launches with an error rather than falling back to native inheritance.

## Validation and rollback

1. With fixtures, compare the default and opted-in launch at an identical root and account. Check the actual handshake and process tree for the requested servers. Repeat after disabling one server in the conversation picker and relaunching. Confirm that an unrelated project still inherits its normal configuration.
2. Exercise the existing approval prompt, deny, cancellation, failure, fork and session resume. Verify no change to manual terminal processes. Compare proportional memory with the same workload before claiming savings.
3. To roll back, let active turns finish. Unset the variable in the launcher and restart the isolated app. Existing transports are never reconfigured in place by this variable.

Tests in `tests/unit/claude-mcp-profile.test.ts` cover argument generation and environment selection. These do not measure real Claude processes or RAM.
