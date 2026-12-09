# Spec 121 — Themes for the TUI and the browser view

Status: Draft · Phase: After v0.1 · Created: 2026-12-09

## Summary

Six color themes besides today's look, for the terminal UI and the browser view: Dracula, Night Owl and Catppuccin Mocha (dark), Catppuccin Latte, Ayu Light and Solarized Light (light). `ui.theme` picks one, `/theme` lists and switches (and saves), and the browser view's menu has a theme picker that follows the terminal by default. Users can add their own themes as JSON files in `~/.jharness/themes/`.

## Roadmap items

- Themes: six built-in themes and your own, for the TUI and the browser view (D-155, spec 121)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I pick a dark or light theme I know for the TUI and the browser view | User, 2026-12-09 (Dracula, Night Owl, Catppuccin Mocha; Catppuccin Latte, Ayu Light, Solarized Light instead of Monokai Pro Light, which is commercially licensed) |
| — | I add my own theme, used by both | User, 2026-12-09 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Built-in themes: `default` (today's colors, unchanged) and the six above, each a JSON file in `jharness-config`'s resources with the theme's published colors; every source is MIT-licensed and credited in the user guide. |
| AC-02 | The TUI paints each role in the theme's color: reply text, dim lines (thin lines, fences, thinking, status line), step lines and bullets, headings, code (blocks, inline, a table's first column), diff additions and removals, errors, the waiting questions' row, the waiting line's spinner and dictation's mark. `default` keeps the terminal's sixteen colors exactly as before. |
| AC-03 | `ui.theme` in settings.json takes `default`, a built-in theme or a user theme's name (lower-case letters, digits, dashes); anything else is refused at start. |
| AC-04 | `/theme` lists the built-in and user themes (which is which), the current one marked, with any unusable theme file and why; `/theme NAME` (Tab completes) switches at once and saves `ui.theme` in `~/.jharness/settings.json`, keeping its other keys and its permissions; a file that doesn't parse is left as it is and the theme holds for the session. |
| AC-05 | Colors are 24-bit with `COLORTERM=truecolor` or `24bit`, else the nearest of xterm's colors 16 to 255; `NO_COLOR` and dumb terminals stay without color. The docs say the TUI can't set the terminal's background. |
| AC-06 | The browser view's stylesheet has a `body[data-theme=NAME]` rule of custom properties per built-in theme; the menu's Theme picker starts at "terminal's", and another choice is remembered by that browser. `app.js` sets `dataset.theme`; no `innerHTML`, `setAttribute`, inline style or script; the CSP is unchanged. |
| AC-07 | The browser view follows the terminal's theme: `session.started` has `theme` (and `themeColors` for a theme with colors), and `/theme` logs `ui.theme` (`theme`, `before`, `colors`). A user theme's colors are set only after each is checked as `#rrggbb`, as custom properties through the CSSOM. |
| AC-08 | A test checks WCAG AA (4.5:1) for body text on the background of every built-in theme, and at least 2:1 for the other text roles; another checks the stylesheet's values against the theme files. |
| AC-09 | A user theme is `~/.jharness/themes/NAME.json` with `name` (matching the file), `kind` (`dark` or `light`), optional `title`, `base` and `source`, and `colors` for any roles; missing roles come from `base` or the first built-in theme of the same kind. Unknown keys or roles, colors other than `#rrggbb`, a built-in theme's name and files over 64 KB are refused. A project can't add themes. |
| AC-10 | A missing or broken theme at start falls back to `default` with a notice; the session still starts. A theme whose text is under 4.5:1 on its background loads, with a warning at start and in `/theme`. |
| AC-11 | The user guide (themes, roles, an example file, credits), README and the agent's guide, `/help`, docs/manual-checks.md and `viewer-check.mjs`, D-155, Q166 and the roadmap say so. |

## Out of scope

- Setting the terminal's background color (OSC 11): many terminals ignore it or don't restore it.
- Project themes (`.jharness/themes/`): a theme can only change colors, but the user folder is enough for now.
- User themes in the browser's picker: the browser shows them when the terminal uses one.

## Dependencies and assumptions

- The browser view's menu (spec 115, D-150); the session log's events (D-005).
- Palette values as published on 2026-12-09: draculatheme.com/spec, sdras/night-owl-vscode-theme, catppuccin/palette, ayu-theme/ayu-colors and vscode-ayu, Solarized's README.

## Open questions

None.
