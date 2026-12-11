# Tasks 145 — Dictation in the browser view, with live text

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-11

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Engine
- [x] T001 `Dictation.transcribe` and `Dictation.missing` from the terminal's code; the WAV created 0600 (AC-05, AC-06)
- [x] T002 `LiveTranscriber`: tail, passes on an executor, energy VAD, final cut at pauses, forced cut near 25 s, adaptive interval, last pass, cancel (AC-02, AC-03, AC-04, AC-05)
- [x] T003 `LiveTranscriberTest` with a fake whisper naming each window's length (AC-02, AC-03, AC-04, AC-05)

## Group 2 — Endpoint
- [x] T004 `Control.dictation`, `Control.dictationChunk`, `Control.Refused`; `SessionViewer`'s two paths, body types, the chunk cap, the query checks, `Permissions-Policy`, the worklet file and its native resource (AC-06, AC-07, AC-08)
- [x] T005 `BrowserDictation` and `BrowserControl`: one recording, order, size, total, rate, expiry, events with `source: "browser"` (AC-05, AC-06, AC-10)
- [x] T006 [P] `DictationEndpointTest` and `SessionViewerTest`'s sink check for the worklet (AC-06, AC-07, AC-08)
- [x] T007 [P] `BrowserDictationTest` (AC-05, AC-06, AC-10)

## Group 3 — Page
- [x] T008 `dictation-worklet.js`: mono, 16 kHz, 16-bit, posted every 100 ms (AC-02, AC-08)
- [x] T009 `index.html` and `app.css`: the strip and the microphone button (AC-01, AC-02)
- [x] T010 `app.js`: the key functions, recording, chunks, the strip, stop and insert, Esc, press and hold, the secure-context message, `dictationKeyField`, dictation's process lines as details (AC-01, AC-02, AC-03, AC-04, AC-05, AC-08, AC-09, AC-10)
- [x] T011 `ViewerDictationTest` (AC-01, AC-02, AC-03, AC-07, AC-08, AC-09, AC-10)

## Group 4 — Docs and checks
- [x] T012 The dictation check and `--only` in `viewer-check.mjs` (AC-11)
- [x] T013 Manual checks (table, by-hand check, run log), the user guide, D-180, Q191, roadmap (AC-11)

## Group 5 — Check
- [x] T014 `mvn -o verify -DskipNative`; `viewer-check.mjs` twice and `tui-tmux-check.py` on the native binary on Linux (AC-11)
- [ ] T015 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T009, T010, T011 |
| AC-02 | T002, T003, T008, T009, T010, T011 |
| AC-03 | T002, T003, T010, T011 |
| AC-04 | T002, T003, T010 |
| AC-05 | T001, T002, T003, T005, T007, T010 |
| AC-06 | T001, T004, T005, T006, T007 |
| AC-07 | T004, T006, T011 |
| AC-08 | T004, T006, T008, T010, T011 |
| AC-09 | T010, T011 |
| AC-10 | T005, T007, T010, T011 |
| AC-11 | T012, T013, T014, T015 |
