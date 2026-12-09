# Plan 121 — Themes for the TUI and the browser view

Spec: `spec.md` · Status: Draft · Created: 2026-12-09

## Approach

- `jharness-config`: `Theme` (a record of role colors, `parse` for theme files, WCAG contrast) and `Themes` (the built-in files from resources, the user's from `~/.jharness/themes/`, `list` and `resolve`). `UiSettings.theme`. `Settings.setUserValue` writes one key back to the user's settings through a temporary file and a move.
- `jharness-agent`: `Session` resolves `ui.theme` at open, puts `theme` and `themeColors` in `session.started` and exposes `theme()`.
- `jharness-cli`: `Styler` keeps the current theme's escape codes (`Codes`); `default` gives today's codes. `TermColors` turns a color into a 24-bit or 256-color sequence and a JLine style. `TuiScreen`'s status rows, `EventPrinter`'s `/events all` lines and `Table` take the theme's colors. `/theme` in `TuiCommands`; Tab choices in `Completion`. `Tui.run` sets the theme and prints the fallback or contrast notice.
- `jharness-web`: `app.css` rules per built-in theme; `index.html` a Theme select in the View section; `app.js` follows `session.started` and `ui.theme`, sets `dataset.theme`, and for a user theme sets checked `#rrggbb` values with `style.setProperty`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency; theme files are resources, registered for Native Image | Yes |
| II Host owns side effects | `/theme` writes the user's settings from the host, on the user's command | Yes |
| III Untrusted | No sandbox change; the agent can't change the theme | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | Default theme unchanged; user colors are `#rrggbb` only, so no CSS text reaches the page; CSP unchanged; projects can't add themes | Yes |
| VIII Events | `/theme` emits `ui.theme`; `session.started` names the theme | Yes |
| IX Native first | Resources registered in `reachability-metadata.json`; native build in CI | Yes |
| X Tested | `ThemesTest`, `ThemeStyleTest`, `TuiTest.themeCommand`, `SessionViewerTest`, `viewer-check.mjs` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Theme files and parsing | `jharness-config/.../Theme.java`, `Themes.java`, `resources/dev/jharness/config/themes/*.json`, `UiSettings.java`, `Settings.java` |
| Session | `jharness-agent/.../Session.java`; `jharness-events/.../EventTypes.java` |
| TUI | `jharness-cli/.../Styler.java`, `TermColors.java`, `TuiScreen.java`, `EventPrinter.java`, `Table.java`, `TuiCommands.java`, `Completion.java`, `Tui.java`, `LogFormat.java` |
| Browser view | `jharness-web/.../app.css`, `index.html`, `app.js` |
| Checks | `scripts/viewer-check.mjs` |

| Role | TUI | Browser view |
| --- | --- | --- |
| `background` | contrast checks only | `--bg` |
| `text` | reply text | `--fg` |
| `dim` | thin lines, fences, thinking, status line, `/events all` details | `--dim` |
| `step` | step lines, bullets, hunks, spinner | — |
| `heading` | headings (bold) | `--accent` |
| `code` | code blocks, inline code, table's first column | `--code` (inline code) |
| `added`, `removed` | diffs | `--add`, `--del` |
| `error` | errors, dictation's mark | — |
| `warning` | waiting questions' row | `--warn` |
| `line`, `card` | — | `--line`, `--card` |

## Checks

- [x] `mvn -o verify`
- [x] `viewer-check.mjs` in Chromium, Firefox and WebKit on Linux
- [x] `/theme` in tmux with `COLORTERM=truecolor` and without
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| A light theme on a dark terminal (or the reverse) is hard to read | `/theme` says which background to use; the docs say the TUI can't set it |
| Rewriting settings.json loses the user's formatting | Only on `/theme NAME`; keys and permissions are kept; a broken file is left alone |
| A user theme injects CSS | Colors are `#rrggbb` only, checked in Java and again in `app.js`; set through the CSSOM, never as text |
