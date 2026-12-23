<p align="center">
  <a href="https://github.com/propagno/oxespace">
    <img src="./docs/assets/logo.png" width="80" height="80" alt="OXESpace logo" />
  </a>
</p>

<h1 align="center">OXESpace</h1>

<p align="center">Local-first desktop workspace for terminal agents, chat agents, personal AI teammates, and databases.</p>

<p align="center">
  <a href="https://github.com/propagno/oxespace/releases/latest"><strong>Download</strong></a> ·
  <a href="#desktop-app">Windows</a> ·
  <a href="#desktop-app">Linux</a> ·
  <a href="#phone">Android</a> ·
  <a href="./docs/guide/en/README.md">Docs</a> ·
  <a href="./docs/releases">Releases</a> ·
  <a href="https://github.com/propagno/oxespace/issues">Issues</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/thread-dark.png" />
    <img src="./docs/assets/screenshots/thread-light.png" width="100%" alt="Chat showing a finished coding agent task with its plan, edited files, undo controls, and live GitHub pull request checks" />
  </picture>
</p>

OXESpace runs your coding agents on your machine and brings four focused workspaces into one window:

- **Code** — multi-terminal PTY grid for any CLI, built-in Git changes review with Monaco side-by-side diffs, file explorer, and an isolated Chromium **Web Preview** that agents can inspect, click, upload to, and download from safely.
- **Chat** — structured conversations with **Claude Code**, **Codex**, and **Antigravity**, complete with readable approvals, live plans, per-turn undo, `/resume` for native sessions, isolated Git worktrees, and pull request status through `gh`.
- **OxeAgents** — personal AI teammates stored locally under `~/.oxespace/agents/<slug>/` with their own `BRIEF.md`, persistent memory notes, reusable `SKILL.md` packs, scheduled routines, and customizable Sergipe mascot identities.
- **Query** — Docker and Podman container discovery alongside a read-only-by-default visual workspace for **PostgreSQL** and **MongoDB**.

Everything runs directly through the official agent CLIs you are already signed in to. There is no OXESpace cloud account, proxy, or telemetry SDK.

## Inside OXESpace

### Chat — Review an agent's work and resume a browser session

Open a local preview in the conversation to inspect it. When a message groups a screenshot with a related archive, Chat puts the file actions below the caption. Select the archive to reveal it in its folder.

In Browser, start with one empty tab and choose **Permissions → Keep login**. Save a site to reopen it later in the same project and conversation. The shortcut keeps the site origin only. Reopening it turns off agent access. Enable **Background reading** separately if you want the agent to inspect a page while you work elsewhere. Use **Clear profile** from a single empty tab to remove login data and saved sites.

### Code — Terminal grid, in-place diff review & embedded Web Preview

Run multiple real terminals side by side (**Claude Code**, **Codex**, **Antigravity**, **Copilot CLI**, **Cursor**, **Grok**, or any shell profile), review changes in a Monaco diff editor with inline line comments sent straight back to your agent, and open an embedded **Web Preview** with per-workspace `Agent access`, safe non-executable downloads, dynamic file uploads, and parallel workspace execution.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/code-review-dark.png" />
    <img src="./docs/assets/screenshots/code-review-light.png" width="100%" alt="Code showing two side-by-side terminals alongside the Changes diff review panel with an inline line comment" />
  </picture>
</p>

### OxeAgents — Personal AI teammates with memory, skills & routines

Build reusable agents for recurring engineering and product workflows. Each agent keeps its own brief, memory notes (`memory/notes.md`), toggleable skills (`skills/<slug>/SKILL.md`), provider/model binding, and scheduled routines — and can also be inspected or opened programmatically through OXESpace's internal MCP tools (`oxespace_oxeagents` and `oxespace_oxeagent_open`).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/oxe-agents-dark.png" />
    <img src="./docs/assets/screenshots/oxe-agents-light.png" width="100%" alt="Agents in Chat showing a frontend prototyper’s brief, Sergipe mascot, and tabs for execution scope, memory, skills, and routines" />
  </picture>
</p>

### Query & OxePod — Containers and read-only-by-default databases

Inspect running Docker or Podman containers, connect to **PostgreSQL** and **MongoDB** in one click, explore schemas, run SQL with `Explain`, `Analyze`, and `Format`, and export tables safely. Connections default to **read-only** until you explicitly allow writes.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/oxequery-dark.png" />
    <img src="./docs/assets/screenshots/oxequery-light.png" width="100%" alt="Query showing a read-only PostgreSQL connection, schema tree, SQL editor, and query result grid" />
  </picture>
</p>

### MCP Connections — Curated catalog & one-click import

Attach MCP servers such as **GitHub**, **Linear**, **Figma**, **Notion**, **Playwright**, **Supabase**, **PostgreSQL**, **SQLite**, **Slack**, **Sentry**, or **Docker** from the built-in catalog, or import your existing servers from **Claude Desktop**, **Cursor**, or **Windsurf**.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/mcp-catalog-dark.png" />
    <img src="./docs/assets/screenshots/mcp-catalog-light.png" width="100%" alt="MCP server catalog with GitHub, Linear, and other connectors, plus an option to import configuration" />
  </picture>
