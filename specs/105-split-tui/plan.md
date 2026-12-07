# Plan 105 — Split Tui.java

Spec: `spec.md` · Status: Draft · Created: 2026-12-07

## Approach

- **Mechanical moves, one part at a time.** Each part becomes a package-private class that holds the `Tui` it serves. Its methods move unchanged; calls into `Tui` go through that reference. Fields the part shares with `Tui` stay on `Tui` and become package-private; state only the part uses moves with it.
- **One commit per part**, each with the whole `jharness-cli` suite passing, so a mistake is found in the part that made it.
- **Same entry points.** Methods tests and `Main` call stay on `Tui`, delegating where their code moved.
- **Same output (AC-03).** Before the first move, the tmux check's screens are saved; after the last move they are compared with temporary paths, times and session ids masked. The pty check prints its transcript only when it fails, so its verdict is what's compared.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new process or runtime | Yes |
| II Host owns side effects | Code moves within the CLI; no side effect changes | Yes |
| III Untrusted | No sandbox, limit or isolate change | Yes |
| IV No shell | No process change | Yes |
| V Proxy | No network change | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | The trust and approval questions move unchanged; their tests run unedited | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No dependency; the native build and pty check run in CI | Yes |
| X Tested | Every existing test unedited, plus the output comparison | Yes |
| XI Spec first | This spec | Yes |

## Design

| Class | From `Tui.java` | About |
| --- | --- | --- |
| `Completion` | `completeCommand`, `argChoices`, subagent and rule choices, and the state they read | Tab completion (static, as before) |
| `KeyWidgets` | `slashTab`, `multiLine`, `escKey`, `modeKey` | Key bindings |
| `TrustQuestions` | `askTrust`, `askProjectTools`, `answerLine` | The trust and project-tool questions |
| `TuiScreen` | status line start, paint and stop, room for it, cursor rows, clearing, notices | Screen layout |
| `CommandRouter` | `command`, custom commands, `/view` and the viewer | Reads a slash command and runs it |
| `TuiCommands` | `/network`, `/mode`, `/processes`, `/todos`, `/extensions`, `/mount`, `/agents`, `/usage`, `/copy`, `/stop` | Slash commands that don't run a turn |
| `BrowserControl` | the nested class | The browser's control link (spec 067) |
| `Talking` | `/answer`, `/switch`, `/follow`, watching a subagent | Questions and subagents |
| `EventPrinter` | `onEvent`'s body, event lines, todo lines | How events print |

`Tui` keeps the help text and command table (60 lines that tests read as `Tui.HELP` and `Tui.COMMANDS`), the key widgets (they drive the reader), static delegates for the methods tests call, the fields above, `run`, the prompt loop, turns, the worker and automatic turns.

## Checks

- [x] `mvn -pl jharness-cli verify` after each move
- [x] `tui-pty-check.py` and `tui-tmux-check.py` on Linux and macOS, screens compared with the saved ones
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| A move changes which lock guards a field | Moved methods keep `synchronized (tui)` where they had `synchronized (this)` on `Tui`; reviewed per commit (AC-04) |
| A test needs editing to pass | That means behaviour changed: the move is wrong, not the test (AC-02) |
| Package-private fields widen access | Only within `dev.jharness.cli`; nothing becomes public |
