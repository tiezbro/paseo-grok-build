# Grok Build

Runs the official Grok Build CLI on the Paseo daemon host and connects Paseo to its native ACP server (`grok agent stdio`). Sessions, tools, and replies are Grok’s own.

**Package:** `paseo-grok-build-cli` **0.1.0** · **Repo:** [tiezbro/paseo-grok-build](https://github.com/tiezbro/paseo-grok-build) · **Needs:** Paseo ≥ 0.18.1, `grok` on daemon `PATH`

**Install (official CLI):**

```bash
paseo plugin install /absolute/path/to/paseo-grok-build-cli
# or: paseo plugin install git:tiezbro/paseo-grok-build
```

Pick provider **Grok Build** when creating a session. Native rewind and `/grok-fork` use Grok’s rewind points. The plugin does not bundle Grok, hold credentials, or download models.
