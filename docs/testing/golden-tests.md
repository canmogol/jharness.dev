# Golden tests

Tests that render what they check as text and compare it with a checked-in file (spec 170, spec 182, D-218). A change
that changes the text fails the test with the file's name; if the change is meant, the files are rewritten with one
flag and the diff is reviewed in the pull request. The index of every test type is [README.md](README.md).

| Test | Module | What it pins | Golden files |
| --- | --- | --- | --- |
| `EventStreamGoldenTest` (spec 182) | `jharness-testkit` | the JSON event stream of three scripted runs: a file copy with a todo list, a JS error, an answer with no code | `src/test/resources/dev/jharness/testkit/golden-events/NAME.jsonl` |
| `TuiFramesGoldenTest` (spec 182) | `jharness-cli` | the TUI's 80-column screen when ready, while asking to write a file, after the turn, after `/help` | `src/test/resources/dev/jharness/cli/frames/NAME.txt` |
| `SessionLogGoldenTest` (spec 170) | `jharness-cli` | how earlier releases' session logs read in `jharness log` and the browser view | `src/test/resources/dev/jharness/cli/session-logs/` |

## Run and update

```sh
mvn -B -ntp -pl jharness-testkit -am test -Dtest=EventStreamGoldenTest -Dsurefire.failIfNoSpecifiedTests=false
mvn -B -ntp -pl jharness-cli -am test -Dtest=TuiFramesGoldenTest -Dsurefire.failIfNoSpecifiedTests=false
```

To accept a change on purpose:

1. Run the test with `-Djharness.golden.update=true` added: it writes the golden files instead of comparing.
2. Read `git diff` on the files: every changed line must be one the change meant.
3. Run the test again without the flag; commit the files with the change.

A missing golden file fails the same way, naming the flag, so a new scenario starts by writing its file.

## Same bytes every run

| Source of difference | How it is removed |
| --- | --- |
| The model | Replies come from `ReplayProvider`: no network, no port, the same text each run |
| The envelope's `id`, `ts` and `session` | `<id>`, `<ts>`, `<session>` (`dev.jharness.testing.Golden.events`); `agent`, `turn`, `source`, `type` and `level` stay |
| The run's folders | The temporary home, workspace and folder become `<home>`, `<ws>` and `<tmp>`, by the path given and its real path (macOS's `/private/var`) |
| Durations, process ids, ports | Body numbers named `*Ms`, `*Millis`, `*Nanos`, `duration`, `elapsed*`, `pid`, `port`, `startedAt`, `endedAt`, `at` become `<name>`; limits (`timeoutMs`, `max*`, …) stay, as in the differential test (spec 170) |
| Session ids and times in strings | `<session>`, `<time>`; the session's temporary folder (`jharness-N` under the system's) is `<session-tmp>` |
| The platform | `EventStreamGoldenTest` leaves out `sandbox.os` (bubblewrap or Seatbelt) and masks `contextTokens` (an estimate over a system prompt that names the OS); the frames show the context as a rounded percentage, the same on both |
| The TUI's timing | Each frame is taken when the screen shows its text and hasn't changed for 500 ms; the screen is replayed from all bytes written (`Vt`), so the order of repaints doesn't matter; `working Ns` in the status line is `working <n>s` |
| Long paths wrapping | A frame is the screen's logical lines (rows autowrap split are joined) with each run of blank rows as one, and Ctrl-L clears the screen before the turn and before `/help`: a temporary folder's path, longer on macOS, wraps onto more rows without moving the rest |
| The workspace's name | The status line shows the folder's name; the tests name it `ws` |

Golden text is compared byte for byte. Frames are text only; colors are checked by `ThemeStyleTest` and `StylerTest`.
