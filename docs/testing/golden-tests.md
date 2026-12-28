# Golden tests

Tests that render what they check as text and compare it with a checked-in file (spec 170, spec 182, D-218). A change
that changes the text fails the test with the file's name; if the change is meant, the files are rewritten with one
variable and the diff is reviewed.

| Test | File | What it pins | Golden files |
| --- | --- | --- | --- |
| `EventStreamGoldenTest` (spec 182) | `test/agent/scenarios.test.ts` | the JSON event stream of three scripted runs: a file copy with a todo list, a JS error, an answer with no code | `test/agent/golden-events/NAME.jsonl` |
| `TuiFramesGoldenTest` (spec 182) | `test/cli/tuilive.test.ts` | the TUI's 80-column screen when ready, while asking to write a file, after the turn, after `/help` | `test/cli/golden/frames/NAME.txt` |
| `SessionLogGoldenTest` (spec 170) | `test/cli/subcommands.test.ts` | how earlier releases' session logs read in `jharness log` and the browser view | `test/cli/golden/session-logs/` |
| `PromptBlocksTest` (spec 245) | `test/agent/promptblocks.test.ts` | every section of the system prompt, line by line, and by them the order and the content of its blocks | `test/agent/prompt-sections.json` |
| none (spec 243) | `test/cli/commandwords.test.ts` | the words, order and spaces of `/checks`, `/lsp`, `/network`, `/plugins`, `/processes`, `/reviewer` and `/view` without color | `test/cli/golden/commands/NAME.txt` |

## Run and update

```sh
bun test ./test/agent/scenarios.test.ts -t EventStreamGoldenTest
bun test ./test/cli/tuilive.test.ts -t TuiFramesGoldenTest
bun test ./test/agent/promptblocks.test.ts
```

To accept a change on purpose:

1. Run the test with `JHARNESS_GOLDEN_UPDATE=1` in front: it writes the golden files instead of comparing.
2. Read `git diff` on the files: every changed line must be one the change meant.
3. Run the test again without it; commit the files with the change.

A missing golden file fails the same way, naming the variable, so a new scenario starts by writing its file.

## Same bytes every run

| Source of difference | How it is removed |
| --- | --- |
| The model | Replies come from `ReplayProvider`: no network, no port, the same text each run |
| The envelope's `id`, `ts` and `session` | `<id>`, `<ts>`, `<session>` (`test/support/golden.ts`); `agent`, `turn`, `source`, `type` and `level` stay |
| The run's folders | The temporary home, workspace and folder become `<home>`, `<ws>` and `<tmp>`, by the path given and its real path (macOS's `/private/var`) |
| Durations, process ids, ports | Body numbers named `*Ms`, `*Millis`, `*Nanos`, `duration`, `elapsed*`, `pid`, `port`, `startedAt`, `endedAt`, `at` become `<name>`; limits (`timeoutMs`, `max*`, …) stay, as in the differential test (spec 170) |
| Session ids and times in strings | `<session>`, `<time>`; the session's temporary folder (`jharness-` and six characters, under the system's) is `<session-tmp>` |
| The platform | `EventStreamGoldenTest` leaves out `sandbox.os` (bubblewrap or Seatbelt) and masks `contextTokens` (an estimate over a system prompt that names the OS); the frames show the context as a rounded percentage, the same on both |
| The TUI's timing | Each frame is taken when the screen shows its text and hasn't changed for 500 ms; the screen is replayed from all bytes written (`Vt`), so the order of repaints doesn't matter; `working Ns` in the status line is `working <n>s` |
| Long paths wrapping | A frame is the screen's logical lines (rows autowrap split are joined) with each run of blank rows as one, and Ctrl-L clears the screen before the turn and before `/help`: a temporary folder's path, longer on macOS, wraps onto more rows without moving the rest |
| The workspace's name | The status line shows the folder's name; the tests name it `ws` |

Golden text is compared byte for byte. Frames are text only; colors are checked by `ThemeStyleTest` and `StylerTest`.
