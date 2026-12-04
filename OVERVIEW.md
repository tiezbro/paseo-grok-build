# Grok Build

Runs the official Grok Build CLI on the Paseo daemon host and connects Paseo to its native ACP server (`grok agent stdio`). Sessions, tools, and replies are Grok’s own.

**Package:** `paseo-grok-build-cli` **0.2.0** · **Repo:** [tiezbro/paseo-grok-build](https://github.com/tiezbro/paseo-grok-build) · **Minimum Paseo:** ≥ 0.18.1 (validated on **0.18.1**) · **`grok` on daemon `PATH`**

**Install:**

```bash
paseo plugin install npm:paseo-grok-build-cli@0.2.0
```

```bash
paseo plugin install git:tiezbro/paseo-grok-build
```

```bash
paseo plugin install /absolute/path/to/paseo-grok-build-cli
```

Pick provider **Grok Build** when creating a session. Native rewind and `/grok-fork` use Grok’s rewind points. The plugin does not bundle Grok or hold credentials; inference uses whatever models and API endpoints the Grok CLI is already configured to use.
