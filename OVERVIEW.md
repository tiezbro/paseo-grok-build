# Grok Build

Runs the official Grok Build CLI on the Paseo daemon host and connects Paseo to its native ACP server: `grok agent stdio`. Grok Build remains the executor, so sessions, tools and replies are the CLI's own.

Install Grok Build separately on the daemon machine and make sure `grok` is on the daemon's `PATH`. Paseo then offers a `Grok Build` provider for new sessions.

The plugin contains adapter code only. It does not bundle, download or update the Grok binary, and it reads no credentials. Paseo's three rewind scopes use Grok's native rewind points, and `/grok-fork` opens a new session that inherits the current session's native history and rewind points.
