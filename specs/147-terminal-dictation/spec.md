# Spec 147 — Terminal dictation: a configurable key and live text

Status: Draft · Phase: After v0.1 · Created: 2026-12-11

## Summary

The terminal's dictation (spec 111, D-145) gets two things the browser view has (spec 145, D-180). The key becomes a setting, `ui.dictationKey`, limited to Ctrl+letter keys the terminal reliably sends and nothing else uses; Ctrl+G stays the default. And the text shows while the user speaks: the recorder hands each block of audio to spec 145's `LiveTranscriber`, and rows under dictation's line show the final text in the text color and the draft tail dimmed. On stop, one last pass runs and the whole text goes into the prompt at the cursor; nothing is sent. Esc cancels and clears the text.

## Roadmap items

- Terminal dictation: a configurable key (`ui.dictationKey`) and live text while recording (D-182, spec 147)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I pick the terminal's dictation key, as I can in the browser | User, 2026-12-11 ("I agree with 'The terminal's key could be made configurable too'; we need to implement it.") |
| — | I see the text in the terminal while I speak, as in the browser | User, 2026-12-11 ("Also, I think the terminal should get the same live text.") |

## Design

| Part | Choice |
| --- | --- |
| Setting | `ui.dictationKey` in the user's (or a trusted project's) `settings.json`: `"Ctrl+T"`, also `ctrl-t`, `C-t` or `^T`. A non-text value is a settings error like other `ui` keys; a text the TUI can't use is a start-up warning naming the allowed keys, and Ctrl+G is used |
| Allowed keys | Ctrl+letter only. Refused: the terminal's and multiplexers' (Ctrl+A screen, B tmux, C interrupt, D end of input, H Backspace, I Tab, J new line, M Enter, Q and S flow control, Z suspend); a key that starts longer keys in the prompt's key map (Ctrl+X); a key bound to another JHarness widget. The last two are read from the live key map at start-up, so a key JHarness binds later is refused without a list to update. Today that leaves Ctrl+E, F, G, K, L, N, O, P, R, T, U, V, W, Y; the chosen key replaces the prompt's editing function on it |
| Function keys | Not offered: macOS gives the F-row to media keys unless Fn is held, and terminals take F1, F10 and F11 |
| Ctrl+G when moved | Beeps. JLine's own binding there (abort) would empty the typed line |
| Hints | `/help`'s Keys list, dictation's line (`● recording · 4s · Ctrl+T stops · Esc cancels`). No `/settings` command exists, so none is added |
| Streaming | `Recorder.listen(blocks)`: AlsaRecorder and MacRecorder hand on each block (about 100 ms) as they record; the 5-minute limit and `stop()` are unchanged. At the stop, audio kept but not handed on goes in too |
| Live text | One `LiveTranscriber` per recording (passes about every 2 s over the not-yet-final tail, final at pauses, a cut near 25 s; spec 145). Rows under dictation's line: the text wrapped at spaces, its last 3 rows (1 under 16 rows, none under 8), an ellipsis when earlier rows don't fit; final text in the theme's `text` color, the draft in `dim`. Drawn with the status area, so resizes, the waiting line, the rule line (D-146) and narrow windows follow the existing rules |
| Stop | The last pass (an unchanged tail keeps its draft), then the whole text at the cursor, a space either side where needed; the rows go. Nothing is sent |
| Errors | As before: whisper-cli or the model missing (checked before recording), no microphone, silence (the macOS privacy hint), nothing recorded, no speech; a pass that fails while recording ends the dictation with its message |
| Keys | Dictation takes only its own key, and Esc while it is on. The prompt keeps reading |
| Events | `dictation.started`, `completed`, `failed` as before; no text in them. Each live pass is a `whisper-cli` run with agent `dictation`, which the TUI already hides |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `ui.dictationKey` names the dictation key as `Ctrl+X`, `ctrl-x`, `C-x` or `^X`; default Ctrl+G. A non-text value or one over 64 characters is a settings error. |
| AC-02 | The allowed keys are the Ctrl+letter keys minus the terminal's (A, B, C, D, H, I, J, M, Q, S, Z), any key that starts longer keys in the prompt's key map, and any key bound to another `jharness-` widget, read from the live key map. A value that isn't allowed gives a start-up warning naming the key, why, and the allowed keys, and Ctrl+G is used. Function keys aren't offered. |
| AC-03 | With another key chosen, that key starts and stops dictation, and Ctrl+G only beeps. `/help` and dictation's line name the chosen key. |
| AC-04 | While recording, the recorder hands its audio to a `LiveTranscriber`; rows under dictation's line show the final text in the text color and the draft tail dimmed, wrapped to the window, at most 3 rows (1 under 16 rows, none under 8) with an ellipsis when cut. A resize while recording redraws them at the new size. |
| AC-05 | On stop, the last pass runs and the whole text goes into the prompt at the cursor, replacing the preview; nothing is sent. A recorder that hands on nothing still gets its text from what `stop()` returns. |
| AC-06 | Esc while recording or transcribing cancels: the rows go, nothing is inserted, a running `whisper-cli` is stopped. |
| AC-07 | Errors show as before (missing whisper-cli or model, microphone, silence, nothing recorded, no speech); a live pass that fails ends the dictation with its message. The prompt keeps reading and takes every other key. |
| AC-08 | Events are those of spec 111, without text. |
| AC-09 | Unit tests for the key check and the key map, the live text and its rows; TUI tests with a fake recorder and canned text (draft then final, stop inserts unsent, Esc clears, resize while recording, the configured key, the warning); `tui-tmux-check.py` checks the configured key, the warning and the fallback; a by-hand check with a real microphone on macOS and Linux; the user guide, D-182, Q193 and the roadmap say so. |

## Out of scope

- Push-to-talk (terminals send no key releases, D-145).
- Function keys, Alt keys or key sequences as the dictation key.
- A `/settings` command.
- Live text in a terminal without a status area (dumb terminals have no dictation).

## Dependencies and assumptions

- Spec 145 (PR #251) for `LiveTranscriber`; merged before this.
- whisper.cpp and the model as for spec 111.
- The development machines have no microphone; the live text with a real voice is a by-hand check (docs/manual-checks.md).

## Open questions

None.
