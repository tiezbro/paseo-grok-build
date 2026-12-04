# Grok Build

Runs the official [Grok Build CLI](https://docs.x.ai/build/overview) on the Paseo daemon host and connects Paseo to its native ACP server (`grok agent stdio`). Sessions, tools, models, and replies remain Grok's own.

**Package:** `paseo-grok-build` **0.2.1** · **Repository:** [tiezbro/paseo-grok-build](https://github.com/tiezbro/paseo-grok-build) · **Minimum Paseo:** ≥ 0.18.1 (validated on **0.18.1**) · **Requirement:** `grok` on daemon `PATH`

**Install:**

```bash
paseo plugin install npm:paseo-grok-build@0.2.1
```

```bash
paseo plugin install git:tiezbro/paseo-grok-build
```

```bash
paseo plugin install /absolute/path/to/paseo-grok-build
```

Select provider **Grok Build** (`grok-build`) when creating a session. Native rewind, `/grok-fork`, `/context`, plan review, MCP elicitation, cumulative USD cost reporting, and the optional per-session **Fast** toggle are wired to Grok's native ACP session. The plugin does not bundle the Grok binary or hold credentials; inference uses whatever account, API keys, and endpoints the Grok CLI is already configured to use.
