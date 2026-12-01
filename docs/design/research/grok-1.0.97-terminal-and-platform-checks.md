# Grok 1.0.97 terminal and platform checks

Checks run against Grok Build `1.0.97 (945b2101f8a1)` and Paseo CLI `0.18.1`. The binary SHA-256 was `35a69ef3d4d480e5c4cae199fe07c39eaa9610cf7a6b5227d77a22f4a2b50270`. Every case used a temporary Grok home, a temporary Paseo home, a daemon-served official Paseo web UI on a kernel-assigned loopback port, and a local model stub (`acp-probe`). No online model, external account, daily daemon, daily configuration, or host permission change was used. The real-client checks ran in the official daemon-served web UI in headless Chromium; no desktop or mobile client was available on the test host.

The bare-PTY baseline used the same Grok binary in a pseudo-terminal. It does not answer the Kitty keyboard or cursor-position probes, so its results are a terminal-capability baseline, not the Paseo page.

## Terminal operations

| Item | Official Grok TUI in a bare PTY | Real Paseo web UI terminal |
| --- | --- | --- |
| Welcome and exit | Welcome screen with Resume / New worktree / Changelog / Quit; `/quit` exits. | Same TUI; `/quit` returns to the shell. |
| Docs, tutorial, release notes, settings | `/docs` opens the built-in guides; `/tutorial` opens 9 topics; `/settings` opens the settings modal. `/release-notes` did not open in this PTY sample. | `/docs`, `/tutorial`, `/release-notes`, and `/settings` all opened. |
| Search, jump, history | `/find` opens transcript search; `/jump` reports `Nothing to jump to yet` without a completed turn; `/timeline` toggles the timeline; `/history` opens prompt history. | `/find`, `/history`, and `/jump` matched; `/timeline` was verified in the official TUI only. |
| Input editing and external editor | `/multiline`, `/vim-mode`, and `/edit-prompt` work; `$EDITOR` inserted a two-line marker into the draft. | `Shift+Enter` inserts a newline in multiline mode; `/edit-prompt` inserted the same marker; vim mode toggles to `all`. |
| Keyboard, mouse, clipboard | Doctor reports clipboard delivery unavailable and a newline fallback. | Text paste worked via `Ctrl+V`, `Ctrl+Shift+V`, and `Shift+Insert`; OSC 52 wrote to the browser clipboard; mouse wheel scrolled the viewport; doctor reports OSC 52 supported and clipboard status confirmed. Mouse drag selection was not produced by the automation; programmatic select-all worked. Image paste was not tested. |
| Theme | `/theme` alone cycles to the next theme and saves it. | Same cycle and persistence. |
| Density | `/density` lists exactly Detailed, Diff focus, Balanced, Grouped, and Compact (active); arrow selection saves `detailed`. | Same five levels and persistence. |
| Timestamps | `/timestamps minimal` saves `minimal`. | Same. |
| Status line | Built-in row and a command-script row both rendered. | The command-script row rendered in the page. |
| Fullscreen and minimal | `/minimal` failed: `inline viewport probe failed: The cursor position could not be read within a normal duration`. | `/minimal` and `/fullscreen` both switched in place. The page terminal supplies the cursor/Kitty capability the bare PTY lacks. |
| Vim | `/vim-mode` toggles and saves `[keys] vim`. | Same. |
| OSC 52 and `wrap` | `grok wrap echo PGB25-WRAP` printed the text. | OSC 52 reached the browser clipboard; `wrap` also ran in the page. No SSH or container target was tested. |
| Accessibility | Doctor has no accessibility check. | The page terminal has `screenReaderMode=false`, no xterm accessibility nodes, and no role or aria label on the terminal; only the input textarea is labelled. This is a real gap. |

## Platform settings

| Setting | Isolated result |
| --- | --- |
| Voice | `/voice` reports no microphone recorder on `PATH` in both the official TUI and the page. The host has no audio capture; no external speech service was used. |
| Proxy / TLS | A self-signed local HTTPS endpoint failed with `UnknownIssuer` without `GROK_EXTRA_CA_BUNDLE` and listed the stub model with it. `HTTPS_PROXY` produced `CONNECT` requests in a local proxy log. |
| Update channel | `[cli] channel = "alpha"` is reported by `grok inspect` as `alpha/config`; `GROK_UPDATE_CHANNEL=stable` overrides it as `stable/environment`. Actual update check and install were not run. |
| LSP | `lsp_tools = true` alone did not add the tool. With a configured dummy `~/.grok/lsp.json`, inspect listed the server and the model request included `lsp`. Real diagnostics were not tested. |
| Compatibility scan | Disabling the Cursor and Claude surfaces produced 12 disabled cells in inspect. `CLAUDE.md` and `AGENTS.md` still appear as built-in project instructions. |
| Logs | `GROK_LOG_FILE` with `RUST_LOG=debug` wrote a log file (331 lines in the page run, 343 in the CLI run). |
| File acceleration | `file_acceleration = true` was accepted, but this build and host have no installed accelerator; no observable effect or accelerator log line. |
| Toolset | `file_toolset = "hashline"` replaced `read_file` / `search_replace` / `grep` with `hashline_read` / `hashline_edit` / `hashline_grep`; `--tools` and `--disallowed-tools` filtered the request tool list. |
| Streaming | On the Responses backend, `stream_tool_calls = true` adds the request field and `false` omits it. The chat-completions path kept `stream: true` and `stream_options.include_usage: true` in both cases. |

## Boundaries

The page terminal identifies itself as Kitty (`TERM_PROGRAM=kitty`, `TERM=xterm-256color`); this is why Shift+Enter and OSC 52 work there while the bare PTY falls back. The checks do not cover a desktop or mobile Paseo client, a real online model or account, an SSH or container clipboard target, a real language server, a complete external compatibility scan, a corporate proxy/TLS chain, or an installed file accelerator.

Chat folding is not a terminal feature. The project keeps Paseo's round folding and click-to-expand behavior; chat folding was not re-verified in this check and is tracked separately from the terminal evidence above.
