# Spec 145 — Dictation in the browser view, with live text

Status: Draft · Phase: After v0.1 · Created: 2026-12-11

## Summary

The control link's message box gets a microphone button and a dictation key. The browser records the microphone and streams it to the user's own JHarness, which transcribes it with the same local whisper.cpp as the terminal's Ctrl+G (spec 111, D-145). While the user speaks, a strip just above the message box shows the text: final text in the normal color, the draft tail dimmed (its last words may still change). On stop, one last pass runs and the whole text goes into the message box at the cursor; nothing is sent on its own. Esc cancels.

The server part is a reusable engine, `LiveTranscriber`: it takes 16 kHz mono 16-bit PCM as it comes, runs `whisper-cli` on the part that isn't final yet about every two seconds, makes text final at pauses, and gives `{final, draft}` updates. Spec 147 (the terminal's live text) feeds it from the recorder.

## Roadmap items

- Browser view: dictation from the control link with live text, local whisper.cpp, a configurable key (D-180, spec 145)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I dictate a message in the browser view, as Ctrl+G does in the terminal | User, 2026-12-11 (option A: "the browser records, JHarness transcribes with the same local whisper.cpp") |
| — | I see the text while I speak; a few seconds' delay is fine | User, 2026-12-11 ("How can we show the user the text being generated while they speak? A few seconds' delay is ok.") |
| — | My voice goes only to my own JHarness, never a cloud service | User, 2026-12-11 (Web Speech API rejected) |
| — | I pick the dictation key, hold it to talk or tap it to start and stop | User, 2026-12-11 |

## Design

| Part | Choice |
| --- | --- |
| Recording | In the page: `getUserMedia`, an `AudioContext` and an AudioWorklet module served from the page's origin (`dictation-worklet.js`, CSP `script-src 'self'`). The worklet mixes to mono, resamples to 16 kHz and posts 16-bit samples; the page sends a chunk a second |
| Transport | `POST /control/dictation` (JSON: `start`, `stop`, `cancel`) and `POST /control/dictation/chunk?id=ID&seq=N` (`application/octet-stream`); the control token in the header, the viewer's Origin; the answers carry the live text. No new event stream |
| Engine | `LiveTranscriber`: a pass about every 2 s over the not-yet-final tail; a pause (a run of quiet 20 ms frames, 0.6 s or more, after speech, at least 1 s in) makes the text up to its middle final, never transcribed again; a tail of 25 s without a pause is cut at its quietest 200 ms; one pass at a time, and a pass that took longer than the interval makes the next one wait as long as it took; stop runs one last pass |
| Transcription | `Dictation.transcribe`: `whisper-cli` from `PATH` through `ProcessRunner`, sandboxed, no network, CPU (`-ng`), Whisper base.en; the WAV (0600) in a private folder (0700) under the session's child temp folder, deleted after each run |
| Strip | Above the message box: `● 0:04 · listening · Esc cancels`, the final text, the draft dimmed; `transcribing…` after stop; errors in red |
| Microphone button | Next to Send, control link only: a click toggles, a press held for 0.4 s or more talks until released; red with the elapsed time while it records; accessible name `Dictate (KEY)` / `Stop dictating (KEY)` |
| Key | Per browser (`localStorage` `jharness.dictationKey`), set by pressing it in a field in the menu's View section (one function, `dictationKeyField(container)`, so spec 146's Settings panel can take it). Default Ctrl+Shift+Space; Alt+Space on Linux. Hold to talk or tap to start and tap to stop |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | The control link's message box has a microphone button next to Send with an accessible name naming the key. A click starts recording and a second click stops; held for 0.4 s or more, it stops on release. While it records it is red and shows the elapsed time (`0:04`). The strip above the message box shows `● 0:04 · listening · Esc cancels`. |
| AC-02 | While recording, the page sends a chunk a second and the strip shows the live text a few seconds behind: final text normal, the draft tail dimmed. The engine runs a pass about every 2 s; at a pause the text up to it becomes final and that audio is never transcribed again; without pauses it cuts at the quietest point once the tail reaches 25 s; one pass at a time, and a slow pass makes the next wait longer. |
| AC-03 | Stop runs one last pass (an unchanged tail keeps its draft) and inserts the whole text into the message box at the cursor, or over the selection, with a space either side where needed. Nothing is sent on its own. |
| AC-04 | Esc while starting, recording or transcribing cancels: the audio and text are dropped, the strip goes, the message box stays as it was, and a running `whisper-cli` is stopped. |
| AC-05 | Problems show in the strip, in red: no `whisper-cli` (how to install it), no model (`jharness models pull whisper-base-en`), silence, no speech, the microphone refused or missing, an insecure page, a failed `whisper-cli`. The main chat never blocks. |
| AC-06 | The endpoints need the control token and the viewer's Origin; JSON for `start`, `stop` and `cancel`, `application/octet-stream` for chunks. One recording at a time per session (409); chunks in order (409 for a gap or repeat); at most 96 KiB a chunk (413), whole samples (400), 5 minutes in all (413), no faster than speech plus 5 s (429); a recording nobody sends to for 30 s expires; unknown or ended ids get 404. Audio is kept in memory and written only for each `whisper-cli` run. |
| AC-07 | The watch link has no dictation (no button; the endpoints refuse its token). The agent can't reach the microphone or the audio: no `api` method. |
| AC-08 | Recording needs a secure context (https through Tailscale Serve, or `127.0.0.1`/`localhost`); elsewhere the button explains that instead of failing silently. The server sends `Permissions-Policy: camera=(), geolocation=(), microphone=(self), payment=(), usb=()`. The worklet loads from the page's origin with the token; the CSP is unchanged. |
| AC-09 | The dictation key is set per browser by pressing it in the menu's field and stored as `jharness.dictationKey`; Default puts back Ctrl+Shift+Space (Alt+Space on Linux). Refused, with the reason: keys without Ctrl, Alt or Cmd; Esc; Ctrl or Cmd with any letter or digit (the message box's editing keys, the browser's own such as Ctrl/Cmd+W, T, L, R, Q, and on macOS the text fields' Emacs keys Ctrl+A, E, K); Enter with any modifier; arrows, Home, End, Backspace, Delete, Tab; Alt+F4, Alt+Tab, Cmd+Space, Ctrl+Space and the other system keys. The rule is the same on every platform. The field takes the keys wherever focus is while it captures (Safari and WebKit on macOS don't focus a clicked button). Hold to talk or tap twice. |
| AC-10 | `dictation.started`, `dictation.completed` (audio seconds, characters, milliseconds) and `dictation.failed` (reason) with `source: "browser"`, agent `dictation`; no audio and no text in them. The browser view treats dictation's `whisper-cli` runs as routine lines (shown with **details**). |
| AC-11 | Unit tests for the engine, the endpoint and the page; `viewer-check.mjs` checks dictation with a fake microphone and a stand-in `whisper-cli` in chromium and firefox (webkit: what it can); the manual checks list a by-hand check with a real microphone on macOS and Linux; the user guide, D-180, Q191 and the roadmap say so. |

## Out of scope

- The terminal's live text (spec 147 uses `LiveTranscriber`).
- Moving the key field into the Settings panel (after spec 146 merges: one line).
- Other languages, a GPU, the Web Speech API or any cloud transcription.
- Dictation on the watch link or on `jharness view` of a log.

## Dependencies and assumptions

- whisper.cpp and the model as for spec 111.
- Phones and other devices reach the page over https through Tailscale Serve (D-133); `getUserMedia` needs a secure context.
- The development machines have no microphone; the first real dictation is the user's (docs/manual-checks.md).

## Open questions

None.
