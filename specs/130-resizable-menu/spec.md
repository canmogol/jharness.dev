# Spec 130 — Resizable menu in the browser view

Status: Draft · Phase: After v0.1 · Created: 2026-12-10

## Summary

The browser view's menu has a fixed width of 280 px. A handle on its inner edge lets the user drag it wider or narrower, or move it with the keyboard; the browser remembers the width, and a double-click goes back to the default. The handle comes from one helper that takes the pane, the edge and a storage key, so spec 128's plugins pane on the right will use the same helper.

## Roadmap items

- Browser view: the menu is resized by dragging its edge (or with the keyboard), remembered per browser; the same helper for the plugins pane (D-164, spec 130)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I grab the menu's edge with the mouse and make it as wide as I need; the same for the plugins pane on the right | User, 2026-12-10 ("A user should be able to adjust the menu width by grabbing the menu edge with the mouse. The same applies to the right side, the plugins pane.") |

## Behaviour

| Input | Result |
| --- | --- |
| Drag the edge (mouse, touch or pen) | The menu follows the pointer, held between 160 px and half the window; no text is selected; the width is stored on release |
| A click without moving | Nothing changes or is stored |
| Double-click the edge | The default, 280 px; the stored width is forgotten |
| Left / Right on the focused edge | 16 px narrower / wider, stored |
| Home / End on the focused edge | 160 px / half the window, stored |
| The window gets smaller | The menu narrows to half the window; it grows back to the stored width when the window does |
| ☰ closes the menu | The edge hides with it |
| A narrow window (860 px or less) | As today: the menu opens over the page at 280 px, with no edge |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | The menu has a handle on its inner (right) edge: a few pixels wide, a `col-resize` cursor, visible in the theme's colors on hover and on keyboard focus. Dragging it with pointer events (pointer capture) changes the menu's width, with no text selected while dragging. |
| AC-02 | The width stays between 160 px and half the window, and is clamped again when the window is resized. |
| AC-03 | The browser remembers the width in local storage (`jharness.menuWidth`), on the watch link and the control link alike; no stored width, or one that isn't a number, gives 280 px. A double-click on the handle goes back to 280 px and forgets the stored width. |
| AC-04 | The handle is focusable with `role=separator`, vertical orientation, its value, minimum and maximum, and a label; Left and Right change the width by 16 px, Home and End give the minimum and the maximum. |
| AC-05 | One helper, `resizable(pane, edge, key, options)`, adds the handle beside a pane on either side; the menu uses it now, and spec 128's right-hand plugins pane will use it with its own key. |
| AC-06 | Closing the menu hides the handle; the narrow layout keeps its overlaid 280 px menu with no handle. The CSP doesn't change: the width is a custom property set through the CSSOM and the ARIA through element properties, with no inline style or script, no `setAttribute` and no new dependency. |
| AC-07 | `ViewerResizeTest` covers the clamp, the stored width and the wiring; `viewer-check.mjs` drags the handle with the mouse in Chromium, Firefox and WebKit and checks the limits, the reload, the keyboard, a window resize and the double-click. The user guide, manual checks, D-164, Q175 and the roadmap say so. |

## Out of scope

- The plugins pane itself (spec 128).
- Resizing the overlaid menu of a narrow window.
- Resizing the message box (it already has the browser's vertical grip).

## Dependencies and assumptions

- The browser view's menu (spec 115, D-150) and its stored settings (specs 121, 126).
- Spec 128 adds the right pane and calls the helper with `edge` `left`.

## Open questions

None.
