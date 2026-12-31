# Plan 261 — The line that says which link this is can be closed

Spec: `spec.md` · Status: In progress · Created: 2026-12-31

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I to VI | Only the page changes | Yes |
| VII | No approval, trust or secret. Which link it is stays visible at all times | Yes |
| VIII | A choice of how a page looks, not an action | Yes |
| IX | No package | Yes |
| X | No security rule changes | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| The sentence, its label and the key it is stored by | `jharnessLinkLine` in `assets/web/app.js` |
| Line, button and label | `assets/web/index.html`, `app.css` |
| Reset | `jharnessResetKeys`, `onReset` |
| Checks in browsers | `scripts/viewer-check.mjs --only note` |

## What could go wrong

| Case | Answer |
| --- | --- |
| The user closes the line and shares the control link by mistake | The label stays |
| The line's end moves what one reads | It stands under the conversation, above the message box, which sticks to the window's bottom; measured |
| `localStorage` throws | Caught, as for the other choices |
| A page's tab was open since before Reset | It hears of the change by the `storage` event |
