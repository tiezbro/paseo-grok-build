# paseo-grok-build

[![License](https://img.shields.io/badge/license-Apache%202.0-blue?style=flat-square)](./LICENSE)
[![Version](https://img.shields.io/github/v/release/tiezbro/paseo-grok-build?label=version&style=flat-square)](https://github.com/tiezbro/paseo-grok-build/releases/latest)
[![npm](https://img.shields.io/npm/v/paseo-grok-build?style=flat-square)](https://www.npmjs.com/package/paseo-grok-build)
[![Node](https://img.shields.io/badge/node-%3E%3D22-brightgreen?style=flat-square)](./package.json)
[![Paseo](https://img.shields.io/badge/Paseo-%3E%3D0.18.1-2ea44f?style=flat-square)](./paseo-plugin.json)
[![ACP](https://img.shields.io/badge/ACP-grok%20agent%20stdio-8A2BE2?style=flat-square)](https://docs.x.ai/build/overview)

[English](./README.md) | [中文](./README.zh-CN.md) | [Changelog](./CHANGELOG.md)

`paseo-grok-build` is an independent Paseo provider plugin that brings the official [Grok Build CLI](https://docs.x.ai/build/overview)'s native `_x.ai/*` ACP capabilities into Paseo with no changes to Paseo itself. While Paseo's built-in **Grok** preset connects `grok agent stdio` through generic ACP, `paseo-grok-build` adds dedicated Grok Build adapters for plan review, interactive questions, MCP elicitation, native rewind and `/grok-fork`, per-model thinking options, `/context` and cumulative USD cost reporting, retry visibility, shell tool details, CLI update controls, and an optional per-session **Fast** toggle. The [latest stable release (`0.2.1`)](https://github.com/tiezbro/paseo-grok-build/releases/tag/v0.2.1) declares Paseo **≥ 0.18.1**, with runtime integration evidence from `0.2.0` on Paseo **0.18.1** and official Grok Build **1.0.100**.

<!-- readme:positioning -->
<a name="purpose"></a>

## How it fits into Paseo

Select **Grok Build** (`grok-build`) in Paseo to launch `grok agent stdio` through `paseo-grok-build`. It works alongside Paseo's built-in **Grok** catalog entry (`grok`) without conflict and is strictly opt-in for new sessions.

The official Grok Build CLI remains the executor and owns authentication, model configuration, API endpoints, tools, retries, and native session history. `paseo-grok-build` sits between Paseo and `grok agent stdio` to bridge Grok's official `_x.ai/*` protocol extensions and CLI-specific payloads into Paseo's native UI. This project is community-maintained and does not bundle or ship the Grok binary.

![Grok Build composer in Paseo showing model, thinking level, Agent mode, active Fast toggle, and context window popover](./docs/images/paseo-grok-build-composer.png)

<!-- readme:value -->
## Why use paseo-grok-build?

Paseo `0.18.1` includes a built-in **Grok** preset (`id: "grok"`, `command: ["grok", "agent", "stdio"]`) in its ACP provider catalog, but it runs through Paseo's generic ACP client with no dedicated Grok Build adapter. Because official Grok Build exposes many of its core coding-agent features through Grok-specific `_x.ai/*` ACP extensions, custom tool/error shapes, and per-model thinking discovery, generic ACP leaves those official capabilities unbridged or degraded.

`paseo-grok-build` is built specifically to close that gap while keeping the official `grok` binary and your existing CLI setup untouched.

What stands out in daily use:

- Bridges Grok's official `_x.ai/*` workflows natively into Paseo: **plan review** (Approve / Reject with feedback / Abandon), **interactive question cards**, **MCP form/URL elicitation**, and **native rewind** (`conversation` / `files` / `both` with conflict preview) plus **`/grok-fork`**.
- Probes **per-model thinking levels** (`perModelThinkingOptions`), preserves confirmed **Agent / Plan / Ask** modes, and surfaces real Grok rejection reasons instead of generic `Invalid params` errors.
- Reads native `_x.ai/session/info` and `_x.ai/session/update` telemetry to show the **real context window**, **cumulative USD cost**, clean turn-scoped **`/context`** breakdowns, live **retry/rate-limit** rows, and structured **shell exit/truncation** details.
- Integrates `grok --version` and `grok update` into Paseo **Provider settings**, reports real redacted startup `stderr` before ACP initialize, and offers an optional per-session **Fast** lightning toggle (see [Session speed](#session-speed)).

### Capability comparison

#### Comparison baseline

- **Built-in Grok:** [Paseo `0.18.1`](https://github.com/getpaseo/paseo/releases/tag/v0.18.1) built-in ACP catalog entry `grok` (`command: ["grok", "agent", "stdio"]` through Paseo's generic ACP client).
- **Grok Build (`paseo-grok-build`):** the same Paseo `0.18.1` + [`paseo-grok-build` `0.2.1`](https://github.com/tiezbro/paseo-grok-build/releases/tag/v0.2.1) + official Grok Build CLI `1.0.100`.

The comparison below is based on the released code, plugin contracts, and linked tests for both sides; it compares how each adapts the same official Grok Build CLI (`grok agent stdio`) inside Paseo.

| Official Grok capability | Paseo built-in Grok (generic ACP) | Grok Build (`paseo-grok-build`) |
| --- | --- | --- |
| Provider architecture & coexistence | Built-in ACP catalog preset (`grok`) using Paseo's generic ACP client; no dedicated Grok adapter or `_x.ai/*` bridge in `packages/server/src/server/agent/providers/`. | Dedicated opt-in plugin (`grok-build`) with an ACP launch bridge and 9 Grok-specific transformers; coexists with built-in `grok` with no changes to Paseo core. |
| Per-model thinking levels (`reasoning_effort`) | Generic ACP does not enable `perModelThinkingOptions`; Grok only advertises thinking levels for the currently active model, so per-model menus are not discovered across models. | Enables `acpOptions.perModelThinkingOptions: true` so each model exposes its own native thinking levels (Grok 4.6/4.7 keep their thinking menus; Composer 2.5 has no thinking menu). |
| Plan mode & plan review (`_x.ai/exit_plan_mode`) | Generic ACP does not handle Grok's `_x.ai/exit_plan_mode` vendor RPC and relies on generic ACP mode updates. | Bridges `_x.ai/exit_plan_mode` into Paseo's native plan review flow (Approve / Reject with feedback / Abandon), exposes **Agent / Plan / Ask** modes, and preserves confirmed mode selection even when the CLI omits a second notification. |
| Interactive user questions (`_x.ai/ask_user_question`) | Generic ACP does not handle `_x.ai/ask_user_question` vendor requests. | Bridges `_x.ai/ask_user_question` into Paseo's native question cards (single-select, multi-select, free-text, and cancel/skip), isolated per session. |
| MCP elicitation (`_x.ai/mcp/elicit`) | Generic ACP does not bridge Grok's `_x.ai/mcp/elicit` or `_x.ai/mcp/elicit_complete` flows. | Bridges both **form** (typed schema fields: string, number, integer, boolean, enum, multi-enum) and **URL** MCP elicitation flows into Paseo prompts. |
| Native rewind & fork (`_x.ai/rewind/*`, `_x.ai/session/fork`) | Generic ACP does not wire Grok's `_x.ai/rewind/points`, `_x.ai/rewind/execute`, or `_x.ai/session/fork`. | Wires native rewind (`conversation`, `files`, and `both`) with conflict preflight preview and explicit overwrite confirmation, plus the `/grok-fork` slash command to inherit Grok's native history and rewind points. |
| Context window, USD cost & `/context` (`_x.ai/session/info`) | Generic ACP does not query `_x.ai/session/info` or decode Grok's native USD-tick session cost. | Queries `_x.ai/session/info` and tracks `_x.ai/session/update` to populate the native context meter, cumulative USD cost (rounded to 2 decimal places in web UI), per-turn token/cache metrics, effective agent profile notices, and turn-scoped `/context` readings in chat. |
| Retry & rate-limit visibility (`_x.ai/session_notification`) | Generic ACP ignores Grok's vendor retry notifications. | Projects retry episodes into a live timeline row showing attempt count, reason, rate-limit exhaustion, or recovery without losing the turn context. |
| Shell tool detail (`Bash` output shape) | Generic ACP renders generic tool cards without parsing Grok's `Bash` output payload. | Parses Grok's `Bash` output into structured shell details: command, output, exit code (including nonzero exits with no output), timeout/signal reasons, and full-output path when truncated. |
| Model & thinking error reporting | Generic ACP drops Grok's ACP error `data` field when a model or thinking selection is rejected, leaving only `"Invalid params"`. | Preserves and surfaces Grok's real rejection reason from `error.data`. |
| Workspace system rules (`metadata.rules`) | Generic ACP does not map Paseo's per-agent `systemPrompt` into Grok's session-open `metadata.rules`. | Forwards Paseo's `systemPrompt` as native `metadata.rules` when opening a new session (and avoids resending on resumed sessions). |
| Per-session speed (`Fast` lightning button) | Not available in Paseo's generic ACP preset. | Provides an optional per-session **Fast** lightning toggle backed by the Linux loopback Responses adapter; off by default, preserved across model switches and session restores, with clean rollback. |
| CLI version, updates & startup diagnostics | Catalog preset provides only a static install link and launch command; no `grok update` workflow in Provider settings. | Implements Paseo's `ProviderInstallation` contract (`grok --version`, `grok update --check`, `grok update`) in **Provider settings**, and surfaces real redacted `stderr` if `grok` exits before ACP initialize completes. |
| Shared CLI / ACP boundaries | Official TUI-only shortcuts (`/btw`, `/copy`, `/import-claude`, `/share`) are not ACP composer commands; `additionalDirectories` fails on Grok `1.0.97`. | Same official CLI/ACP boundary—use a Paseo terminal with the official `grok` TUI when you need TUI-only commands. |

Sources: [Paseo ACP provider catalog (`grok` entry)](https://github.com/getpaseo/paseo/blob/v0.18.1/packages/app/src/data/acp-provider-catalog.ts#L236-L244), [Paseo generic ACP client](https://github.com/getpaseo/paseo/blob/v0.18.1/packages/server/src/server/agent/providers/generic-acp-agent.ts), [Paseo ACP plugin SDK (`perModelThinkingOptions`)](https://github.com/getpaseo/paseo/blob/v0.18.1/packages/plugin/src/server/acp-internal/connection.ts#L877), [Paseo provider plugin docs](https://github.com/getpaseo/paseo/blob/v0.18.1/public-docs/plugins/providers.md), and `paseo-grok-build` `0.2.1` modules ([`provider.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/provider.ts), [`acp-launch-bridge.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/acp-launch-bridge.ts), [`plan-bridge.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/plan-bridge.ts), [`questions.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/questions.ts), [`mcp.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/mcp.ts), [`rewind.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/rewind.ts), [`usage.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/usage.ts), [`retry.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/retry.ts), [`tool-detail.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/tool-detail.ts), [`config-errors.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/config-errors.ts), [`session-speed.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/session-speed.ts), and [`installation.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/installation.ts)).

<!-- readme:architecture -->
## Architecture

```text
Paseo → ACP / NDJSON → paseo-grok-build (launch bridge) → grok agent stdio → xAI / configured upstream
```

When the optional Linux loopback **Fast** adapter is enabled, Responses traffic from the Grok CLI passes through the local loopback adapter before reaching the configured upstream:

```text
grok agent stdio → local loopback Responses adapter (per-session tier) → configured upstream
```

Each Paseo connection launches `grok agent stdio` through a lightweight launch bridge (`server/acp-launch-bridge.ts`) that intercepts Grok's `_x.ai/*` vendor requests and wires ACP transformers for retries, rules, usage/cost, rewind, plan review, native questions, MCP elicitation, shell tool detail, session speed, and config errors. No credentials are stored by the plugin or by the optional loopback adapter.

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

- **Opt-in provider:** Applies only to new `grok-build` sessions; does not modify Paseo's built-in `grok` preset or other providers.
- **No bundled CLI or credentials:** Inference always uses the host Grok CLI's own configuration (account, API keys, and endpoints—including custom or third-party routes where Grok supports them).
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
