# Plan 174 — Collapsible menu sections in the browser view

Spec: `spec.md` · Status: Draft · Created: 2026-12-13

## Approach

- `index.html`: View and Session become `<details data-section>` like the panels below them; `#busy` moves into the header's `#meta`; a Dictation section in the Settings dialog; the cog SVG.
- `app.js`: `jharnessSections(stored)` (pure, top level) checks the stored list; `section(d, name)` sets a `<details>`'s open state from it and stores each toggle; the plugins pane's sections use it as `plugin:NAME`; `closeSections()` and `onReset` hooks run on Reset to defaults; `jharnessResetKeys('prefs')` adds the two keys; the dictation field goes to `#setDictation`.
- `app.css`: the first section without its rule, counts in normal weight, `warn` for waiting; the dictation field's styles no longer under `aside`; `#busy`'s separator.
- Tests: `ViewerMenuSectionsTest` (new), `ViewerSettingsTest` and `ViewerDictationTest` updated; `scripts/viewer-check.mjs` opens a section before using it and gains a `menu` check.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Web assets in the same binary | Yes |
| II Host owns side effects | No host change; the page stores only its own preferences in the browser | Yes |
| III Untrusted | No isolate change; plugin names reach the page's storage only as Set keys, checked on read | Yes |
| IV No shell | No process change | Yes |
| V Proxy | No network change; the icon is inline, nothing loaded | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No limit changed; the stored list is capped at 64 names of 80 characters | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No library added | Yes |
| X Tested | GraalJS unit tests of the stored list and the markup; viewer-check in Chromium, Firefox and WebKit | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Markup | `jharness-web/src/main/resources/dev/jharness/web/index.html` |
| Script | `jharness-web/src/main/resources/dev/jharness/web/app.js` |
| Styles | `jharness-web/src/main/resources/dev/jharness/web/app.css` |
| Unit tests | `jharness-cli/src/test/java/dev/jharness/cli/ViewerMenuSectionsTest.java`, `ViewerSettingsTest.java`, `ViewerDictationTest.java` |
| Browser check | `scripts/viewer-check.mjs` |
| Docs | `docs/user-guide.md`, `docs/manual-checks.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -pl jharness-cli -am test -Dtest='Viewer*Test,SessionViewerTest'`
- [x] `node scripts/viewer-check.mjs jharness-cli/target/jharness` on Linux (Chromium, Firefox, WebKit)
- [ ] The same with `--browsers webkit,chromium,safari` on macOS
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| A closed section hides something that needs the user | Questions are outside the menu; the Agents title counts waiting subagents in the warning color; a plugin's pill says `asking` |
| A user expects View open, as before | One click; it stays open from then on |
| Esc in the dictation key field closes the dialog | The field's window listener takes the key first and prevents the dialog's cancel; viewer-check presses Esc in it |
