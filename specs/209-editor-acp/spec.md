# Spec 209 — Editors through the Agent Client Protocol

Status: Draft · Phase: After v0.1 · Created: 2026-12-18

## Summary

`jharness acp` runs JHarness as an agent for any editor that speaks the Agent Client Protocol (ACP): JSON-RPC over the process's stdin and stdout, the editor as the client. Zed and JetBrains editors support ACP, and Neovim and Emacs have plugins for it, so one piece of work reaches several editors. The agent loop, the sandbox, the proxy, the reviewer and the rules all stay in JHarness. The editor only shows the conversation, the tool calls and diffs, and asks the user the questions JHarness would ask. A VS Code extension is a later item on top of this spec.

## Roadmap items

- Editors through the Agent Client Protocol: `jharness acp` speaks ACP over stdio, so Zed, JetBrains editors and others can run JHarness as their agent; prompts, streamed replies, tool calls with diffs, and questions answered in the editor; JHarness's own trust, sandbox, proxy and rules unchanged; no port opened (D-244, spec 209)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I pick JHarness as the agent in my editor and work with it there, reading its changes as the editor's own diffs | User, 2026-12-18 |
| — | Running JHarness from an editor is as safe as running it in a terminal: the same trust question, sandbox and rules | Same (D-011, D-244) |

## Protocol, checked

From agentclientprotocol.com and the ACP SDKs, read 2026-12-18. To be checked against the schema page again when the plan is written.

| Direction | Methods used |
| --- | --- |
| Client → agent | `initialize`, `session/new`, `session/load` (if JHarness advertises it), `session/prompt`, `session/cancel` |
| Agent → client | `session/update` (notifications: message chunks, tool calls, plans), `session/request_permission` |
| Agent → client, optional | `fs/read_text_file` (sees unsaved edits), `fs/write_text_file`, `terminal/*`; each only when the client advertises the capability |

On `session/cancel` the agent answers every pending permission request as cancelled and ends the prompt with stop reason `cancelled`.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `jharness acp` reads ACP JSON-RPC messages from stdin and writes them to stdout; nothing else goes to stdout (logs go to the session log and stderr). It opens no port. It negotiates the protocol version in `initialize` and refuses a version it doesn't support with an error, not a guess. |
| AC-02 | `session/new` starts a JHarness session in the folder the editor gives, after the same project trust question as the terminal (D-011), asked through `session/request_permission`. An untrusted folder runs as untrusted; the editor's own workspace trust never counts as JHarness trust. |
| AC-03 | `session/prompt` runs one turn. Assistant text streams as message chunks; each `api` action shows as a tool call with its kind, title and status; a file edit carries its diff. The prompt ends with the turn's stop reason. |
| AC-04 | Every question JHarness would ask in the terminal (an action that needs approval, the reviewer's `ask`, a project trust question) goes to the editor through `session/request_permission`, with allow once, allow always where the terminal offers it, and deny. No answer means deny when the editor closes or the session is cancelled. |
| AC-05 | Files are read and written by JHarness's own file layer, inside the workspace and the sandbox, as in the terminal. Reading a file the editor has open uses `fs/read_text_file` when the client offers it, so the agent sees unsaved edits; the result passes the same path checks. Writes never go through the editor (open question Q-1). |
| AC-06 | `session/cancel` stops the running turn as Esc does in the terminal, answers pending permission requests as cancelled and ends the prompt with `cancelled`. |
| AC-07 | Every ACP message the session receives or sends that changes state emits a JSON event with the host-stamped envelope (`acp.prompt`, `acp.permission`, `acp.cancel`); the Web UI viewer can watch an ACP session like any other. |
| AC-08 | No new dependency: the JSON-RPC framing uses the JSON library JHarness already ships, and the command builds and runs under Native Image on Linux and macOS. |
| AC-09 | Tests: a scripted client drives `initialize`, a trusted and an untrusted `session/new`, a prompt with a file edit (its diff in the update), an approval answered allow and deny, cancel during a turn, a bad version, malformed JSON and an oversized message (refused within the configured limit); a check against Zed's agent panel is a manual check in `docs/testing/manual-checks.md`. |
| AC-10 | The user guide gets an "Editors" page: how to add JHarness to Zed and to a JetBrains editor, what stays in JHarness, and what an editor can't do (change rules, trust a folder by itself). |

## Out of scope

- A VS Code extension (a later spec, on top of this one).
- `terminal/*`: commands keep running through `ProcessRunner` in the sandbox, not in the editor's terminal.
- Running JHarness's model calls through the editor's own model or account.
- Several sessions in one `jharness acp` process, unless the plan finds it costs little.

## Open questions

| ID | Question | Default meanwhile |
| --- | --- | --- |
| Q-1 | Should edits be written through `fs/write_text_file` when the editor offers it, so open buffers update and undo works there? | No: JHarness writes files itself so its path checks, sandbox and undo log (D-229) stay the only way a file changes; editors reload changed files |
| Q-2 | Which ACP features does JHarness advertise in v1 (`session/load`, images in prompts, MCP servers passed by the editor)? | `session/load` only if JHarness's resume (spec 043) maps onto it cleanly; no images; MCP servers come from JHarness's own config, and servers the editor passes are refused with a message |
| Q-3 | How are subagents shown? | As tool calls of the main session, with their own updates nested by title; no separate editor sessions |

## Dependencies and assumptions

- D-011 (project trust), D-229 (undo), the event envelope, the reviewer (D-107 to D-110), session resume (spec 043).
- Security review: deep, since this adds a way to give the agent prompts and answers.
- Assumption: ACP stays at protocol version 1 while this spec is built; a later version gets its own spec.
