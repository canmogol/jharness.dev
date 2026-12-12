# Tasks 147 — Terminal dictation: a configurable key and live text

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-11

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Key
- [x] T001 `ui.dictationKey` in `UiSettings` (AC-01)
- [x] T002 `DictationKey`: terminal letters, `taken` from the key map, `allowed`, `choose` with the warning (AC-02)
- [x] T003 `KeyWidgets.useDictationKey`, `Tui.dictationKeyName`, `/help`, the hint, the start-up warning, `ModelsCommand`'s hint (AC-02, AC-03)
- [x] T004 [P] `DictationKeySettingTest` and `DictationKeyTest` (AC-01, AC-02, AC-03)

## Group 2 — Live text
- [x] T005 `Recorder.listen`; `AlsaRecorder` and `MacRecorder` hand on each block (AC-04)
- [x] T006 `Dictation`: a `LiveTranscriber` per recording, the preview, the stop's last pass and insert, Esc, a live failure; `previewRows` and `previewRoom` (AC-04, AC-05, AC-06, AC-07, AC-08)
- [x] T007 `TuiScreen`: the rows under dictation's line (AC-04)
- [x] T008 [P] `DictationLiveTest` (AC-04, AC-05, AC-06, AC-07, AC-08)
- [x] T009 [P] `TuiDictationTest` with a fake recorder and canned text (AC-03, AC-04, AC-05, AC-06, AC-07)

## Group 3 — Docs and checks
- [x] T010 `tui-tmux-check.py`: the refused key's warning and fallback, the configured key (AC-09)
- [x] T011 User guide, manual checks (table, by-hand check, run log), D-182, Q193, roadmap (AC-09)

## Group 4 — Check
- [x] T012 `mvn -o verify -DskipNative`; `tui-tmux-check.py` three times and `viewer-check.mjs` on the native binary on Linux (AC-09)
- [x] T013 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T004 |
| AC-02 | T002, T003, T004 |
| AC-03 | T003, T004, T009 |
| AC-04 | T005, T006, T007, T008, T009 |
| AC-05 | T006, T008, T009 |
| AC-06 | T006, T008, T009 |
| AC-07 | T006, T008, T009 |
| AC-08 | T006, T008 |
| AC-09 | T010, T011, T012, T013 |
