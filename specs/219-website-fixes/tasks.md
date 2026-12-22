# Tasks 219 — Website fixes before the preview

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-21

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Copy
- [x] T001 Quick start: the settings step before `jharness`; `"model": "claude"` in the Models snippet (AC-01)
- [x] T002 [P] The release line and "No shell. One typed `api`." in the hero; the threat-model link under the diagram (AC-02)
- [x] T003 [P] The installer URL on the page, in README.md, the user guide and `install.sh`'s comments (AC-03)
- [x] T004 [P] The six claims (AC-04)

## Group 2 — Layout
- [x] T005 Install: one block per command, Copy on each, the note's `--require-attestation` unbroken, the Ubuntu note (AC-05)
- [x] T006 [P] Header: GitHub and the toggle on row one below 900 px, static under 640 px; themes without empty cells or cut names; 44 px targets (AC-07)
- [x] T007 [P] `aria-label` on the videos, labelled focusable `<pre>`s, "How it works" in the menu (AC-08)
- [x] T008 [P] Preload Inter Regular; the Web UI poster set when its tab opens (AC-10)

## Group 3 — Head and files
- [x] T009 Canonical, Open Graph and Twitter tags; `og.png`; `favicon.ico` (AC-06)
- [x] T010 [P] `404.html`, `sitemap.xml`, `robots.txt` (AC-06)

## Group 4 — Check and docs
- [x] T011 `website-check.py`: the head tags, the image, the sitemap, `404.html`, Copy blocks, the poster; cases in `website-check-test.py` (AC-09)
- [x] T012 [P] `docs/testing/README.md`, `docs/testing/manual-checks.md`; D-254 and Q265; the roadmap row (AC-09)
- [x] T013 Screenshots at 1440, 768 and 375 px in both themes; overflow and console (AC-07, AC-10)
- [x] T014 Local checks and CI green (AC-09)

## Group 5 — Video seeking
- [x] T015 `site.js` plays a fetched video from a `blob:` URL, with the plain sources as fallback; CSP `media-src 'self' blob:`, `connect-src 'self'`; the check and its cases (AC-11, AC-09)
- [x] T016 Chromium and WebKit against a server that ignores Range: seek to 20 s, blocked fetch, first play time (AC-11)

## Group 6 — Default model
- [x] T017 `claude-opus-5-6` on the page, in the user guide and `examples/settings.json`; `SettingsTest` (AC-12)

## Group 7 — After the 0.0.4 manual checks
- [x] T018 The Model settings block at full width, so no command is cut off at 1440 px; a line on the unsigned macOS binaries; Chromium, Firefox and WebKit at 360, 768 and 1440 px, light and dark (AC-06)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001 |
| AC-02 | T002 |
| AC-03 | T003 |
| AC-04 | T004 |
| AC-05 | T005 |
| AC-06 | T009, T010, T018 |
| AC-07 | T006, T013 |
| AC-08 | T007 |
| AC-09 | T011, T012, T014 |
| AC-10 | T008, T013 |
| AC-11 | T015, T016 |
| AC-12 | T017 |
