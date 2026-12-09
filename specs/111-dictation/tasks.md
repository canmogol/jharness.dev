# Tasks 111 — Dictation on the prompt

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-08

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Code
- [x] T001 `LocalModels.WHISPER_BASE_EN`, listed and pulled by `jharness models` (AC-04)
- [x] T002 [P] `Recorder`, `AlsaRecorder`, `MacRecorder`, `Wav`; foreign-call metadata for Native Image (AC-02)
- [x] T003 `Dictation`: states, whisper-cli run, transcript, notices, events (AC-01, AC-03, AC-05, AC-06)
- [x] T004 Ctrl+G and Esc widgets, insertion at the cursor, the status-area line; dictation's runner in `Session` (AC-01, AC-03)
- [x] T005 `DictationTest`, `ModelsCommandTest` (AC-01 to AC-06)

## Group 2 — Checks
- [x] T006 Native binary on Linux and macOS: Ctrl+G with and without whisper-cli and a model; the prompt stays live (AC-01, AC-02, AC-05)
- [x] T007 A real dictation with a microphone (the user) (AC-01, AC-02): the user, 2026-12-09, "it works as expected"

## Group 3 — Docs
- [x] T008 User guide, D-145, Q156, roadmap (AC-07, AC-08)

## Group 4 — Check
- [x] T009 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T003, T004, T005, T006, T007 |
| AC-02 | T002, T006, T007 |
| AC-03 | T003, T004, T005 |
| AC-04 | T001, T005 |
| AC-05 | T003, T005, T006 |
| AC-06 | T003, T005 |
| AC-07 | T008 |
| AC-08 | T008 |
