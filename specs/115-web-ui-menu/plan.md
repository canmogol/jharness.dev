# Plan 115 — The browser view's menu and header

Spec: `spec.md` · Status: Draft · Created: 2026-12-08

## Approach

- `index.html`: a header (☰ button, title, `#where` and `#statusLine`, connection status), then `.layout` with `aside#menu` and `.content` (the log, the note and the control footer). Control-only parts carry `.ctl hidden`; `app.js` shows them for the control link. The icons are inline SVG paths, so the CSP (`img-src 'self' data:`) needs no change.
- `app.css`: the header's height in `--header` (set by `app.js` from a `ResizeObserver`), the menu sticky under it at 280 px, `body.menu-closed` on wide windows, `body.menu-open` over the page at 860 px or less. `main` and the footer share `max-width: 980px`. The composer pads its right side for the two icons.
- `app.js`: the menu toggle and its local-storage key `jharness.menu`; `watched` (model and turn) from events for the watch link; `st.status` from `control/state` for the control link, which then wins; the shortcut from `navigator.platform` (or `userAgentData`). Attributes are set as properties (`ariaExpanded`, `ariaLabel`), as `setAttribute` stays banned.
- `BrowserControl.state()`: `status` from `StatusLine.plain(BROWSER_STATUS)`, the built-in items without the workspace and without the script; with the status line off, the model and mode.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | The page's files stay in the binary's resources | Yes |
| II Host owns side effects | No new action; the page only moves controls and reads state | Yes |
| III Untrusted | Event text is still only set with `textContent`; the sinks test still passes | Yes |
| IV No shell | No process change | Yes |
| V Proxy | No network change; the page talks only to its own origin | Yes |
| VI Strings | No isolate change | Yes |
| VII Safe by default | The watch link gains no data or action; control actions still ask first where they did | Yes |
| VIII Events | No new event; the page reads `session.model_changed` | Yes |
| IX Native first | Checked with the native binary in Chromium, Firefox and WebKit | Yes |
| X Tested | `SessionViewerTest`, `TuiBrowserControlTest.theStateCarriesTheStatusItems`, `viewer-check.mjs`, screenshots of both links at wide and narrow sizes | Yes |

## Checks

- [x] `viewer-check.mjs` with the native binary: Chromium, Firefox, WebKit
- [x] The control link in Chromium: the menu opens and closes, Send, the header's status after a turn; wide (message box = conversation width) and narrow (menu over the page)
- [x] WebKit on macOS with the native binary
- [ ] Safari on the Mac, by the user (safaridriver needs the desktop session)
