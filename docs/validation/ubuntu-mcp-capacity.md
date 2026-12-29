# Ubuntu MCP capacity | validation and rollback

Scope: Windows-hosted development, Linux x64 target. Baseline 447065e0e includes the earlier resource handoff. No migration or changes to user MCP files. Keep the default provider configuration on first comparison.

## Before upgrading

Run scripts/ubuntu-mcp-snapshot.py with Python 3.9+ as the regular Ubuntu desktop user. It takes one read-only snapshot. It accepts explicit roots from the resource panel, including a detached daemon or an agent that is not a descendant of the app. In this example replace every PID with the current PID. Do not copy the example literally.

```sh
python3 scripts/ubuntu-mcp-snapshot.py app=1200 daemon=1300 terminal=1400 chat=1500 azure=1600 playwright=1700 oxe-mcp=1800 > before.json
```

Use the outermost PID in each server tree. Repeat a label with different PIDs to group multiple instances. An explicit descendant takes precedence over an ancestor. Do not list a PID twice. The script records numeric process identities, parent relations, caller-supplied category names and memory counters only. It does not read cmdline, environments, transcripts or settings. Keep reports local.

The inventory is restricted to processes visible under the same UID. It cannot infer a detached server's original owner or prove a handshake. A root disappearing during sampling invalidates the run. A missing PSS for any visible member makes that total null and exits with code 2. Verify category counts and coverage before comparison. Inspect rows for parent/child chains instead of assuming that each PID represents a connected server. The diagnostic is bounded at 512 members and checks elapsed time between reads. Metrics are in KiB.

## Optional component breakdown

When the role and consumer of a process are independently known, identify each launcher, relay, backend and consumer as a separate root. Supply only numeric PIDs and the categories below. This illustrative snapshot binds one Azure server to a Claude terminal and an OXESpace server to a Codex chat.

```sh
python3 scripts/ubuntu-mcp-snapshot.py app=1200 terminal=1400 chat=1500 azure=1600 azure=1601 azure=1602 oxe-mcp=1800 \
  --consumer 1400=claude --consumer 1500=codex \
  --component 1600=launcher:managed:stdio:1400 --component 1601=relay:managed:stdio:1400 \
  --component 1602=backend:managed:stdio:1400 --component 1800=backend:native:stdio:1500
```

Use `--consumer PID=provider` for a terminal, chat, matching CLI root or the app. Use `--component PID=role:source:transport:consumers` for an azure, playwright, oxe-mcp or other root. Source is managed, native or unknown. Transport is stdio, http, sse or unknown. Specify distinct consumer PIDs separated by commas, or a single dash for unknown ownership. Leave uncertain roles unbound. Each explicit root owns its remaining descendants, so omit no known intermediate relay or backend when comparing their costs.

The optional mcp section reports each component once, even if several consumers reference it. Compare attributed plus outsideBindings with the visible total using complete PSS or private coverage. Per-consumer usage is already included in outsideBindings. Check the start ticks of each root before comparing samples. Repeat for idle, first use, simultaneous activation and teardown on each provider. The inventory does not establish server sharing or initiate any requests.

## Live stdio discovery

A health check can join an active tools/list refresh on the very same initialized stdio runtime. Complete pagination and pin verification precede publication. A subsequent list change invalidates that snapshot. A completed refresh is never reused by a later probe. Calls remain independent, as do other runtimes, CLI sessions and HTTP transports. The existing request deadline still applies. Validate with the concurrent cases in tests/integration/mcp.service.test.ts. This change does not enable late discovery or a shared MCP server.

## Candidate

1. Start an isolated packaged test profile and fresh daemon with OXESPACE_LINUX_PSS=1. A previously running daemon retains its existing environment. Never terminate a shared daemon to change this setting.
2. Open Resources. The resident sum remains RSS. PSS apportions shared resident pages. Private RAM estimates Private_Clean + Private_Dirty and excludes separate huge page counters. Swap PSS is independent. Coverage and the oldest contributing sample age are measured at snapshot time. A dash means unavailable or incomplete. With no Linux diagnostics the additional fields are absent.
3. The daemon starts at most one outstanding batch on demand, no more often than every 15 s. It scans at most 512 scoped PIDs, checks a two-second budget between processes and rejects cached samples older than 30 s. A single procfs operation can take longer. The first request warms the cache. Compare only after the next successful batch. A partial root inventory remains partial even with coverage of all known PIDs.
4. Expand a registered chat agent group to see the reason associated with its session. Some reasons come from the last idle sweep. The panel does not hydrate history. The default is 15 minutes with a one-minute sweep. Native heartbeat, usage and turn-cost events do not extend idle life. Pending permissions, background work, requests, queued input and running agents must continue to block closure.
5. Test an optional per-project profile as documented in [Claude MCP profiles](claude-mcp-profile.md). Start with disposable test credentials and check actual server handshakes. A strict profile changes the native tools available for the selected project. It cannot control manually launched CLIs.

## Release evidence required

Compare 1.6.23, the resource handoff and this candidate under identical configuration. Keep three manual terminals and five chats on the same test fixture. Capture baseline, all clients active, then idle at 5, 15, 17 and 30 minutes. Observe 30 and 120 seconds after closing each client. Separate server roots, launchers, browser children, nested application and unidentified processes. Confirm which sessions really suspended. A useful test compares the same number of eligible clients and discloses any unknown ownership.

Measure both the default and optional profile independently. Record time to first tool and resumed turn, service availability, approval behavior and disabled servers. Use five paired runs and compare PSS only on complete, matched scopes. Measure collector overhead enabled and disabled. No memory saving or latency claim is justified until those measurements exist. Do not start a long soak as part of this procedure.

Run python3 -B scripts/test-ubuntu-mcp-snapshot.py and cargo test --locked --manifest-path native/Cargo.toml -p oxe-pty-daemon on Linux, plus the project Electron tests, type checks, lint, production build and packaged OS checks. Exercise both themes, keyboard navigation, English and Brazilian Portuguese with missing and complete counters. Roll back opt-ins by removing OXESPACE_LINUX_PSS and OXESPACE_CLAUDE_MCP_PROFILE from the test launcher and starting a fresh test session. For lifecycle regressions revert the code change and use the preceding matched application and daemon. Keep all persisted conversations.

Deferred experiments: no dynamic first-use activation, shared stdio sessions, automatic termination of unowned PIDs or memory-triggered shortening of idle thresholds. Reconsider only with a measured need, safe ownership and provider support.
