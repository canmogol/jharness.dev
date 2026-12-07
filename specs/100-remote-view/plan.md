# Plan 100 — Remote access to the browser view through Tailscale

Spec: `spec.md`

## Approach

- **How Tailscale Serve forwards (from its source, `ipn/ipnlocal/serve.go`).** It strips the mount path (`/my-website/x` arrives as `/x`). It keeps the browser's `Host` and `Origin`, passes `Set-Cookie` through unchanged and streams Server-Sent Events. So the viewer checks the remote names itself. Printed addresses end in `/` for the page's relative addresses, and the cookie carries the path and a per-port name.
- **Settings (AC-01).** `WebSettings` in `jharness-config` and a `web` row in `Settings`. `layered` drops a project's `web.hosts`, as it drops `git`, `mcp` and `reviewer`.
- **Viewer (AC-02 to AC-04).** `SessionViewer.Remote(hosts, path)`. `hostOk` and `originOk` add the names. `/pair` is checked by its code: one code at a time, under the viewer's lock, compared in constant time. Paired cookies are 256-bit tokens of their own, at most 8. `Control.paired` tells the terminal. `app.js` reads its token from its own `<script src>`, which the server fills in for a paired browser too.
- **QR (AC-06).** `QrCode` in `jharness-web`: data codewords, Reed-Solomon over GF(256), interleaving, function patterns, zigzag placement, the 8 masks with ISO penalties, format and version bits. No dependency.
- **TUI (AC-03, AC-05).** `/view` starts the viewer on `web.port` with the `Remote`, prints the links, a new code, the QR code (raw, with its own colours) and the `tailscale serve` command. `BrowserControl.paired` notes and logs.
- **Docs (AC-07).** D-133, Q144, roadmap, user guide.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Same binary; no new file | Yes |
| II Host owns side effects | Unchanged: the browser asks the TUI | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | JHarness starts no Tailscale process; it prints the command for the user | Yes |
| V Proxy | Still the one loopback listener (D-083); no outbound connection; Tailscale carries the traffic outside JHarness | Yes |
| VI Strings | JSON and text only | Yes |
| VII Safe by default | Off until the user names hosts in their own settings; loopback only; tailnet only (no Funnel); one-time, short-lived, rate-limited code; `HttpOnly` `SameSite=Strict` `Secure` cookie that never authorises a control request; Host and Origin allow-lists | Yes |
| VIII Events | `web.control` `pair` with its outcome | Yes |
| IX Native first | Pure Java QR encoder; JDK server as before | Yes |
| X Tested | `QrCodeTest` (a known Reed-Solomon vector, a golden code decoded by jsQR, versions), `SessionViewerTest` (names, origins, pairing, cookie limits, expiry, voiding), `LayeredSettingsTest`, `TuiBrowserControlTest` (live `/view`, pairing, a taken port), browser check decoding the terminal's QR code | Yes |
| XI Spec first | This spec | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [x] Browser check on Linux (Chromium, Firefox, WebKit): the terminal's QR code decodes to the pairing link; the code pairs a fresh browser, whose page has controls and no token in its address; a used code is refused
- [x] Browser check on macOS (Chromium, WebKit): the same
- [ ] Through a real `tailscale serve` from another device: not run. On 2026-12-06 Serve on the Mac accepted the mapping, but HTTPS requests from the VPS timed out (probably the first certificate, or a tailnet rule), and the VPS needs root for `tailscale serve`
- [ ] CI on all targets
