# Tasks 211 — The website's step flow and api list

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-20

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Page
- [x] T001 `#security`: the six lanes, their notes, the exits, the fork and join, the loop and the binary's box; `network.rules` kept; `#install-verify` moved to Install (AC-01, AC-05)
- [x] T002 `style.css`: the stacked lanes below 1000 px and the one grid from 1000 px, light and dark (AC-02)
- [x] T003 [P] `#api`: the 44 methods by group, the sample step, the reference link; API in the menu (AC-03)
- [x] T004 [P] Models: the one sentence instead of the pills (AC-05)

## Group 2 — Check
- [x] T005 `website-check.py`: the api list both ways, the sample's calls, the reference link, `api` in the menu (AC-04)
- [x] T006 `website-check-test.py`: a case for each (AC-04)

## Group 3 — Docs and checks
- [x] T007 [P] `docs/testing/README.md`, `docs/testing/manual-checks.md`, roadmap row (AC-06)
- [x] T008 Screenshots at 390 and 1280 px, light and dark; overflow at six widths (AC-02)
- [x] T009 Local checks and CI green (AC-04, AC-05)

## Group 4 — Review fixes
- [x] T010 Decide in the engine's order: reviewer, passes, permission, allowed; the reviewer's denial and your no both stop; desktop and phone (AC-01)
- [x] T011 [P] The leads say reads are allowed at once (AC-01, AC-03)
- [x] T012 [P] The check pins the exact reference URL and scans every `<code>` and `<pre>` in `#api`, with cases (AC-04)
- [x] T013 Screenshots again; CI green (AC-02, AC-04)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T010, T011 |
| AC-02 | T002, T008, T013 |
| AC-03 | T003, T011 |
| AC-04 | T005, T006, T009, T012, T013 |
| AC-05 | T001, T004, T009 |
| AC-06 | T007 |
