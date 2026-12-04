# paseo-grok-build

[![License](https://img.shields.io/badge/license-Apache%202.0-blue?style=flat-square)](./LICENSE)
[![Version](https://img.shields.io/github/v/release/tiezbro/paseo-grok-build?label=version&style=flat-square)](https://github.com/tiezbro/paseo-grok-build/releases/latest)
[![npm](https://img.shields.io/npm/v/paseo-grok-build?style=flat-square)](https://www.npmjs.com/package/paseo-grok-build)
[![Node](https://img.shields.io/badge/node-%3E%3D22-brightgreen?style=flat-square)](./package.json)
[![Paseo](https://img.shields.io/badge/Paseo-%3E%3D0.18.1-2ea44f?style=flat-square)](./paseo-plugin.json)
[![ACP](https://img.shields.io/badge/ACP-grok%20agent%20stdio-8A2BE2?style=flat-square)](https://docs.x.ai/build/overview)

[English](./README.md) | [中文](./README.zh-CN.md) | [Changelog](./CHANGELOG.md)

`paseo-grok-build` is an independent Paseo provider plugin for the official [Grok Build CLI](https://docs.x.ai/build/overview). Grok Build stays the executor; this plugin connects Paseo to `grok agent stdio` over native ACP on the daemon host with no changes to Paseo itself. The [latest stable release (`0.2.1`)](https://github.com/tiezbro/paseo-grok-build/releases/tag/v0.2.1) declares Paseo **≥ 0.18.1**, with runtime integration evidence from `0.2.0` on Paseo **0.18.1** and official Grok Build **1.0.100**.

<!-- readme:positioning -->
<a name="purpose"></a>

## How it fits into Paseo

Select **Grok Build** (`grok-build`) in Paseo to start a session backed by the `grok` executable already installed on your daemon host. It is an opt-in provider for new sessions and does not alter other providers.

The official Grok Build CLI owns authentication, model configuration, API endpoints, tools, retries, and native session history. `paseo-grok-build` bridges Paseo's session controls, permissions, plan reviews, native questions, MCP elicitation, rewind/fork, context metrics, and optional per-session Fast toggle to `grok agent stdio`. This package is community-maintained and does not bundle or update the Grok binary.

![Grok Build composer in Paseo showing model, thinking level, Agent mode, active Fast toggle, and context window popover](./docs/images/paseo-grok-build-composer.png)

<!-- readme:value -->
## Why use paseo-grok-build?

Use Grok Build directly inside Paseo's multi-workspace UI, permission dialogs, plan review flow, and context panel while keeping Grok's native ACP engine and your existing CLI setup untouched.

What stands out in daily use:

- Runs the official `grok agent stdio` ACP server directly with your existing Grok CLI account, API keys, and endpoints—including custom or third-party routes where Grok supports them.
- Bridges native ACP features end to end: permissions, plan review, native questions, MCP elicitation, shell tool output details, workspace rules, retries, and real stderr reporting if startup fails before ACP initialization.
- Supports native rewind and `/grok-fork` to branch from an existing session while inheriting Grok's native history and rewind points.
- Surfaces native `/context` breakdowns in chat, shows the native context window and cumulative USD cost in Paseo's context panel, and supports an optional per-session **Fast** lightning toggle (see [Session speed](#session-speed)).

### Capability summary and boundaries

| Capability | Official Grok Build TUI (`grok`) | Paseo with `paseo-grok-build` |
| --- | --- | --- |
| Execution & credentials | Uses your local `grok` binary, account, API keys, and configured endpoints. | Runs the same host `grok` binary (`grok agent stdio`). Does not bundle `grok` or store credentials. |
| Models, thinking & modes | Native model catalog, per-model thinking effort, and Agent/Plan modes. | Per-model thinking options (`perModelThinkingOptions`), official Grok icon, and confirmed **Agent** / **Plan** mode selection. |
| Permissions, plans & questions | Interactive prompts in the terminal TUI. | Bridged to Paseo's native permission prompts, plan review cards, native question dialogs, and MCP elicitation flows. |
| Rewind & fork | Native rewind points inside the CLI session. | Native rewind plus the `/grok-fork` slash command to spawn a forked session with inherited history and rewind points. |
| Context & cost reporting | TUI context meter and `/context` command. | Context panel shows native window usage and cumulative USD cost (rounded to 2 decimal places in web UI); `/context` renders native counts on its own turn. |
| Session speed (`Fast`) | Configured via CLI/API endpoints. | Optional **Fast** lightning switch per session via the Linux loopback Responses adapter; off by default and preserved across model switches and session restores. |
| Composer commands & queue | Native slash commands plus TUI-only shortcuts (`/btw`, `/copy`, `/import-claude`, `/share`). | Exposes Grok ACP session commands (`compact`, `context`, `deep-research`, `workflow`, `goal`, `loop`, etc.) and respects Paseo's **Default send** (Interrupt / Steer / Queue). TUI-only commands are not composer commands; use a Paseo terminal when needed. |
| CLI version & update | Managed manually with `grok --version` and `grok update`. | Exposed in Paseo **Provider settings** (inspect version, check updates, and run Grok's own updater). |

<!-- readme:architecture -->
## Architecture

```text
Paseo → ACP / NDJSON → paseo-grok-build (launch bridge) → grok agent stdio → xAI / configured upstream
```

When the optional Linux loopback **Fast** adapter is enabled, Responses traffic from the Grok CLI passes through the local loopback adapter before reaching the configured upstream:

```text
grok agent stdio → local loopback Responses adapter (per-session tier) → configured upstream
```

Each Paseo connection launches `grok agent stdio` through a lightweight launch bridge (`server/acp-launch-bridge.ts`) that wires ACP transformers for retries, rules, usage/cost, rewind, plan review, native questions, MCP elicitation, shell tool detail, session speed, and config errors. No credentials are stored by the plugin or by the optional loopback adapter.

<!-- readme:requirements -->
## Requirements

- Node.js **22** or later and Paseo **≥ 0.18.1** with plugin support enabled.
- Official **Grok Build CLI** (`grok`) installed separately and available on the Paseo daemon's `PATH`.
- Existing Grok CLI authentication/configuration on the daemon host.
- **Optional (Fast adapter & E2E only):** Linux with Python **3.11** or later (and Playwright Chromium or `GROK_TEST_CHROMIUM` for browser E2E tests).

<!-- readme:quickstart -->
## Try it

Enable plugins on your Paseo daemon, then install `paseo-grok-build` using Paseo's plugin installer (`paseo plugin install --help`).

**From npm (recommended):**

```bash
paseo plugin install npm:paseo-grok-build@0.2.1
```

> **Legacy package note:** The previous npm package, `paseo-grok-build-cli`, remains available for existing installs. Starting with `0.2.1`, use `paseo-grok-build` for new installs. The Paseo manifest ID (`paseo-grok-build-cli`) and provider ID (`grok-build`) are unchanged.

**From GitHub (when the daemon host can reach Git):**

```bash
paseo plugin install git:tiezbro/paseo-grok-build
```

**From a local checkout or extracted tarball:**

```bash
paseo plugin install /absolute/path/to/paseo-grok-build
```

Enable the plugin if needed, then create a new session and select provider **`Grok Build`** (`grok-build`).

To reload the plugin during development or after an update, check the installation ID with `paseo plugin ls` and reload it during an idle window:

```bash
paseo plugin ls
paseo plugin reload paseo-grok-build-cli
```

Reloading the plugin while a Grok turn is running interrupts that turn.

<!-- readme:configuration -->
## Configuration

### Session commands, send behavior, and models

- **Model & thinking controls:** The plugin enables `perModelThinkingOptions`, so each model shows its own native thinking levels (Grok 4.6 and 4.7 keep their native thinking menu; Composer 2.5 has no thinking menu).
- **Session commands:** Paseo surfaces Grok ACP session commands in the composer (`compact`, `context`, `deep-research`, `workflow`, `goal`, `loop`, and others advertised by the CLI), plus the plugin's `/grok-fork` command.
- **Interrupt / Steer / Queue:** On Paseo 0.18.1, **Settings → Chat & panes → Default send** controls how messages sent during an active turn behave.
- **Provider settings:** Use Paseo's **Provider settings** to inspect the installed `grok` version, check for updates, and trigger Grok's built-in updater. Running agents keep the CLI version they started with until restarted.

<a name="session-speed"></a>

### Optional: Session speed (Fast mode)

With the optional Linux loopback Responses adapter, the **Fast** lightning toggle requests priority processing for one Grok Build session. Fast is off by default; the browser can remember the last selection for a new draft, and switching models or restoring a session preserves its speed setting. The installed Grok CLI sends its Responses request to the adapter, which keys on the native conversation ID to select the tier.

#### Side-by-side web preview

From a source checkout, pass a built web directory and a private receipt file to `scripts/start-speed-preview.py`. The three configured models must share a common Responses base URL. Each completed request records the inbound and forwarded tiers, conversation ID, reasoning effort, HTTP request ID when available, and an SSE response ID or stream digest. Stop the preview with `Ctrl-C`.

```bash
python3 scripts/start-speed-preview.py --web-dist WEB_DIST --receipt RECEIPT
```

#### Persistent Linux installation (`systemd --user`)

1. Inspect the unit generator options and generate a user unit pointing at your original upstream API base URL on an unused unprivileged loopback port:

   ```bash
   python3 scripts/speed-service.py --help
   ```

2. Enable and start that `systemd` user unit **before** routing the three configured models to its loopback port.
3. After routing the models, create the `enabled` marker file inside the private `$XDG_STATE_HOME/grok-build-speed/daily` directory (default state root `$HOME/.local/state`) and reload the plugin during an idle window:

   ```bash
   mkdir -p "${XDG_STATE_HOME:-$HOME/.local/state}/grok-build-speed/daily"
   touch "${XDG_STATE_HOME:-$HOME/.local/state}/grok-build-speed/daily/enabled"
   paseo plugin reload paseo-grok-build-cli
   ```

Other sessions stay at normal speed unless their own **Fast** switch is turned on. The adapter receives request credentials from each CLI call and forwards them without saving them; protect the local loopback listener for as long as models point to it.

#### Reverting Fast mode safely

Before retiring the adapter or switching back to a prior plugin build:

1. While the candidate plugin is still active and the target session is idle or closed (with no pending permissions), clear each saved Fast override:

   ```bash
   node scripts/reset-session-speed.mjs DAEMON_HOME AGENT_UUID PASEO_EXECUTABLE
   ```

2. Restore the original upstream endpoints in your Grok model configuration.
3. Remove the `enabled` marker file from `$XDG_STATE_HOME/grok-build-speed/daily`.
4. Restore the prior plugin if applicable and reload it during an idle window.
5. Stop the loopback adapter after traffic has returned to the original upstream endpoint.

<!-- readme:operations -->
## Operations and verification

### Known limits (accurate)

- **Opt-in provider:** Applies only to new `grok-build` sessions; does not modify other providers.
- **No bundled CLI or credentials:** Inference always uses the host Grok CLI's own configuration (account, API keys, and endpoints).
- **Not the full Grok TUI:** TUI-only commands (`/btw`, `/copy`, `/import-claude`, `/share`, etc.) are not composer session commands in Paseo; for example, `/btw` is sent as ordinary chat text rather than opening a side panel. Open a Paseo terminal with the official `grok` TUI when you need those commands.
- **Additional session directories:** `additionalDirectories` is not supported on Grok `1.0.97`; adding a second directory at session creation fails on that CLI version.
- **Missing `grok` on `PATH`:** Paseo reports provider unavailability (`Provider not available`), with detailed `grok not found` output in provider diagnostics.
- **Online / share features:** Account- and network-dependent Grok features vary by Grok version and are not exhaustively verified through Paseo UI.
- **Context & cost rounding:** The context panel displays the native session window and cumulative cost when Grok supplies a positive amount (rounded to two decimal places in the web UI).

### Related documents

- [Plugin overview](./OVERVIEW.md)
- [Release changelog](./CHANGELOG.md)

<!-- readme:development -->
## Development

From the repository root, install dependencies, run public documentation checks, validate types and unit tests, and build the verified npm tarball:

```bash
npm ci
python3 scripts/check-public-docs.py
npm run validate
bash scripts/pack-plugin.sh
```

To run the browser session-speed regression against a local synthetic Responses server (requires Playwright Chromium or `GROK_TEST_CHROMIUM`, the `grok` and `paseo` CLIs, and Python 3.11+):

```bash
MAACS_WEB_DIST=WEB_DIST npm run e2e:spec -- e2e/browser/session-speed.spec.mjs
```

<!-- readme:license -->
## License

[Apache-2.0](./LICENSE). Not affiliated with xAI or Paseo.
