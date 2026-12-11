# Plan 142 — Font, size and line spacing in the browser view

Spec: `spec.md` · Status: Draft · Created: 2026-12-11

## Approach

- `index.html`: three selects in the menu's View section after Theme, with fixed option values; Medium and Normal `selected`.
- `app.js`: a top-level `jharnessTextStyle(font, size, spacing)` returns the validated names and `vars` (`--font`, `--size`, `--lh`, `--lh-code`) from fixed tables; an unknown or non-string name, or an inherited property name, gives the default. The page reads the stored names through it, sets the selects, and sets the properties on `document.documentElement.style` with `setProperty`; a change stores the validated name.
- `app.css`: `html { font-size: var(--size, 15px) }`; body's font family and line height from `--font` and `--lh`; every `font-size` in px becomes `calc(Nrem / 15)` (equal at 15 px); code's `font` shorthands become a monospace family plus a rem size, `pre` takes `--lh-code`. Inline code and raw lines keep the resets the shorthand made (normal weight, style and line height). The fallbacks are today's values, so the defaults look the same. No new `:root` block (ThemeStyleTest reads those as color pairs).
- Checks: `ViewerTextStyleTest` (GraalJS runs `jharnessTextStyle`; string checks on the three files); `viewer-check.mjs` gets a text check on its own `jharness view` of the first session (the server takes 8 viewers), and the plugins check measures the control link at Largest.
- Docs: manual checks (table and run log), the user guide's browser view theme bullet, D-177, Q188, roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency; three page files change; no web fonts | Yes |
| II Host owns side effects | Page only; no host change | Yes |
| III Untrusted | No sandbox change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network; fonts are the system's | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Stored names only select fixed values; custom properties through the CSSOM; no `innerHTML`, no `setAttribute`; the CSP unchanged | Yes |
| VIII Events | No new action: a browser-local view setting, like the theme and menu width | Yes |
| IX Native first | Resources already in the image; the native binary runs the manual checks | Yes |
| X Tested | `ViewerTextStyleTest`, `viewer-check.mjs` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Page | `jharness-web/src/main/resources/dev/jharness/web/index.html`, `app.js`, `app.css` |
| Tests | `jharness-cli/src/test/java/dev/jharness/cli/ViewerTextStyleTest.java`; `scripts/viewer-check.mjs` |
| Docs | `docs/user-guide.md`, `docs/manual-checks.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -o verify`
- [x] `viewer-check.mjs` (twice) and `tui-tmux-check.py` on the native binary on Linux
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| Converting px to rem changes today's look | `calc(Nrem / 15)` is exactly N px at the 15 px default; the browser check compares computed values at the defaults |
| Larger text overflows the header or panes on a phone | The browser check measures the page and each box at Largest in a 390 px window, watch and control links |
| A font isn't installed (Verdana on Linux) | Each stack ends in a generic family, so the page always has a font of that kind |
