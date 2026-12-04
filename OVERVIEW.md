Grok Build connects Paseo to the official [Grok Build CLI](https://docs.x.ai/build/overview) over its native ACP stdio server (`grok agent stdio`). It registers an independent **Grok Build** (`grok-build`) provider so Paseo users can use the official Grok CLI's full feature set instead of the limited generic ACP fallback.

Instead of replacing Grok's runtime, the plugin spawns the `grok` binary already installed on the Paseo daemon host and translates Grok's native ACP extensions (`_x.ai/*`) into Paseo's composer, timeline, usage, and session interfaces. Sessions, models, tools, and inference remain under the official Grok CLI.

## Setup

Install and authenticate the official `grok` CLI on the Paseo daemon host so `grok` is available on `PATH` (or set `GROK_BIN` in the daemon environment if installed in a custom location). After enabling the plugin, select **Grok Build** (`grok-build`) when creating a session in Paseo.

## Capabilities compared to generic Grok ACP

- **Composer controls:** exposes the live Grok model catalog, per-model reasoning effort levels, and native permission modes directly in Paseo's composer.
- **Usage and cost reporting:** decodes `_x.ai/session/update` payloads to show real context-window consumption, input/output/cached token counts, and cumulative USD cost, alongside `/context` inspection.
- **Interactive approvals and prompts:** bridges `_x.ai/ask_user_question`, `_x.ai/exit_plan_mode`, and MCP elicitation requests into Paseo's native question, plan-review, and approval flows so sessions do not stall in plan mode or drop interactive prompts.
- **Session history, rewind, and branching:** supports importing local Grok CLI sessions, native checkpoint rewind, and `/grok-fork` session branching with preserved rewind points.
- **Optional per-session Fast toggle:** includes an opt-in local loopback Responses adapter (`scripts/speed-service.py`) that routes only sessions with **Fast** enabled to the priority service tier while keeping other sessions on standard speed. It is disabled by default unless explicitly configured on the daemon host.

## Data access, permissions, and limits

- The plugin executes the local `grok` binary on the Paseo daemon host and reads local Grok CLI session and configuration state needed for model discovery, history import, rewind, and usage reporting.
- It does not bundle the `grok` binary, store API keys, or send credentials to third-party servers. Inference uses whichever xAI account, API keys, or custom endpoints the host's Grok CLI is already configured with.
- When the optional local Fast adapter is enabled, it listens on loopback (`127.0.0.1`), forwards request credentials supplied by each CLI call without persisting them, and only rewrites the service tier for sessions opted into Fast mode.
- Reloading the plugin while a Grok turn is active interrupts that turn.
