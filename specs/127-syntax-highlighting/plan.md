# Plan 127 — Syntax highlighting in the TUI and the browser view

Spec: `spec.md` · Status: Draft · Created: 2026-12-09

## Approach

- One scanner, written twice: `jharness-cli/.../Highlighter.java` for the TUI and `jharness-web/.../highlight.js` for the browser view. Each line is scanned with the state the previous one left (`NORMAL`, block comment, template literal, triple-quoted string or text block, shell quote), so the TUI can color a streamed reply line by line.
- `jharness-config`: `Theme.ROLES` gains `keyword`, `string`, `number`, `comment`, `function`; `Theme.SYNTAX` maps each to its fallback role. The six built-in theme files give all five.
- `jharness-cli`: `Styler.Codes` carries the five codes (the default theme's are ANSI); inside a fenced block of a known language `Styler.line` asks `Highlighter.line` for tokens and paints them.
- `jharness-web`: `highlight.js` is served and registered like `markdown.js`; `markdown.js` calls `JHarnessHighlight.render` for a labelled fence; `app.css` has `--tok-*` per theme and the `.tok-*` rules; `app.js` only sets a user theme's syntax colors, so spec 126's work on `app.js` barely meets this.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency; `highlight.js` is a resource, registered for Native Image | Yes |
| II Host owns side effects | None | Yes |
| III Untrusted | No sandbox change; code text is data in both views | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | Text is made terminal-safe before scanning, and only SGR color codes are added; the browser sets text with `textContent`; no regular expressions, linear time, 20,000-character cap; CSP unchanged | Yes |
| VIII Events | No new action; `session.started`'s `themeColors` and `ui.theme`'s `colors` carry the new roles | Yes |
| IX Native first | Resource in `reachability-metadata.json`; native build and `tui-tmux-check.py` on Linux | Yes |
| X Tested | `HighlighterTest` (shared vectors in Java and GraalJS, line-by-line, hostile and oversized input, spans), `ThemeStyleTest`, `ThemesTest`, `SessionViewerTest`, `viewer-check.mjs` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Scanner | `jharness-cli/.../Highlighter.java`, `jharness-web/.../highlight.js` |
| Test vectors | `jharness-cli/src/test/resources/dev/jharness/cli/highlight-vectors.json` |
| Theme roles | `jharness-config/.../Theme.java`, `resources/dev/jharness/config/themes/*.json` |
| TUI | `jharness-cli/.../Styler.java` |
| Browser view | `markdown.js`, `index.html`, `app.css`, `app.js`, `SessionViewer.java`, `reachability-metadata.json` |
| Checks | `scripts/viewer-check.mjs`, `docs/manual-checks.md` |

| Token | Fallback role | TUI default theme | Browser default (light / dark) |
| --- | --- | --- | --- |
| `keyword` | `step` | magenta | `#cf222e` / `#ff7b72` |
| `string` | `added` | green | `#0a3069` / `#a5d6ff` |
| `number` | `warning` | cyan | `#0550ae` / `#79c0ff` |
| `comment` | `dim` | dim | `#6e7781` / `#8b949e` |
| `function` | `heading` | blue | `#8250df` / `#d2a8ff` |
| diff `added`, `removed`, `hunk` | — | the diff colors and `step` | `--add`, `--del`, `--accent` |

## Checks

- [x] `mvn -o verify`
- [x] `viewer-check.mjs` in Chromium, Firefox and WebKit on Linux
- [x] `tui-tmux-check.py` with the native build; a highlighted reply in tmux with `COLORTERM=truecolor`, without, and with `NO_COLOR`
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| The two scanners drift apart | Shared vectors and hostile input compared token for token in one test |
| A pathological block slows the TUI or the page | No regular expressions; linear scan; 20,000-character cap per block |
| A light theme's published colors are too faint for code | Darkened just enough to reach 3:1, the original named in the theme file and the guide |
| Code text injects terminal escapes or markup | `TerminalSafe.text` before scanning; spans built with `textContent`; tests with hostile input |
