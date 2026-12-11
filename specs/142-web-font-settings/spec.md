# Spec 142 — Font, size and line spacing in the browser view

Status: Draft · Phase: After v0.1 · Created: 2026-12-11

## Summary

The browser view's menu gets three choices next to Theme: **Font**, **Size** and **Line spacing**. A few well-known fonts from the system (nothing is downloaded), five sizes and three spacings. The defaults are the page's look today. Each choice is remembered per browser, like the theme.

## Roadmap items

- Browser view: the menu picks the font, size and line spacing, remembered per browser (D-177, spec 142)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I pick a font, size and line spacing that read well for me in the browser view | User, 2026-12-11 ("The font and font size should be configurable. … Also, the line spacing should be configurable") |

## Options

| Choice | Options (default first in bold) | Values |
| --- | --- | --- |
| Font | **System**, Helvetica / Arial, Georgia, Verdana, Monospace | System stacks: `system-ui, -apple-system, "Segoe UI", sans-serif` (today's); `"Helvetica Neue", Helvetica, Arial, sans-serif`; `Georgia, "Times New Roman", serif`; `Verdana, Geneva, "DejaVu Sans", sans-serif`; `ui-monospace, SFMono-Regular, Menlo, Consolas, "DejaVu Sans Mono", monospace` |
| Size | Small, **Medium**, Large, Larger, Largest | 13, **15**, 17, 19, 21 px for the page's text; everything else scales with it |
| Line spacing | Compact, **Normal**, Relaxed | Prose 1.3, **1.5**, 1.75; code blocks 1.3, **1.45**, 1.6 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | The menu's View section has Font, Size and Line spacing selects with the options above. Font sets the page's font; code blocks, inline code and raw lines keep their monospace stack in every font. |
| AC-02 | Size sets the root font size; every font size in `app.css` is in `rem`, so the header, menu, cards, plugins pane, message box and jump button scale together; code follows the size. At Largest, nothing overflows the window or its own box in a 390 px wide window (watch and control links). |
| AC-03 | Line spacing sets the prose line height and a tighter code line height that grows with it. |
| AC-04 | The defaults (System, Medium, Normal) compute to the page's look before this spec. Choices are stored as `jharness.font`, `jharness.size` and `jharness.spacing` in localStorage and apply on the watch and control links alike; a stored value that isn't an option gets the default. |
| AC-05 | A top-level `jharnessTextStyle(font, size, spacing)` in `app.js` validates the names and maps them to fixed custom property values (`--font`, `--size`, `--lh`, `--lh-code`), set on the root element; no `innerHTML`, no `setAttribute`, no style text from input; the CSP is unchanged. |
| AC-06 | `ViewerTextStyleTest` covers AC-01 to AC-05; `viewer-check.mjs` picks every option and checks the prose's computed font family, size and line height and the code block's, a reload with the choice kept and a bad stored value falling back, no overflow at Largest in a 390 px window, with screenshots at Small and Largest in Dracula and Solarized Light, in Chromium, Firefox and WebKit. Manual checks, the user guide, D-177, Q188 and the roadmap say so. |

## Out of scope

- Web fonts (the CSP allows none, and the page works offline).
- A free font name or size field.
- The terminal UI (its font is the terminal app's).
- Paddings, icons and pane widths, which stay in pixels.

## Dependencies and assumptions

- The browser view (spec 048), its menu (spec 115), themes (spec 121), menu width (spec 130), plugins pane (spec 128).

## Open questions

None.
