# Plan 195 — Colors in the slash commands' output

Spec: `spec.md` · Status: Draft · Created: 2026-12-21

## Approach

- `CommandStyle` (new, `jharness-cli`): small functions that build a command's colored line from `Styler`'s painters, so each is tested without a terminal: `help`/`helpLine`, `field` (label, value, note), `labeled`, `context` and `nearlyFull`, `profile`, `restore`, `compacted`.
- `Styler` gains `warn(String)` (the existing `warning` role, already in `Codes`) and `plain(String)` (escaped, unpainted, for the plain parts of a built line).
- `CommandRouter` and `TuiCommands` print those lines through `tui.raw` instead of `tui.out`; `Styler` escapes everything it paints (spec 022), so nothing unescaped reaches the terminal. `Tui.waitsForTurn` and `Tui.subagentFor` say what didn't run in the warning color.
- `/help` is colored after `wrapHelp`, line by line; `CommandWrap` (spec 186) keeps colors with their words if a line is still wider than the window.
- Tests: `SlashCommandColorsTest` runs each command on a live xterm with Dracula in 24-bit colors (every role a different color) and checks which role each piece is painted in; one run with `NO_COLOR`; unit tests for color off, the nearly full threshold and the undo outcomes. The golden frames (spec 182) are text only, so they don't change.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No process or runtime | Yes |
| II Host owns side effects | Terminal output only | Yes |
| III Untrusted | No isolate, limit or engine change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No approval, trust or secret change; printed text is still escaped | Yes |
| VIII Events | No new action; commands emit what they did before | Yes |
| IX Native first | No dependency | Yes |
| X Tested | Escaping (spec 022) still applies: `Styler` escapes what it paints, and a test prints a control character through `labeled` | Yes |
| XI Spec first | Every task names its AC | Yes |

## Design

| Piece | Where |
| --- | --- |
| Line builders | `jharness-cli/src/main/java/dev/jharness/cli/CommandStyle.java` |
| `warn`, `plain` | `Styler.java` |
| Commands | `CommandRouter.java` (`/help`, `/context`, `/clear`, `/compact`, `/diff`, `/undo`, `/rewind`, `/model`, `/thinking`, `/events`), `TuiCommands.java` (`/mode`, `/todos`, `/stop`, `/close`, the busy line), `Tui.java` (the waits-for-the-turn line, unknown subagent names) |
| Tests | `SlashCommandColorsTest.java` |
| Docs | `docs/user-guide.md` |

## Checks

- [x] `mvn -B -ntp -pl jharness-cli -am test`
- [x] Formatter and lint as CI runs them
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A test reads the plain text and now sees color codes | Commands' tests run on dumb terminals (no color); the colored ones strip or check codes |
| The default theme paints code and warning both yellow | The nearly full count is plain when not nearly full, so in the default theme too it changes color when it fills |
| A colored line wider than the window wraps mid-color | `CommandWrap` wraps on visible width and keeps colors with their words (spec 186) |
