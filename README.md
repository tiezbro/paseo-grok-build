# paseo-grok-build-cli

An independent Paseo plugin for the official [Grok Build CLI](https://docs.x.ai/build/overview). The goal is to make Grok Build's native features usable in Paseo and verify each one against the same version of the original CLI.

Grok Build remains the executor. The plugin connects to `grok agent stdio` using ACP; connections from Grok Build to model endpoints are verified separately using Responses. We plan to ship one npm package that Paseo can install and update. Users install Grok Build separately on the Paseo daemon host.

**Status: implementation.** The plugin registers a `Grok Build` provider (`grok-build`) that launches `grok agent stdio`. There is no npm release yet. The first ticket is verified against Paseo 0.18.1 and Grok Build 1.0.97; the remaining native capabilities follow in later tickets.

The provider is opt-in for new sessions. It needs Paseo 0.18.1 or newer and the official `grok` executable on the daemon's `PATH`.

```bash
paseo plugin install /absolute/path/to/paseo-grok-build-cli
```

Then choose `Grok Build` when creating a session. For development, edit the plugin source and run `paseo plugin reload paseo-grok-build-cli`.

- [Design decisions / 中文方案](docs/design/SCHEME.md)
- [Research and prototype / 调研与原型](docs/design/README.md)
- [GitHub CI and release process / 构建与发布](docs/operations/publishing.md)

[Apache License 2.0](LICENSE). This independent project is not affiliated with xAI or Paseo.
