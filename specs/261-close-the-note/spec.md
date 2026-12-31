# Spec 261 — The line that says which link this is can be closed

Status: Done · Phase: Bun · Created: 2026-12-31

## Summary

The browser view always shows one line at the end of the conversation: what the control link can do, or that the watch link only reads. Whoever knows it can't get rid of it. From this spec on a × closes it, and a short label in the header says which link this is, whether the line is there or not.

## Roadmap items

- The browser view's line that says which link this is can be closed, for each link by itself; a label in the header says it always (user, 2026-12-31)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I close a line that I know by heart | User, 2026-12-31 |
| — | Before I share an address I see which of the two links it is | User, 2026-12-31 |

## Design

| Link | Label | The line, also the label's tooltip |
| --- | --- | --- |
| Control | `Control link` | `Control link: this page can message the agent and answer its questions. Share the watch link instead.` |
| Watch | `Read-only` | `Read-only: this page shows the session and can't change it.` |

- **The ×** stands at the line's end, a button named `Close this line`. The browser remembers it for each link by itself, for as long as the address is the same. Only the value that the page itself writes counts as closed.
- **Reset to defaults** brings both lines back. Another page of the same browser follows at once, in both directions.
- **Where nothing can be stored,** as in some private windows, the line goes for this page.
- **The focus** goes to an empty element right behind the line, so that the next Tab goes on from there: to the message box's area on the control link. It doesn't go into the message box itself, as that opens a phone's keyboard.
- **The label** is the first word of the header's second line, which wraps in a narrow window, so it is always whole. So that a long path doesn't make the header taller than the window, up to 860 px the title takes one line and the session's state two at most. The path has two lines: it loses names from its beginning, `…/services/customer-portal-frontend`, never the folder's own; a single name longer than two lines keeps its end. Screen readers get the whole path. The branch, the trust and `offline` follow it and are never cut. Tooltips have the whole, and what is longer still scrolls inside the header. Wider windows are as before. Up to 480 px the buttons and the state have a row of their own. Screen readers read the whole sentence there.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A click, Enter or Space on the × takes the line away, and it stays away after a reload; the other link's line stays |
| AC-02 | Reset to defaults brings both back, in every open page of that browser |
| AC-03 | The label shows on both links, with the line open or closed, with its tooltip and the whole sentence for screen readers; at 390 px and the largest text it is whole and inside the window. The header stays under half of a narrow window, with the session's state, the folder's name, the branch and the trust in sight |
| AC-04 | Without storage the × still works, and nothing fails; another stored value counts as open |
| AC-05 | After the click the focus is where the next Tab goes on from there; the message box and the panes don't move |
| AC-06 | The guide says it, and once for all choices that they last only while the address is the same |
