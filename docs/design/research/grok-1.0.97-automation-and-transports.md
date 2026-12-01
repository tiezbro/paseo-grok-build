# Grok 1.0.97 automation inputs and ACP transports

Checks run against Grok Build `1.0.97 (945b2101f8a1)` and Paseo CLI `0.18.1`. The binary SHA-256 was `35a69ef3d4d480e5c4cae199fe07c39eaa9610cf7a6b5227d77a22f4a2b50270`. Every case used an isolated temporary home, an empty project directory, kernel-assigned loopback ports, and a local Responses-compatible mock. The mock returned fixed text in three deltas (input 11, output 7, total 18 tokens) or a specified harmless tool call; Grok executed the real file tools in the temporary project. No online host, real model, account credential, daily daemon, or shared leader was used.

## Headless CLI

The same harmless task, `Reply with exactly GROK-T22-OK and nothing else.`, was used for the input and output forms.

| Input form | Observed result |
| --- | --- |
| Prompt as command arguments (`-p`) | Exit 0, text `GROK-T22-OK`; the model receives the prompt inside a `user_query` wrapper. |
| Prompt on stdin (`-p` with no words) | Exit 0, same output. |
| `--prompt-file` | Exit 0, same output. |
| `--prompt-json` with an array of content blocks | Exit 0, same output. |
| `--prompt-json` with a single object | Exit 1: `JSON object must have a "content" field`, or a `"type"` error for another shape. |
| `--verbatim` | Prompt sent exactly as written, with no wrapper. Without it, the wrapper is added. |

| Output form | Observed result |
| --- | --- |
| `plain` | Only the final text. |
| `json` | One object with `text`, `stopReason`, `sessionId`, `requestId`, `cwd`, `usage`, `num_turns`, and `modelUsage`. |
| `streaming-json` | NDJSON with `available_commands`, three `text` events, `usage`, and `end`. |
| `streaming-messages-json` | `system/init`, one `assistant`, and `result/success`. |
| `stream-json` | `system/init`, `user`, `assistant`, and `result/success`. |
| `streaming-messages-json --include-partial-messages` | `message_start`, `content_block_start`, three text deltas, `content_block_stop`, `message_delta`, `message_stop`, then the complete message and result. |
| `stream-json --include-partial-messages` | Three assistant delta lines, then the whole assistant message and result. |

Other headless checks:

- `--json-schema` with valid output adds `structuredOutput` to the JSON result. Invalid JSON or a missing required property sets `structuredOutput: null` and `structuredOutputError`. In this version the process exits 0 for those schema failures; `stream-json` writes a result with subtype `error_max_structured_output_retries` and `is_error: true`. Consumers must inspect the field or subtype rather than only the exit code.
- `--max-turns 2` with a model that keeps calling a tool exits 1 with `max turns reached`, makes two main model calls, and writes no `result` line in `stream-json`.
- An HTTP 400 model response exits 1 with the API error and status in stderr.
- `-s <uuid>` creates a session with that ID; `-r <uuid>` resumes it with the prior messages in the next model request; `-c` continues the same session. A non-UUID `-s` value exits 1. Resume by an exact generated title works and reports the match on stderr; the hyphenated same-word form did not match in this sample.
- `--tools read_file,list_dir` leaves only those tools plus the MCP meta-tools `search_tool` and `use_tool`. `--disallowed-tools run_terminal_cmd,write` removes those two tools and leaves the rest.
- A `read_file` call returns the real file content. A `write` call under default headless permissions is refused with a `permission required` note and no file; under `--permission-mode plan` the tool result says file edits are not allowed in plan mode; under `bypassPermissions` the file is created.

## ACP transports

| Transport | Observed result |
| --- | --- |
| `grok agent stdio` | ACP initialize reports protocol 1, `loadSession`, session list/resume/close, image prompts, and HTTP/SSE MCP. `session/new` plus `session/prompt` produced the real text and `end_turn`; `session/list`, `session/close`, and a fresh-process `session/load` of the same ID worked. |
| `grok agent serve` (WebSocket) | A dynamic loopback port and `?server-key=` authentication worked. The client created a session, prompted, listed and closed it, reconnected and loaded the same ID. A wrong secret received HTTP 401. Stopping the server released the port. |
| `grok agent serve --remote` (proxy) | A client received a real session and text, but the session and model requests stayed in the proxy's own home. A separate-home upstream had no session or model request, and a syscall trace showed no connection to the configured remote port. With a dead remote or a wrong remote secret the client still received a local session. The tested `ws://` URL forms did not demonstrate remote forwarding. |
| `grok agent headless` (relay) | With an API key it exits 1: `Headless mode requires a grok.com session`. Without one it attempts the public auth discovery endpoint, which the isolated network blocked. It never connected to the local relay endpoint. A real relay session needs a grok.com login and was not verified. |
| `grok agent leader` | A custom leader socket, `leader list --json`, and `leader info --json` worked. Two clients through the leader received separate sessions and real text. `leader kill` stopped the process and removed the socket. By default the leader exits after the last client disconnects but leaves socket and lock files. A socket named `leader-*.sock` is discoverable without an explicit path. |

The Paseo host path was checked separately: `GenericACPAgentClient` through the usage proxy to `grok agent stdio` returned the same real text, a session ID, and the expected thread/turn/timeline events.

## Remaining evidence

The checks cover the CLI automation surface and the local ACP transports. They do not cover a real model upstream, billing, a grok.com account, a real remote relay, browser or desktop UI, an installed plugin package, other platforms, or TLS/proxy combinations. The schema exit-code behavior and the remote proxy result should be rechecked against the next target CLI version.
