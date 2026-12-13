# Spec 174 — Collapsible menu sections in the browser view

Status: Draft · Phase: After v0.1 · Created: 2026-12-13

## Summary

The browser view's menu has View and Session always open above the collapsible Agents, Todos, Commands and Processes. Every section becomes the same `<details>` with a `▸ Title`, closed until opened: on first open the menu shows only the titles. Each section's open state, the plugins pane's sections too, is remembered per browser, and Settings' **Reset to defaults** closes them. The session's working or idle moves to the header; the dictation key moves from View to the Settings panel; the header's gear becomes a cog with teeth.

## Roadmap items

- Browser view: every menu section collapses the same way, closed until opened and remembered per browser; the dictation key in Settings; a cog for the gear; a Todos list per running agent with icon buttons; a Text width setting (D-210, spec 174)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I open the browser view and see a short menu of section titles, open the ones I use, and find them open next time | User, 2026-12-13 |
| — | Every section looks and opens the same way, with the mouse and the keyboard | User, 2026-12-13 |
| — | The dictation key is set once, so it sits with the other set-once settings, not in the menu | User, 2026-12-13 |
| — | The Settings button looks like a gear | User, 2026-12-13 |

## Design

| Part | Choice |
| --- | --- |
| Sections | View, Session, Agents, Todos, Commands, Processes: each a `<details data-section="NAME">` with a `<summary>` title (a button to the keyboard and screen readers); View and Session lose their `<h2>` |
| Default | All closed. The markup opens none; the page opens only the stored ones |
| Titles | Text and the existing counts only: Agents `2, 1 running, 1 waiting` (waiting is new, in the warning color), Todos `N`, Commands `N`, Processes `N, M running`. No control or status line on a title |
| Working or idle | The control link's `working` / `idle` (`, N queued`) moves from Session's title to the header, after the status items: `/ws (main) · replay · ask · idle` |
| Remembered | `jharness.sections`: a JSON list of the open names (`view`, `session`, `agents`, `todos`, `commands`, `processes`, `plugin:NAME`); unknown names, repeats and names over 80 characters dropped, at most 64 kept; bad text means none open |
| Plugins pane | Each plugin's section is closed until opened too and remembered as `plugin:NAME`; its title keeps the badge and the pill (`asking` in the warning color when it waits) |
| Nothing opens itself | No event opens a section. Questions (the main agent's and subagents') show above the message box as before; the jump button and the dictation strip are outside the menu; a waiting subagent, todos and processes show as counts on the closed title, a waiting plugin as its pill |
| Reset to defaults | Also removes `jharness.sections` and `jharness.dictationKey`: every section closes at once and the dictation key goes back to the platform's default. Reset widths, details, the menu's and the plugins pane's shown state stay |
| Dictation key | Its field (the key, **Default**, its help line) moves to a **Dictation** section of the Settings panel, before Reset, on the control link only (the watch link has no dictation). Same storage key, same refusals, the field still takes keys at the window (macOS WebKit); Esc while it takes keys keeps the key and the panel open |
| Text width | Settings → Look → **Text width**: Narrow 760 px, Normal 980 px (default, as before), Wide 1280 px, Full (no maximum). `--text-width` on the root sets `max-width` of `main` and `.control`, so the conversation and the message box stay aligned; `jharness.width`, a bad value gives Normal; Reset to defaults sets Normal; a narrower window uses its own width |
| Todos panel | A list per agent: main's, each running or waiting subagent's, and any other with items; titled as the terminal names the agent with its done count, `tester (sub-1) · 2/5`, or `no todo items`. Each list is a `<details>`, main's open by default and the others closed, remembered as `todo:AGENT` (`-todo:main` when main's is closed). The View's Agent filter shows one agent's list. Done and Remove are icon buttons (✓, a trash can; inline SVG templates in `currentColor`), named and titled `Mark item N done` and `Remove item N`, sized in em, Remove in the error color; Add is a **+** icon button on the form's row |
| Gear | An inline SVG cog with eight teeth and a hole, `fill="currentColor"`, in the same 20 px box; same name, title and focus ring. Nothing loaded (the CSP allows no other source anyway) |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | The menu's sections are View, Session (control link), Agents, Todos, Commands and Processes, each a `<details>` with a `<summary>` title; on first load all are closed and the menu shows only their titles, no control; Tab goes from title to title, Enter, Space and a click open and close them. |
| AC-02 | The open sections, the plugins pane's too, are stored in `jharness.sections` and open again after a reload; bad stored text opens none. |
| AC-03 | Reset to defaults closes every section at once and after a reload; nothing opens a section by itself, and a waiting subagent shows on the Agents title. |
| AC-04 | The control link's working or idle shows in the header; the watch link shows none. |
| AC-05 | The dictation key's field is in the Settings panel's Dictation section on the control link, with its behaviour unchanged (refusals, held key, keys taken at the window, Default, storage); Esc in it keeps the panel open; Reset to defaults puts the key back. |
| AC-06 | The gear is an inline cog in the text color, named Settings, crisp at every size and at 390 px. |
| AC-07 | Everything open fits a 390 px window at Largest; the watch link and the control link work in Chromium, Firefox and WebKit; screenshots of the menu closed and open in Dracula and Solarized Light. |
| AC-09 | The Todos panel shows a list for main and each running subagent (an empty one says `no todo items`), titled with the agent's name and done count; main's list is open and the others closed by default, remembered after a reload; the Agent filter shows one agent's list; ✓ and trash icon buttons, found by their names, mark an item done and remove it. |
| AC-10 | Text width: each choice gives the conversation and the message box the same maximum (760, 980, 1280 px, none); a reload keeps it and a bad stored value gives Normal; Reset to defaults gives Normal; at Largest and Full nothing overflows at 1100 px and 390 px. |
| AC-08 | The user guide, `docs/manual-checks.md`, D-210, Q221 and the roadmap say so. |

## Out of scope

- Opening a section from a keyboard shortcut.
- A badge for View or Session (they hold controls, not things that arrive).
- Moving other menu controls into Settings.

## Dependencies and assumptions

- Specs 115, 128, 130, 142, 145 and 146; no new dependency, no server change.
