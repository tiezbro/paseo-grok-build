# Changelog

All notable changes to `paseo-grok-build` are recorded here.

## 0.2.2 - 2026-12-04

### Added

- Add `npm-shrinkwrap.json` to lock runtime dependencies (`zod`) for reviewed npm installation in the Paseo plugin registry (`paseo.sh/plugins`).
- Add PNG manifest icon (`docs/images/paseo-grok-build-icon.png`), card preview media (`docs/images/paseo-grok-build-composer.png`), Chinese manifest translations, and `OVERVIEW.zh-CN.md` to the published package.

### Changed

- Rewrite `OVERVIEW.md` and align `package.json` and `paseo-plugin.json` descriptions with Paseo's official plugin listing guidelines.

### Upgrade

- Install with `paseo plugin install npm:paseo-grok-build@0.2.2`.

## 0.2.1 - 2026-12-04

### Changed

- Rename the npm package and Paseo plugin manifest ID to `paseo-grok-build` (retiring the temporary `paseo-grok-build-cli` package name). The provider ID (`grok-build`) is unchanged.
- Polish bilingual documentation (`README.md` and `README.zh-CN.md`), repository metadata, and the capability comparison against Paseo's built-in generic Grok ACP preset.

### Upgrade

- Install with `paseo plugin install npm:paseo-grok-build@0.2.1`. Existing Grok CLI settings and sessions require no migration.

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
