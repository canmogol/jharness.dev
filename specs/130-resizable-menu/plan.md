# Plan 130 — Resizable menu in the browser view

Spec: `spec.md` · Status: Draft · Created: 2026-12-10

## Approach

- `app.js`: a top-level `jharnessPaneWidth(wanted, fallback, min, max)` turns a wanted or stored width into whole pixels between the limits (the fallback when there's none). Inside the page, `resizable(pane, edge, key, options)` builds the handle (`div.resizer.edge-right` or `edge-left`), puts it after a left pane or before a right one, and wires pointer drag with capture, double-click, keys and the window's `resize`. It sets `--pane-width` on the pane through `style.setProperty` and the ARIA through element properties (`role`, `ariaValueNow`, ...), as the menu button does (`SessionViewerTest` forbids `setAttribute`). The menu calls it with `right`, `jharness.menuWidth`, 280 and 160.
- `app.css`: `aside` takes `var(--pane-width, 280px)`; `.resizer` is a sticky 6 px strip at the menu's height that overlaps the page beside it, so the menu's scroll bar stays usable; `body.resizing` turns off text selection; the edge hides when the menu is closed and in the narrow layout, which keeps 280 px.
- CSP `style-src 'self'` forbids style attributes and inline `<style>`, not CSSOM changes; spec 121's theme colors and the header height use the same route.
- Tests: `ViewerResizeTest` (jharness-cli, next to `ViewerDetailsTest`) runs `jharnessPaneWidth` in GraalJS and checks the wiring in `app.js` and `app.css`; `viewer-check.mjs` drives the real handle.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency; two resource files change | Yes |
| II Host owns side effects | Nothing new runs on the host | Yes |
| III Untrusted | No sandbox change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | CSP unchanged; no markup or attributes from text; the stored width only ever becomes a clamped number | Yes |
| VIII Events | No event changes; layout only | Yes |
| IX Native first | Resources already registered; native build in CI | Yes |
| X Tested | `ViewerResizeTest`, `SessionViewerTest`, `viewer-check.mjs` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Helper and menu | `jharness-web/src/main/resources/dev/jharness/web/app.js`, `app.css` |
| Tests | `jharness-cli/src/test/java/dev/jharness/cli/ViewerResizeTest.java`, `scripts/viewer-check.mjs` |
| Docs | `docs/user-guide.md`, `docs/manual-checks.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -o verify`
- [x] `viewer-check.mjs` in Chromium, Firefox and WebKit on Linux
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| The handle covers the menu's scroll bar | It overlaps the page beside the menu (its padding), not the menu |
| ARIA reflection (`ariaValueNow`, `role`) missing in an old browser | The handle still drags and takes keys; only the screen reader's value is lost. Current Chromium, Firefox and WebKit have it (checked by `viewer-check.mjs`) |
| A width stored in a wide window is too wide in a small one | Clamped to half the window when shown; the stored width comes back when the window grows |
