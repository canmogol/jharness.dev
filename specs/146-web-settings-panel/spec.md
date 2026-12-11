# Spec 146 — A Settings panel in the browser view

Status: Draft · Phase: After v0.1 · Created: 2026-12-11

## Summary

The browser view's left menu splits into what's used while working and what's set once. The menu keeps the view filters, the session controls and the panels. Theme, Font, Size and Line spacing move to a **Settings** panel, a dialog opened from a gear in the header, with a reset for those preferences and one for the pane widths. The panel's sections are where later settings go (spec 145's dictation key first).

## Roadmap items

- Browser view: a Settings panel from the header's gear holds the theme, font, size and line spacing and their reset; the menu keeps what's used while working (D-181, spec 146)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I find the controls I use while working in the menu, and the ones I set once in a Settings panel, so the menu doesn't grow with every new preference | User, 2026-12-11 ("Do you think we need a settings section in the Web UI, instead of adding everything to the left menu pane?"; the answer "yes" was accepted) |

## What goes where

| Menu (used while working) | Settings panel (set once) |
| --- | --- |
| View: Agent, thinking, details, every event | Look: Theme, Font, Size, Line spacing (specs 121, 142) |
| Session: Mode, Model, Last diff, Undo turn, Compact, Clear | Reset: Reset to defaults, Reset widths |
| Agents, Todos, Commands, Processes | Later: spec 145's Dictation key, in a section of its own |
| The plugins pane's toggle (in the header) | |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | The menu keeps Agent, thinking, details, every event, the Session section, Agents, Todos, Commands and Processes; the header keeps the plugins pane's button. Theme, Font, Size and Line spacing are only in the Settings panel. |
| AC-02 | A gear button in the header, named "Settings", opens the panel as a modal `<dialog>` (`aria-modal`, labelled by its "Settings" heading). Focus moves to its first setting; Tab and Shift+Tab stay inside it; Esc, the Close button and a click on the backdrop close it, and focus returns to the gear. It works on the watch link (preferences only) and the control link. |
| AC-03 | Each setting has a one-line note under it, tied to its control with `aria-describedby`. The panel is a list of sections (`<section class="set-section">`), and `index.html` and `app.js` say where a new setting goes. |
| AC-04 | Each moved setting behaves as before: the same localStorage keys (`jharness.theme`, `jharness.font`, `jharness.size`, `jharness.spacing`), defaults and live effect. "Reset to defaults" removes only those four keys and shows the defaults at once; "Reset widths" removes `jharness.menuWidth` and `jharness.pluginsWidth` and gives both panes their default width. Neither touches details, the menu's open state or the plugins pane's. Both hold after a reload. A top-level `jharnessResetKeys(what)` in `app.js` names the keys and default values. |
| AC-05 | The panel takes its colors from the theme's custom properties; in a phone-width window it fits the screen and its content scrolls. The header (title, status, live badge, menu, plugins and gear buttons) fits at every size from spec 142. Strict CSP; no `innerHTML`, no `setAttribute` (static attributes are in `index.html`). |
| AC-06 | `ViewerSettingsTest` covers AC-01 to AC-05, with `jharnessResetKeys` as a pure function; `ViewerTextStyleTest` and `ThemeStyleTest` find the selects in the panel. `viewer-check.mjs`'s checks open the panel to pick a theme or font, and a settings check covers AC-02, AC-04 and AC-05 in Chromium, Firefox and WebKit with no console errors or CSP violations, saving the panel in Dracula, Solarized Light and at 390 px. Manual checks, the user guide, D-181, Q192 and the roadmap say so. |

## Out of scope

- The dictation key field (spec 145 adds it to this panel).
- A server-side copy of the preferences; they stay per browser.
- Moving the menu's filters or session controls.

## Dependencies and assumptions

- The browser view (spec 048), its menu (spec 115), themes (spec 121), plugins pane (spec 128), pane widths (spec 130), font settings (spec 142).

## Open questions

None.
