# Tasks 207 — The jharness.dev website

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-17

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Page
- [x] T001 `website/index.html` from the design: header and menu, hero with the install command and Copy, What you get, How a step runs with its notes and `network.rules`, Reviewer, Models, Make it yours with the 17 themes, Install, footer (AC-01, AC-02, AC-04)
- [x] T002 [P] `website/style.css`: the palette as custom properties, `prefers-color-scheme`, `data-theme`, smooth scrolling unless reduced motion, the step row on one line that scrolls sideways, focus rings, 360 px layout (AC-02, AC-03, AC-06)
- [x] T003 [P] `website/site.js` and the inline `<head>` script: the theme button and its label, `localStorage`, Copy, the header's height for menu jumps, the demo tabs (AC-02, AC-03)
- [x] T004 [P] The demo video slot for spec 208, hidden, with the TUI and Web UI tabs and their captions (AC-01)
- [x] T005 [P] Fonts from the Inter and JetBrains Mono releases with their OFL texts; `favicon.svg`; the CSP `<meta>` with the inline script's hash (AC-05, AC-07)

## Group 2 — Check
- [x] T006 `scripts/website-check.py`: anchors and menu, install command, themes and colors, `network.rules` lines, outside loads and inline styles or handlers, CSP hash, demo slot, size budget (AC-04, AC-05, AC-07)
- [x] T007 `scripts/website-check-test.py`: a case for each failure (AC-04, AC-05, AC-07)
- [x] T008 The `website check` step in `ci.yml`'s `lint` job; `website/` already under its `paths` (AC-08)

## Group 3 — Docs
- [x] T009 [P] `docs/testing/README.md` rows; the browser check in `docs/testing/manual-checks.md` (AC-08, AC-09)
- [x] T010 [P] `README.md` links the site; roadmap row ticked (AC-09)

## Group 4 — Checks
- [x] T011 Playwright in Chromium, Firefox and WebKit, light and dark, at 360, 768 and 1440 px; contrast of each text color in both themes (AC-03, AC-06, AC-09)
- [x] T012 Local checks (website, testing docs, `DocsTest`, `GuideTest`) and CI green (AC-08)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T004 |
| AC-02 | T001, T002, T003 |
| AC-03 | T002, T003, T011 |
| AC-04 | T001, T006, T007 |
| AC-05 | T005, T006, T007 |
| AC-06 | T002, T011 |
| AC-07 | T005, T006, T007 |
| AC-08 | T008, T009, T012 |
| AC-09 | T009, T010, T011 |
