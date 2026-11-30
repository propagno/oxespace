<p align="center">
  <a href="https://github.com/propagno/oxespace">
    <img src="./docs/assets/logo.png" width="80" height="80" alt="OXESpace logo" />
  </a>
</p>

<h1 align="center">OXESpace</h1>

<p align="center">One desktop workspace for terminal agents and chat agents.</p>

<p align="center">
  <a href="https://github.com/propagno/oxespace/releases/latest"><strong>Download</strong></a> ·
  <a href="#desktop-app">Windows</a> ·
  <a href="#desktop-app">Linux</a> ·
  <a href="#phone">Android</a> ·
  <a href="./docs/guide/en/README.md">Docs</a> ·
  <a href="https://github.com/propagno/oxespace/issues">Issues</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/thread-dark.png" />
    <img src="./docs/assets/screenshots/thread-light.png" width="100%" alt="OxeChat with a finished Codex task: its plan, the three files it edited, and the pull request with its checks running" />
  </picture>
</p>

OXESpace runs coding agents on your machine and puts them in one window. OxeCode is a grid of real terminals for any CLI. OxeChat is a conversation with the agent, with approvals, review and pull request status. Your phone can follow the work and answer requests over your Wi-Fi.

OxeChat works with Claude Code, Codex and Antigravity. OxeCode panes start Claude Code, Codex, Copilot CLI, Cursor, Grok, Antigravity or any command you configure. OXESpace uses the agent CLIs you have already signed in to. Nothing goes through a service of ours.

## What you get

- **Your subscriptions.** There is no OXESpace account. The app drives the official CLIs with your own sign-in.
- **Terminals and chat together.** Switch between OxeCode and OxeChat from the left rail. Running terminals keep running.
- **Approvals you can read.** Anything that writes, reads outside the project or uses the network asks you first.
- **Review in place.** See a side-by-side diff, send line comments back to the agent, and undo a turn.
- **Git built in.** A conversation can work in its own worktree. The branch's pull request and checks show in the conversation, through `gh`.
- **Phone companion.** The Android app pairs over your local network, with no cloud in between, and answers requests after your fingerprint or screen lock.
- **Connectors.** Add MCP servers such as GitHub, Notion, Linear, PostgreSQL or Playwright from a catalog, and your agents can use them.
- **Databases.** OxeQuery shows your Docker or Podman containers and queries PostgreSQL and MongoDB. Connections are read-only until you say otherwise.
- **Local-first.** Your workspaces and conversations stay in a local database. No analytics or telemetry SDK is bundled.
- **Open.** The source code is MIT licensed.

## Install

### Desktop app

[Download OXESpace](https://github.com/propagno/oxespace/releases/latest) from GitHub Releases. macOS packages are not published yet.

| Platform                  | File                                                 | Updates                  |
| ------------------------- | ---------------------------------------------------- | ------------------------ |
| Windows 10 or later, x64  | `OXESpace-<version>-x64.exe` (installer, per user)   | Automatic                |
| Linux x64, any distro     | `OXESpace-<version>-x64.AppImage`                    | Automatic                |
| Ubuntu, Debian x64        | `OXESpace-<version>-amd64.deb`                       | Install the new `.deb`   |

Every release has `SHA256SUMS.txt` and an SBOM for each platform. The Windows installer is not code-signed yet, so SmartScreen may warn you. Compare the checksum before you choose **More info › Run anyway**:

```powershell
Get-FileHash .\OXESpace-<version>-x64.exe -Algorithm SHA256
```

```bash
sha256sum -c --ignore-missing SHA256SUMS.txt
```

### Phone

The Android app needs Android 9 or later. Get `oxespace-android-v<version>.apk` from the same [release](https://github.com/propagno/oxespace/releases/latest), and [verify the APK](./mobile/android/RELEASING.md#verifying-an-apk-before-installing-it) before you install it. There is no iOS app.

The phone connection is off by default. Turn it on in **Settings › Phone and devices** on your computer, then follow [Following and answering from your phone](./docs/guide/en/04-phone.md) to pair.

### Sign in to an agent

OXESpace needs at least one agent CLI that is installed and signed in. For example, install [Claude Code](https://docs.anthropic.com/en/docs/claude-code) and run `claude auth login`, or install [Codex CLI](https://github.com/openai/codex) and run `codex login`. You can also sign in to Claude Code, Codex and Antigravity from the account panel in OxeChat.

Some features need more:

| You need                                     | For                                           | Check               |
| -------------------------------------------- | --------------------------------------------- | ------------------- |
| [GitHub CLI](https://cli.github.com/)        | Pull request status, branches and releases    | `gh auth login`     |
| Node.js 22 or later                          | Most MCP servers (`npx`)                      | `node --version`    |
| `uv` (optional)                              | A few Python-based connectors                 | `uvx --version`     |

## Why we built it

We wanted one fast workspace for both kinds of agent work: agents in terminals, and agents in a conversation we can watch, review and approve. OXESpace keeps both in one window, on your own machine, with the CLIs you already use.

## Documentation

- [User guide](./docs/guide/en/README.md) ([em português](./docs/guide/pt-BR/README.md))
- [Pairing and answering from your phone](./docs/guide/en/04-phone.md)
- [OxeChat](./docs/thread-view.md)
- [OxeQuery](./docs/OXEQUERY.md)
- [Platform specification](./docs/PLATFORM_SPEC.md): supported platforms, limits and data locations
- [Privacy and data handling](./docs/PRIVACY.md)
- [Security model](./docs/SECURITY_MODEL.md)
- [Architecture](./docs/ARCHITECTURE.md)
- [Release notes](./docs/releases)

## Contributing

Bug reports, ideas and pull requests are welcome.

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you open a pull request.
- Open an [issue](https://github.com/propagno/oxespace/issues) first for a larger change. Small fixes and documentation can go straight to a pull request.
- Report security problems as [SECURITY.md](./SECURITY.md) describes, not in a public issue.
- Build from source with the [development guide](./docs/DEVELOPMENT_GUIDE.md). The [architecture overview](./docs/ARCHITECTURE.md) explains how it works.

```bash
git clone https://github.com/propagno/oxespace.git
cd oxespace
npm ci
npm run rebuild:native:electron
npm run dev
```

## License

The source code in this repository is licensed under the [MIT License](./LICENSE). Third-party components are listed in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
