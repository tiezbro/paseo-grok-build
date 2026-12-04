# paseo-grok-build

Independent Paseo plugin for the official [Grok Build CLI](https://docs.x.ai/build/overview). Grok Build stays the executor; this package connects Paseo to `grok agent stdio` over ACP on the daemon host.

- **npm package name:** `paseo-grok-build` (version **0.2.1**)
- **Repository:** [github.com/tiezbro/paseo-grok-build](https://github.com/tiezbro/paseo-grok-build)
- **Declared minimum:** Paseo **≥ 0.18.1** (`paseo-plugin.json`); **runtime integration evidence from v0.2.0 is on Paseo 0.18.1** with official Grok Build **1.0.100** on the daemon host (newer Paseo versions are not exhaustively re-tested here).
- **Requirements:** `grok` on the daemon `PATH` (install Grok Build separately; the plugin does not ship or update the binary).

## Session speed

With the optional Linux loopback adapter, the **Fast** lightning button requests priority processing for one Grok Build session. Fast is off by default. The browser can remember the last selection for a new draft. The installed Grok CLI sends its Responses request to the adapter, which uses the native conversation ID to select the tier. Grok 4.6 and 4.7 keep their native thinking menu. Composer 2.5 has no thinking menu.

To run a side-by-side web preview from a checkout, pass the built web directory and a private receipt file to `python3 scripts/start-speed-preview.py --web-dist WEB_DIST --receipt RECEIPT`. The three configured models must use a common Responses base URL. Each completed request records the inbound and forwarded tiers, conversation ID, reasoning effort, HTTP request ID when available, and an SSE response ID or stream digest. Stop the preview with Ctrl-C.

For a persistent install, `scripts/speed-service.py --help` describes how to generate a systemd user unit targeting the original upstream. Enable and start that unit before the configuration owner routes the three models to its loopback port. After routing, create `enabled` in the private `$XDG_STATE_HOME/grok-build-speed/daily` directory (default state root `$HOME/.local/state`) and reload this plugin during an idle window. Other sessions keep normal speed unless their own Fast switch is on. The adapter receives credentials from each CLI request. Protect the local listener throughout the time the models point to it.

Before reverting, clear each saved Fast override while the candidate is still active with `node scripts/reset-session-speed.mjs DAEMON_HOME AGENT_UUID PASEO_EXECUTABLE`. Restore the original model endpoints, remove the enable marker, restore the prior plugin and reload it. Stop the adapter after traffic has returned to the original endpoint. Reloading the plugin while a Grok turn is running interrupts that turn.

The browser regression runs against a local synthetic Responses server using `MAACS_WEB_DIST=WEB_DIST npm run e2e:spec -- e2e/browser/session-speed.spec.mjs`. Install Playwright Chromium or set `GROK_TEST_CHROMIUM` to an installed Chromium executable. The test requires the Grok and Paseo CLIs and Python 3.11 or later.

## Install

Use Paseo’s plugin installer (`paseo plugin install --help`).

**From npm:**

```bash
paseo plugin install npm:paseo-grok-build@0.2.1
```

The previous npm package, `paseo-grok-build-cli`, remains available for existing installs. Starting with 0.2.1, use `paseo-grok-build` for new installs. The Paseo manifest ID and provider ID are unchanged.

From this GitHub repository (when the daemon can reach Git):

```bash
paseo plugin install git:tiezbro/paseo-grok-build
```

From a checkout or extracted package directory:

```bash
paseo plugin install /absolute/path/to/paseo-grok-build
```

After install, enable the plugin if needed, then create a session with provider **`Grok Build`** (`grok-build`).

For a development reload, use the installation ID shown by `paseo plugin ls`. For example, on an npm install:

```bash
paseo plugin reload paseo-grok-build-cli
```

## Supported in Paseo (this plugin)

Native ACP flows exercised on the integration branch include: session lifecycle, permissions, plan review, native questions, MCP elicitation, rewind/fork (including `/grok-fork`), tool detail for shell output, usage/context, retries, model/mode errors, rules, installation inspect/update via Provider settings, and startup failure reporting with real stderr before ACP initialize completes.

## Limits (accurate)

- **Opt-in provider** for new sessions only; does not change other providers.
- **No bundled Grok binary** or credentials in this package. Model calls use the **Grok CLI’s own configuration** (account, API keys, and endpoints you already set up in Grok Build—including third-party or custom API routes where Grok supports them). When Fast is enabled through the local adapter, it forwards the request to the configured upstream. The adapter does not save credentials.
- Paseo chat is **not** the full Grok TUI: e.g. `/btw` is ordinary chat text, not a native side panel; use a Paseo terminal with the official TUI when you need those commands.
- **Session second directory** (`additionalDirectories`) is not supported on Grok 1.0.97; adding a directory at session creation fails on current Grok.
- **Missing `grok` on PATH** is reported by Paseo provider availability (`Provider not available`); detailed `grok not found` text is in provider diagnostics.
- **Share / online-only** Grok features depend on account, network, and Grok version; not all are verified through Paseo UI.

The context meter shows the native session window and displays cumulative cost when Grok supplies a positive amount. The web panel rounds dollars to two decimal places.

## Session commands, queue, and side questions

Paseo surfaces Grok ACP session commands in the composer (`compact`, `context`, `deep-research`, `workflow`, `goal`, `loop`, and others exposed by the CLI). On Paseo 0.18.1, **Settings → Chat & panes → Default send** controls Interrupt / Steer / Queue while a turn runs.

Official TUI-only commands (`/btw`, `/copy`, `/import-claude`, `/share`, …) are not composer session commands in Paseo.

[Apache License 2.0](LICENSE). Not affiliated with xAI or Paseo.
