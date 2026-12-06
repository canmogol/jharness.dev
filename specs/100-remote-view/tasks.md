# Tasks 100 — Remote access to the browser view through Tailscale

Spec: `spec.md` · Plan: `plan.md`

- [x] T001 `WebSettings`, the `web` row, a project's `web.hosts` ignored; `LayeredSettingsTest` (AC-01)
- [x] T002 `QrCode`; `QrCodeTest`, decoded with jsQR (AC-06)
- [x] T003 `SessionViewer.Remote`, host and origin names, `/pair`, the cookie, `Control.paired`; `SessionViewerTest` (AC-02 to AC-04)
- [x] T004 `/view` with `web.port`, remote links, the code, the QR code and the command; `BrowserControl.paired`; `app.js` token from its script; `TuiBrowserControlTest` (AC-01, AC-03, AC-05)
- [x] T005 D-133, Q144, roadmap, user guide (AC-07)
- [ ] T006 Full build on Linux and macOS; browser check with the terminal's QR code and a pairing (AC-02 to AC-06)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T004 |
| AC-02 | T003, T006 |
| AC-03 | T003, T004, T006 |
| AC-04 | T003, T006 |
| AC-05 | T004 |
| AC-06 | T002, T006 |
| AC-07 | T005 |
