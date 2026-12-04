# Changelog

All notable changes to `paseo-grok-build` are recorded here.

## 0.2.1 - 2026-12-04

### Changed

- Publish the plugin on npm under the shorter package name `paseo-grok-build`. Existing installations using `paseo-grok-build-cli` keep their Paseo plugin identity (`paseo-grok-build-cli`) and provider ID (`grok-build`), and the previous npm package remains available.

### Upgrade

- For new installations, run `paseo plugin install npm:paseo-grok-build@0.2.1`. No configuration migration is required for existing sessions.

## 0.2.0 - 2026-12-03

### Added

- Add the **Fast** lightning toggle to request priority processing for one Grok Build session through the optional Linux loopback Responses adapter. Switching models and restoring a session preserve the per-session speed selection.
- Report native `/context` breakdowns (system prompt, messages, tools, and free space) on their own turn in chat.
- Publish cumulative session cost reported by Grok in native USD ticks to Paseo's context panel (rounded to two decimal places in the web UI using the host's currency formatting).
- Display the official Grok mark in Paseo's provider picker.

### Fixed

- Preserve the confirmed **Agent** or **Plan** mode selection when the Grok CLI acknowledges the mode change without sending a second notification.

## 0.1.0 - 2026-12-02

### Added

- Initial Paseo provider plugin (`grok-build`) connecting Paseo to the official Grok Build CLI (`grok agent stdio`) over native ACP.
- Support for session lifecycle, permissions, plan review, native questions, MCP elicitation, native rewind and `/grok-fork`, shell tool output detail, context/usage tracking, retries, model/mode error surfacing, workspace rules, provider CLI inspect/update in Provider settings, and startup stderr failure reporting.
