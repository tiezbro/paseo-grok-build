# paseo-grok-build-cli

Independent Paseo plugin for the official [Grok Build CLI](https://docs.x.ai/build/overview). Grok Build stays the executor; this package connects Paseo to `grok agent stdio` over ACP on the daemon host.

- **npm package name:** `paseo-grok-build-cli` (version **0.1.0**)
- **Repository:** [github.com/tiezbro/paseo-grok-build](https://github.com/tiezbro/paseo-grok-build)
- **Declared minimum:** Paseo **≥ 0.18.1** (`paseo-plugin.json`); **integration evidence in this release is on Paseo 0.18.1** with official Grok Build **1.0.97** on the daemon host (newer Paseo versions are not exhaustively re-tested here).
- **Requirements:** `grok` on the daemon `PATH` (install Grok Build separately; the plugin does not ship or update the binary).

## Install

Use Paseo’s plugin installer (`paseo plugin install --help`).

**From npm (after publish):**

```bash
paseo plugin install npm:paseo-grok-build-cli@0.1.0
```

From this GitHub repository (when the daemon can reach Git):

```bash
paseo plugin install git:tiezbro/paseo-grok-build
```

From a checkout or extracted package directory:

```bash
paseo plugin install /absolute/path/to/paseo-grok-build-cli
```

After install, enable the plugin if needed, then create a session with provider **`Grok Build`** (`grok-build`).

Development on an existing install:

```bash
paseo plugin reload paseo-grok-build-cli
```

## Supported in Paseo (this plugin)

Native ACP flows exercised on the integration branch include: session lifecycle, permissions, plan review, native questions, MCP elicitation, rewind/fork (including `/grok-fork`), tool detail for shell output, usage/context, retries, model/mode errors, rules, installation inspect/update via Provider settings, and startup failure reporting with real stderr before ACP initialize completes.

## Limits (accurate)

- **Opt-in provider** for new sessions only; does not change other providers.
- **No bundled Grok binary** or credentials in this package. Model calls use the **Grok CLI’s own configuration** (account, API keys, and endpoints you already set up in Grok Build—including third-party or custom API routes where Grok supports them). This plugin does not route or store those credentials.
- Paseo chat is **not** the full Grok TUI: e.g. `/btw` is ordinary chat text, not a native side panel; use a Paseo terminal with the official TUI when you need those commands.
- **Session second directory** (`additionalDirectories`) is not supported on Grok 1.0.97; adding a directory at session creation fails on current Grok.
- **Missing `grok` on PATH** is reported by Paseo provider availability (`Provider not available`); detailed `grok not found` text is in provider diagnostics.
- **Share / online-only** Grok features depend on account, network, and Grok version; not all are verified through Paseo UI.

## Session commands, queue, and side questions

Paseo surfaces Grok ACP session commands in the composer (`compact`, `context`, `deep-research`, `workflow`, `goal`, `loop`, and others exposed by the CLI). On Paseo 0.18.1, **Settings → Chat & panes → Default send** controls Interrupt / Steer / Queue while a turn runs.

Official TUI-only commands (`/btw`, `/copy`, `/import-claude`, `/share`, …) are not composer session commands in Paseo.

[Apache License 2.0](LICENSE). Not affiliated with xAI or Paseo.
