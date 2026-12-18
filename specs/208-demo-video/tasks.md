# Tasks 208 — A video of the terminal UI and the Web UI

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-18

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Scripts
- [x] T001 [P] `scripts/demo/project/`: a tiny ES-module project with one failing test, run by `npm test` (`node --test`) (AC-02)
- [x] T002 [P] `scripts/demo/clean-env.sh`: the clean setting, a fresh `HOME`, user `demo`, `$ ` prompt, only the needed variables, the key in the environment only (AC-03)
- [x] T003 [P] `scripts/demo/tools.sh`: VHS 2.0.1 pinned by SHA-256 for Linux x86-64, Linux arm64 and macOS arm64; ffmpeg, ttyd, tmux, Node and Playwright checked, each missing one named with how to get it (AC-01, AC-06)
- [x] T004 `scripts/demo/tui.tape`: 960×600, hidden setup, the prompt, the edit's question answered yes, the passing test, `/diff`, `/undo`, waits on screen text with limits (AC-02, AC-05)
- [x] T005 `scripts/demo/web.mjs`: the control link in Chromium at 960×600, the same prompt, **Once**, the passing test, **Last diff**, **Undo turn**; only the page recorded (AC-02, AC-03, AC-05)
- [x] T006 `scripts/demo/check.py`: the end check from the session log and the project files, the size limits, the key search (AC-03, AC-04, AC-05)
- [x] T007 `scripts/demo/make.sh`: stops at once without the key or a tool; prepares each take from scratch, records, checks, retries at most 3 times, prints each take's cost from `jharness usage`; WebM, MP4 and WebP; fails above the size limits (AC-01, AC-02, AC-04, AC-05)

## Group 2 — Script cases in CI
- [x] T008 `scripts/demo/demo-test.py`: the clean setting, the end check, the size and key checks, make.sh stopping without the key or a tool, VHS's pins; nothing recorded, no model called (AC-03, AC-04, AC-05, AC-06, AC-08)
- [x] T009 `ci.yml`'s `lint` job: the `demo video scripts check` step; shellcheck and ruff over `scripts/demo/` (AC-08)

## Group 3 — Videos and site
- [x] T010 Record both takes with Claude; frames at the question, the passing test, the diff and the undo checked for legibility, nothing private and no key (AC-01, AC-02, AC-03, AC-05)
- [x] T011 [P] `website/index.html`: the slot shown, posters, WebM then MP4, `preload="none"`, no autoplay, captions (AC-07)
- [x] T012 [P] `scripts/website-check.py` and its cases: the files, the size limits, the video attributes, the CSP's `media-src 'self'` (AC-07)
- [x] T013 Playwright screenshots of the demo section at 360 and 1440 px, light and dark; the tabs switch and pause (AC-07)

## Group 4 — Docs and checks
- [x] T014 [P] `docs/testing/manual-checks.md`: when and how to remake the video and its rough cost; `docs/testing/README.md` rows (AC-08, AC-09)
- [x] T015 [P] Roadmap row ticked (AC-09)
- [x] T016 Local checks (demo scripts, website, testing docs, lint) and CI green (AC-08)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T003, T007, T010 |
| AC-02 | T001, T004, T005, T007, T010 |
| AC-03 | T002, T005, T006, T008, T010 |
| AC-04 | T006, T007, T008 |
| AC-05 | T004, T005, T006, T007, T008, T010 |
| AC-06 | T003, T008 |
| AC-07 | T011, T012, T013 |
| AC-08 | T008, T009, T014, T016 |
| AC-09 | T014, T015 |
