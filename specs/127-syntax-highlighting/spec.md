# Spec 127 — Syntax highlighting in the TUI and the browser view

Status: Draft · Phase: After v0.1 · Created: 2026-12-09

## Summary

Code blocks in replies, the agent's own `js` code among them, show keywords, strings, numbers, comments and function names in colors from the active theme, in the terminal UI and the browser view. A small built-in highlighter, written once in Java for the TUI and once in JavaScript for the browser, covers JavaScript and TypeScript, Java, Python, shell, JSON and diffs; both pass one set of test vectors.

## Roadmap items

- Syntax highlighting for code blocks in the TUI and the browser view, in the theme's colors (D-162, spec 127)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | The agent's code and the code in replies are highlighted, in colors that go with my theme, in the browser and in the terminal | User, 2026-12-09 (a screenshot of flat code blocks in the browser view with Night Owl; "align with the theme") |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Fenced blocks labelled `js`, `javascript`, `mjs`, `cjs`, `jsx`, `ts`, `typescript`, `tsx`, `java`, `python`, `py`, `sh`, `bash`, `zsh`, `shell`, `json`, `diff` or `patch` (any case) are highlighted; other labels and unlabelled blocks are not. No new dependency; the system prompt is unchanged. |
| AC-02 | Five token kinds: keyword, string, number, comment, function (a name before `(`); diffs mark added, removed and hunk lines. `Highlighter.java` and `highlight.js` give the same tokens for every vector in `highlight-vectors.json`, and scanning line by line with the carried state gives what the whole text gives. |
| AC-03 | The scanners use no regular expressions and run in linear time; hostile input (unclosed strings and comments, runs of escapes) gives the same tokens in both, fast. Only a block's first 20,000 characters are highlighted: the line that crosses them and the lines after show as without highlighting. Escape sequences in code never reach the terminal (`TerminalSafe` first); the browser builds spans with `textContent` only. |
| AC-04 | The TUI colors a highlighted line's tokens with the theme's 24-bit or nearest-256 colors and the rest in the reply text's color; other blocks keep the code color. The default theme uses the terminal's magenta, green, cyan, dim and blue. `NO_COLOR` and dumb terminals stay plain. The browser view's `highlight.js` (its own file, loaded before `markdown.js`) gives spans of class `tok-TYPE`, colored by `--tok-*` custom properties. |
| AC-05 | Themes gain five roles, `keyword`, `string`, `number`, `comment`, `function`. Built-in themes take them from their published syntax colors; each is at least 3:1 on the theme's background and on its code background (`card`), with light-theme colors darkened just enough where they aren't, and the theme file says which. The browser's default pair uses GitHub's syntax colors, at least 3:1 too. Tests check all of it. |
| AC-06 | In a user theme the five roles are optional. With a `base`, missing ones are the base's; without, `keyword` is the theme's `step`, `string` `added`, `number` `warning`, `comment` `dim` and `function` `heading`. A log from before this spec, whose theme colors have no syntax roles, still follows the theme in the browser. |
| AC-07 | The user guide (syntax highlighting in the TUI, the browser view, the five roles and their fallbacks, the colors per theme, credits), `docs/manual-checks.md` and `viewer-check.mjs`, D-162, Q173 and the roadmap say so. |

## Out of scope

- Other languages (Go, Rust, C, YAML, XML, SQL, Markdown) and guessing a language for unlabelled blocks.
- Nested template expressions (`${…}` inside a template literal is part of the string), regular expression literals, shell here-documents.
- Highlighting file contents shown by other commands, such as `/diff` (already colored) or `jharness log`.

## Dependencies and assumptions

- Themes (spec 121, D-155); Markdown in the browser view (spec 052); code blocks in the TUI (spec 068).
- Published syntax colors as of 2026-12-09: draculatheme.com/spec, sdras/night-owl-vscode-theme, catppuccin/catppuccin's style guide, ayu-theme/ayu-colors `themes/light.yaml`, Visual Studio Code's Solarized Light, primer/github-vscode-theme; all MIT.

## Open questions

None.
