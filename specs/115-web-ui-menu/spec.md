# Spec 115 — The browser view's menu and header

Status: Draft · Phase: After v0.1 · Created: 2026-12-08

## Summary

The browser view's controls move from a bar under the message box into a collapsible menu on the left. The message box becomes as wide as the conversation, with Send and Stop inside it. The header keeps the session and folder and shows the status: it follows `/model`, which it didn't, and with the control link shows the terminal's status items. The shortcut hint names ⌘+Enter on a Mac.

## Roadmap items

- Browser view: a collapsible menu on the left, a full-width message box with Send and Stop inside, and a header with the current model and status (D-150, spec 115)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | The controls are in a menu I can close, not crowding the message box | User, 2026-12-08 ("create a menu on the left and move Agents, Todos, Commands, and Processes from the bottom bar. The menu can be collapsible") |
| — | The message box is as wide as the text, with send and stop inside it | User, 2026-12-08 ("The input field at the bottom can be the same size as the text above"; "an enter image and a cancel image … within the input field") |
| — | The header shows the model I'm using and the status line's items | User, 2026-12-08 ("The model is wrong … it should show the missing info") |
| — | The hint names my computer's shortcut | User, 2026-12-08 ("I'm on a Mac; Command + Enter sends") |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A menu on the left holds Agent, thinking and every event; with the control link also Mode, Model, Last diff, Undo turn, Compact, Clear and the Agents, Todos, Commands and Processes panels. Nothing of the control link shows with the watch link. |
| AC-02 | The ☰ button opens and closes the menu. A wide window starts with it open and remembers the choice; at 860 px or less it starts closed and opens over the page. |
| AC-03 | The message box is as wide as the conversation (980 px at most) with Send and Stop as icons inside it; Stop is enabled only while a turn runs. The hint and Send's label say ⌘+Enter on a Mac and Ctrl+Enter elsewhere; both keys send. |
| AC-04 | The header shows the session, folder and trust, and the status. With the watch link: the model from `session.started`, then from `session.model_changed` (also a step line), and the main agent's turn. With the control link: `control/state`'s `status`, the terminal's model, context, agent, mode, agents, cache, cost and turn items. |
| AC-05 | Nothing new builds markup from text: no `innerHTML`, `setAttribute` or inline script; the icons are inline SVG in the page; the CSP is unchanged. |
| AC-06 | The user guide, D-150, Q161 and the roadmap say so. |

## Out of scope

- A status endpoint for the watch link; the status script's line in the browser.
- Dragging the menu's width; themes beyond the light and dark ones.

## Dependencies and assumptions

- The control link and panels (D-130, D-131, D-132); `session.model_changed` (spec 085); the status line items (spec 042).

## Open questions

None.
