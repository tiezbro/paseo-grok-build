# paseo-grok-build-cli

An independent Paseo plugin project for the official Grok Build CLI. The goal is to make Grok Build's native features usable from Paseo, with each capability checked against the same version of the original CLI.

The plugin will run the official CLI installed on the Paseo daemon host. Grok Build will remain responsible for execution. The plugin will adapt its session, tool, permission, mode, and status messages to Paseo and will be distributed as one npm package managed by Paseo. The package will not ship the official Grok executable or any account configuration.

The first integration will be an opt-in provider for new sessions. Existing Grok sessions and default routes will stay on their current provider during the trial. Restore, cancellation, and rollback are acceptance checks, along with installation and upgrades on an unmodified Paseo release.

Project status: repository initialized; no implementation, public repository, or npm release yet.
