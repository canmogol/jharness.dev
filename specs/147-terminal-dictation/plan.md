# Plan 147 — Terminal dictation: a configurable key and live text

Spec: `spec.md` · Status: Draft · Created: 2026-12-11

## Approach

- `UiSettings` (jharness-config): `dictationKey`, text, default `Ctrl+G`; a non-text value or more than 64 characters is a `ConfigException`. The key itself is checked by the TUI, against its key map.
- `DictationKey` (jharness-cli): `TERMINAL` (the fixed letters and why), `taken(KeyMap)` (those, prefixes of longer keys, other `jharness-` widgets), `allowed(taken)`, `choose(value, taken)` returning `Choice(letter, name, warning)`.
- `KeyWidgets.useDictationKey(value)`: called from `Tui.run` once settings are known, after every other key is bound; moves `jharness-dictate` and binds Ctrl+G to `beep`. `Tui.dictationKeyName` feeds `/help` (the Keys row `Ctrl+G  dictate: …`) and `Dictation.keyName` (the hint). The warning prints with the other start-up problems.
- `Recorder.listen(Consumer<byte[]>)`, default no-op; `AlsaRecorder` and `MacRecorder` hand on each block after keeping it (`Recorder.hand` drops a listener's exception, so the recording never stops for the preview).
- `Dictation`: per recording a `Feed` (the `LiveTranscriber` from `transcribers`, the bytes handed on); the listener stores the latest update as the preview and redraws; at the stop `Feed.close(pcm)` appends what didn't stream, the old too-short and silence checks run on the whole PCM, then `finish(3 min)`; its text is inserted. A live failure while recording ends the dictation. `preview()`, `previewRoom(rows)` and `previewRows(final, draft, width, room, unicode)` (pure) give the rows.
- `TuiScreen.drawRows`: the rows under dictation's line, final text with `rowStyle("text")`, the draft with `rowStyle("dim")`, both escaped.
- `Tui.newDictation`: a seam so TUI tests give a fake recorder and canned text.
- `ModelsCommand`: the hint after `models pull whisper-base-en` mentions `ui.dictationKey`.
- Checks: `DictationKeySettingTest`, `DictationKeyTest`, `DictationLiveTest`, `TuiDictationTest`; the existing `DictationTest` unchanged; `tui-tmux-check.py`'s dictation check starts with a refused key (the warning, then Ctrl+G as before) and a new check with `Ctrl+T` (`/help`, the key, Ctrl+G doing nothing).
- Docs: user guide (dictation, the `ui` row), manual checks (the tmux check, a by-hand row, run log), D-182, Q193, roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency; the recorders stay in the binary | Yes |
| II Host owns side effects | The host records and runs `whisper-cli`; nothing new for the agent | Yes |
| III Untrusted | No isolate change; no `api` method | Yes |
| IV No shell | `whisper-cli` through `ProcessRunner` with typed arguments, as D-145 | Yes |
| V Proxy | No network; `whisper-cli` runs with none | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Only keys nothing else uses; a bad value falls back with a warning; the 5-minute limit and the 0600 WAV per pass stay; the preview is escaped before drawing; an untrusted project can't set the key (D-043) | Yes |
| VIII Events | `dictation.*` as before, host-stamped, no text | Yes |
| IX Native first | No new library or reflection; the same foreign calls | Yes |
| X Tested | Four new test classes; the tmux check; a by-hand check with a microphone | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Setting | `jharness-config/src/main/java/dev/jharness/config/UiSettings.java` |
| Key | `jharness-cli/src/main/java/dev/jharness/cli/DictationKey.java`, `KeyWidgets.java`, `Tui.java` |
| Streaming | `Recorder.java`, `AlsaRecorder.java`, `MacRecorder.java` |
| Live text | `Dictation.java`, `TuiScreen.java` |
| Tests | `DictationKeySettingTest` (jharness-config); `DictationKeyTest`, `DictationLiveTest`, `TuiDictationTest` (jharness-cli); `scripts/tui-tmux-check.py` |
| Docs | `docs/user-guide.md`, `docs/manual-checks.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -o verify -DskipNative`
- [x] `tui-tmux-check.py` (three runs) and `viewer-check.mjs` on the native binary on Linux
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A chosen key loses its editing function (Ctrl+R's search) | The user chose it; the guide says so; the terminal's own keys can't be chosen |
| Each live pass runs `whisper-cli` on the CPU while the user types | One pass at a time; a slow pass makes the next wait (D-180) |
| The preview flickers or crowds a small window | Drawn with the status area, at most 3 rows, 1 under 16, none under 8 |
| macOS delivers AudioQueue callbacks after stop | `stop()`'s PCM is the whole recording; what didn't stream is appended before the last pass |
| No microphone on the build machines | Unit and TUI tests with a fake recorder; a by-hand check on macOS and Linux |
