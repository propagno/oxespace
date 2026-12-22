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
- A matching warm client still needs one relay process per server. The first tool invocation starts a fresh backend and verifies both live responses before releasing the call. A mismatch or activation timeout rejects queued calls and requires reconnection. No calls are retried. Cancelled calls are removed while activation is pending. By default, a live backend stays with its client until teardown.
- Dynamic catalogs and changed environments may miss every time. In these cases, and when every client calls the tool, the relay can increase process count, memory and latency. Compare idle proportional memory, peak and first invocation latency under identical CLI versions before considering a rollout. The local fixture checks protocol behavior only.
- Remove `lazyServers` and restart the managed transport to return to ordinary provisioning. Remove the full profile to restore inherited configuration.

## Explicit stateless idle pilot

For a trusted static stdio tool server that has **no session state** and can be restarted safely, an operator can opt into idle shutdown. The keys in `statelessServers` must also appear in `lazyServers`. This works through the same three provider profiles and applies only to the selected writable project. Keep browser controllers, authenticated sessions with in-memory state, servers with subscriptions and unverified servers out of this list.

```json
{"rootPath":"/home/test/project","servers":["fixture"],"lazyServers":["fixture"],"statelessServers":["fixture"]}
```

The relay waits five minutes after static discovery or the last completed simple tool call. It checks outstanding requests and transport buffers before closing its own backend. It keeps its client pipe open, waits for the old child to close, and verifies the new handshake and catalog against the original before forwarding another call. A changed schema requires reconnection. Calls are never retried. Cancellation, unrecognized traffic, tasks, metadata on calls and other evidence of state disable retirement for the active session. A disconnection during a tracked invocation reports an unknown outcome. Inspect effects before any manual retry.

Remove `statelessServers` and restart the managed transport to disable retirement. Removing the lazy pilot also avoids the extra relay. The pilot increases active memory and remains disabled by default. See [the Windows qualification](../perf/history-mcp-beta5-windows.md) for scope and limits.

## Validation and rollback

1. With fixtures, compare the default and opted-in launch at an identical root and account. Check the actual handshake and process tree for the requested servers. Repeat after disabling one server in the conversation picker and relaunching. Confirm that an unrelated project still inherits its normal configuration.
2. Exercise the existing approval prompt, deny, cancellation, failure, fork and session resume. Verify no change to manual terminal processes. Compare proportional memory with the same workload before claiming savings.
3. To roll back, let active turns finish. Unset the variable in the launcher and restart the isolated app. Existing transports are never reconfigured in place by this variable.

Tests in `tests/unit/claude-mcp-profile.test.ts` cover argument generation and environment selection. These do not measure real Claude processes or RAM.

## Reproducible relay measurements

Run `python -B scripts/test-benchmark-lazy-mcp.py` with Python 3, psutil and Node. The smoke test checks that a cached handshake defers the synthetic backend until first use. It also checks the session count and report shape without relying on noisy timing thresholds.

Run the following from an isolated checkout, one command at a time.

```sh
python -B scripts/benchmark-lazy-mcp.py --clients 1 --rounds 3 --fixture-mib 16
python -B scripts/benchmark-lazy-mcp.py --clients 3 --rounds 3 --fixture-mib 16
python -B scripts/benchmark-lazy-mcp.py --clients 5 --rounds 3 --fixture-mib 16
python -B scripts/benchmark-lazy-mcp.py --clients 5 --rounds 2 --fixture-mib 0
```

Each client is independent and uses a different catalog file. Each round starts with a fresh directory, launches clients serially, holds all clients open, samples the tree 150 ms after the last discovery and calls one synthetic tool twice per client. The second sample follows the calls. The direct group alternates before/after the two relay groups. Cold discovery always precedes warm discovery. The backend allocates a specified amount of resident data on top of the Node runtime. The relay is the shipped script, launched without provider configuration, inherited account data or external servers. A missing backend, unexpected boot, invalid reply, timeout or forced shutdown fails the measurement.

The JSON contains raw samples, the nearest-rank p95 for discovery and calls, and median process counts and bytes per group. RSS sums can double-count shared pages. USS measures unique resident memory. Linux also reports PSS when available. Console helpers are included in total process counts. Only Node processes count towards the expected activation topology. These are short point-in-time measurements. They do not estimate memory after prolonged use, cold OS caches or the behavior of a particular provider or MCP server.

### Local screening on Windows x64

Measured with Node 22.22.2 on an i7-11370H with 16 GiB RAM, using the relay from 00d7ee274. No discarded warmup. Windows console hosts affected the PID count. First-call p95 covers clients across rounds and remains descriptive for these small samples.

| Clients | Added MiB each | Rounds | Mode | Idle USS MiB | Active USS MiB | PIDs idle / active | First call p95 ms |
| --- | --- | --- | --- | ---: | ---: | --- | ---: |
| 1 | 16 | 3 | Direct | 27.02 | 27.02 | 2 / 2 | 1.02 |
| 1 | 16 | 3 | Cold | 38.03 | 38.12 | 3 / 3 | 2.20 |
| 1 | 16 | 3 | Warm | 11.58 | 38.11 | 2 / 3 | 87.19 |
| 3 | 16 | 3 | Direct | 81.03 | 81.05 | 6 / 6 | 6.72 |
| 3 | 16 | 3 | Cold | 114.16 | 114.44 | 9 / 9 | 1.92 |
| 3 | 16 | 3 | Warm | 34.73 | 114.43 | 6 / 9 | 73.71 |
| 5 | 16 | 3 | Direct | 135.15 | 135.19 | 10 / 10 | 2.69 |
| 5 | 16 | 3 | Cold | 190.36 | 190.83 | 15 / 15 | 1.98 |
| 5 | 16 | 3 | Warm | 57.92 | 190.63 | 10 / 15 | 86.53 |
| 5 | 0 | 2 | Direct | 55.07 | 55.11 | 10 / 10 | 0.47 |
| 5 | 0 | 2 | Cold | 109.97 | 110.42 | 15 / 15 | 5.07 |
| 5 | 0 | 2 | Warm | 57.99 | 110.49 | 10 / 15 | 221.21 |

Keep the pilot opt-in. The five-client fixture saved 57% of idle USS with warm discovery and an extra 16 MiB per backend. When every client activated its backend, USS rose 41% relative to direct launch. The lightweight control consumed more USS even before activation. Qualify each real provider and server separately, including Ubuntu PSS, startup with an empty cache, delayed use and concurrent calls, before changing any defaults.
