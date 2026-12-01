# Plan 073 — Colored event lines

Spec: `spec.md` · Status: Done · Created: 2026-12-01

## Approach

- **Failures.** `LogFormat.failed(type, body)`; `LogFormat.line` paints a failure's type red.
- **`/events all`.** `Tui.eventLine(e, true)` builds the colored line from escaped parts; plain terminals keep `styler.dim(eventLine(e))`.
- **CLI.**
  - `Main.run` keeps the raw standard output and sets `color` from picocli's detection, which is off for a pipe and with `NO_COLOR`.
  - `LogCommand.show` and `ViewCommand.printEvents` print colored lines to the raw stream.
- **Tests.**
  - `LogFormatTest`: the failure rule.
  - `LogCommandTest`: colored on a terminal, plain otherwise and with `NO_COLOR`.
  - `TuiTest`: the colored line and its escaping.
  - `TuiEscapeTest`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency | Yes |
| II Host owns side effects | No change | Yes |
| III Untrusted | Every colored part is escaped; tested with an escape sequence in an event | Yes |
| IV No shell | No change | Yes |
| V Proxy | No change | Yes |
| VI Strings | No change | Yes |
| VII Safe by default | Plain when piped or with `NO_COLOR` | Yes |
| VIII Events | No change | Yes |
| IX Native first | tmux check and `jharness log` with the native binary on Linux and macOS | Yes |
| X Tested | `LogFormatTest`, `LogCommandTest`, `TuiTest` | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [x] `scripts/tui-tmux-check.py` and `jharness log` on a terminal with the native binary on Linux and macOS
- [ ] CI on all targets

## Risks

| Risk | Response |
| --- | --- |
| A colored line is piped | Color is decided by the terminal check; pipes get plain lines |