</p>

## Highlights

- **Your subscriptions & Multi-Account routing.** No OXESpace account required. Register multiple provider accounts with live quota visibility and seamless failover when a window is exhausted.
- **Readable approvals & local guardrails.** Writes, out-of-workspace reads, sensitive fields, and network/external actions are clearly surfaced before execution.
- **Worktrees, `/resume` & PR status.** Run conversations in isolated Git worktrees, resume native sessions (`claude --resume`, `codex resume`, `agy --resume`), and follow PR checks directly inside Chat.
- **Android companion over local Wi-Fi.** Pair your phone directly over your LAN with no cloud relay in between — monitor live terminals and threads and answer approvals behind your device's fingerprint or screen lock.
- **Sergipe Atelier themes (Light & Dark).** Choose between 5 curated OKLCH palettes (**Mandacaru**, **Xingó**, **Terracota**, **Orla de Atalaia**, and **Xilogravura**) in **Settings › Appearance**, shared across both Desktop and Android.
- **Local-first & MIT licensed.** Workspaces, history, and agent homes stay on your machine. No analytics or telemetry SDK is bundled.

## Install

### Desktop app

[Download OXESpace](https://github.com/propagno/oxespace/releases/latest) from GitHub Releases. macOS packages are not published yet.

| Platform                  | File                                               | Updates                |
| ------------------------- | -------------------------------------------------- | ---------------------- |
| Windows 10 or later, x64  | `OXESpace-<version>-x64.exe` (installer, per user) | When verified          |
| Linux x64, compatible glibc     | `OXESpace-<version>-x64.AppImage`                  | When verified          |
| Ubuntu, Debian x64        | `OXESpace-<version>-amd64.deb`                     | Install the new `.deb` |

Recent releases include SHA256SUMS.txt and desktop SBOMs. Earlier Windows releases may be unsigned. Check the [release verification guide](docs/RELEASE_PIPELINE.md#published-release-payload) before installing. Do not bypass a publisher mismatch. In builds without a trusted update key, install verified downloads manually. Check the download hash with

```powershell
Get-FileHash .\OXESpace-<version>-x64.exe -Algorithm SHA256
```

```bash
sha256sum -c --ignore-missing SHA256SUMS.txt
```

### Phone

The Android companion requires **Android 9 or later**. Download `oxespace-android-v<version>.apk` from the same [release](https://github.com/propagno/oxespace/releases/latest) and [verify the APK signature and checksum](./mobile/android/RELEASING.md#verifying-an-apk-before-installing-it) before installing. There is no iOS app.

Phone pairing is off by default. Enable it in **Settings › Phone and devices** on your computer, then follow [Following and answering from your phone](./docs/guide/en/04-phone.md).

### Sign in to an agent

OXESpace works with at least one installed and signed-in agent CLI — for example [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (`claude auth login`), [Codex CLI](https://github.com/openai/codex) (`codex login`), or **Antigravity CLI** (`agy`). You can also manage accounts directly from the account panel in Chat.

Optional tools that unlock extra workflows:

| Tool                                  | Unlocks                                       | Check           |
| ------------------------------------- | --------------------------------------------- | --------------- |
| [GitHub CLI](https://cli.github.com/) | Pull request status, branches, and releases   | `gh auth login` |
| Node.js 22 or later                   | Most MCP connectors (`npx`)                   | `node --version`|
| `uv` (optional)                       | Python-based MCP connectors                   | `uvx --version` |
| Docker or Podman (optional)           | Local container discovery in Query / OxePod| `docker ps`     |

## Documentation

- [User guide](./docs/guide/en/README.md) ([em português](./docs/guide/pt-BR/README.md))
- [Pairing and answering from your phone](./docs/guide/en/04-phone.md)
- [Chat](./docs/thread-view.md)
- [Query](./docs/OXEQUERY.md)
- [Platform specification](./docs/PLATFORM_SPEC.md): supported platforms, limits, and data locations
- [Privacy and data handling](./docs/PRIVACY.md)
- [Security model](./docs/SECURITY_MODEL.md)
- [Architecture](./docs/ARCHITECTURE.md)
- [Release notes](./docs/releases)

## Contributing

Bug reports, ideas, and pull requests are welcome.

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before opening a pull request.
- Open an [issue](https://github.com/propagno/oxespace/issues) first for larger changes. Small fixes and documentation improvements can go straight to a pull request.
- Report security issues following [SECURITY.md](./SECURITY.md) rather than a public issue.
- Build from source with the [development guide](./docs/DEVELOPMENT_GUIDE.md).

```bash
git clone https://github.com/propagno/oxespace.git
cd oxespace
npm ci
npm run verify:native
npm run dev
```

## License

The source code in this repository is licensed under the [MIT License](./LICENSE). Third-party components are listed in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
