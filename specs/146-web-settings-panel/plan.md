# Plan 146 — A Settings panel in the browser view

Spec: `spec.md` · Status: Draft · Created: 2026-12-11

## Approach

- `index.html`: the four selects leave the menu's View section for a `<dialog id="settings">` after the layout, with `aria-labelledby` and `aria-modal` set statically. The dialog has a heading with a Close button and sections: Look (the selects, each with a note tied by `aria-describedby`) and Reset (two buttons with notes and a status line). A comment above it says how to add a setting. A gear button after the plugins button opens it.
- `app.js`: `showModal()` (the page behind is inert, the panel in the top layer), then focus on Theme. A document keydown handler moves every Tab among the panel's controls, round both ends, the same in every browser. The `close` event puts focus back on the gear; Close calls `close()`; a click whose press and release both land on the dialog element (which has no padding) is a backdrop click. The existing End/PageUp keys don't scroll the page while it is open.
- Reset: a top-level `jharnessResetKeys(what)` returns `{remove, values}` for `prefs` and `widths`. "Reset to defaults" removes the keys and sets the selects to the values, then applies the theme and text style; "Reset widths" calls each pane's reset (the double-click's code, now a named function kept per storage key).
- `app.css`: the dialog's colors from `--bg`, `--fg`, `--line`, `--card`, `--dim`; width `min(30rem, 100vw - 16px)`; the inner box scrolls within `100dvh`.
- Checks: `ViewerSettingsTest` (GraalJS runs `jharnessResetKeys` and compares it with `jharnessTextStyle`'s defaults; string checks on the three files). `viewer-check.mjs`: a `pickSetting` helper opens the panel for the existing theme, font, size and spacing picks; a settings check on its own `jharness view` (the server takes 8 viewers).
- Docs: manual checks (table and run log), the user guide's browser view section, D-181, Q192, roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency; three page files change | Yes |
| II Host owns side effects | Page only; no host change | Yes |
| III Untrusted | No sandbox change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Static markup; text with `textContent`; no `innerHTML`, no `setAttribute`; the CSP unchanged; the reset only removes fixed keys | Yes |
| VIII Events | No new action: browser-local view settings, as before | Yes |
| IX Native first | Resources already in the image; the native binary runs the manual checks | Yes |
| X Tested | `ViewerSettingsTest`, updated `ViewerTextStyleTest` and `ThemeStyleTest`, `viewer-check.mjs` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Page | `jharness-web/src/main/resources/dev/jharness/web/index.html`, `app.js`, `app.css` |
| Tests | `jharness-cli/src/test/java/dev/jharness/cli/ViewerSettingsTest.java`, `ViewerTextStyleTest.java`, `ThemeStyleTest.java`; `scripts/viewer-check.mjs` |
| Docs | `docs/user-guide.md`, `docs/manual-checks.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -o verify`
- [x] `viewer-check.mjs` (twice) and `tui-tmux-check.py` on the native binary on Linux
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| Playwright can't pick a select inside a closed dialog, so older checks break | `pickSetting` opens the panel, picks and closes it; every older pick goes through it |
| Browsers differ in what Tab reaches (WebKit skips buttons) and in where focus goes after the last control | The page moves every Tab itself while the panel is open; the browser check walks the whole round in each browser |
| A drag that starts inside the panel and ends on the backdrop closes it | Only a press and release both on the backdrop close it |
| The gear crowds the header at Largest on a phone | The text and settings checks measure the header at Largest, 390 px wide, on the watch and control links |
