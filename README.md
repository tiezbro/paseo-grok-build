# paseo-grok-build-cli

An independent Paseo plugin project for the official [Grok Build CLI](https://docs.x.ai/build/overview). The goal is to make Grok Build's native features usable in Paseo and verify each one against the same version of the original CLI.

Grok Build remains the executor. The plugin connects to `grok agent stdio` using ACP; connections from Grok Build to model endpoints are verified separately using Responses. We plan to ship one npm package that Paseo can install and update. Users install Grok Build separately on the Paseo daemon host.

**Status: design and acceptance planning.** There is no installable plugin release yet. The new provider is planned as an opt-in for new sessions. The first checks cover retries, failure, cancellation and per-turn usage, followed by Plan and native questions. The [acceptance inventory](docs/design/research/grok-1.0.92-capability-acceptance.md) covers the wider CLI surface.

- [Design decisions / 中文方案](docs/design/SCHEME.md)
- [Research and prototype / 调研与原型](docs/design/README.md)
- [GitHub CI and release process / 构建与发布](docs/operations/publishing.md)

[Apache License 2.0](LICENSE). This independent project is not affiliated with xAI or Paseo.
